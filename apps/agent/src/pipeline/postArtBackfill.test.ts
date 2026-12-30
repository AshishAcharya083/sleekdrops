// What the art backfill reports: a line for storage that is missing, for a
// read or a write that fails, for a post it cannot give art, and one at the
// end of every run that reached its posts. Everything the backfill reaches is
// a stand-in, so no database or bucket is needed.
import '../db/noDatabase.js';
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { promptContextFromSeed } from '../agents/context.js';
import { recordingLogger, type LoggedLine } from '../lib/recordingLogger.js';
import { ClaudeUsageHoldError } from '../llm/claudeUsage.js';
import { withModelStub, type StubbedCall } from '../llm/modelStub.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { backfillPostArt, type PostArtBackfillDeps } from './postArtBackfill.js';
import type { PostWithoutHeroRow } from '../tools/contentStore.js';

const CONCEPT = { concept: 'A bowler at full stretch under storm clouds.', alt: 'A bowler delivering under dark clouds' };
const ACCEPT = { accept: true, reason: 'Anonymous figures and no text.' };
const SECRET_TITLE = 'A title no line may repeat';

const drawing = await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 27, g: 21, b: 48 } } })
  .png()
  .toBuffer();

const post = (slug: string): PostWithoutHeroRow => ({
  slug,
  edition_id: 'au',
  title: `${SECRET_TITLE} ${slug}`,
  category: 'Cricket',
  dek: 'About it.',
  body_md: '## The first section\n\nText.',
  event_starts_at: null,
});

const failure = (message: string): Error => Object.assign(new Error(message), { name: 'BoomError' });

interface Run {
  lines: LoggedLine[];
  heroWrites: string[];
  attempts: string[];
  outcome: Awaited<ReturnType<typeof backfillPostArt>>;
}

/** The backfill over these posts, with a clock that moves 5 ms at each reading and a model that draws and passes everything. */
async function run(over: PostArtBackfillDeps, posts: PostWithoutHeroRow[] = [post('first'), post('second')]): Promise<Run> {
  const { log, lines } = recordingLogger();
  const heroWrites: string[] = [];
  const attempts: string[] = [];
  let clock = Date.parse('2026-12-29T00:00:00Z');
  const outcome = await withModelStub(
    async (call: StubbedCall) => JSON.stringify(call.images ? ACCEPT : CONCEPT),
    () =>
      backfillPostArt('peakodds', 5, {
        log,
        now: () => new Date((clock += 5)),
        storageConfigured: () => true,
        postsWithoutHero: async () => posts,
        modelFor: async () => 'claude-opus-5',
        platformImageModel: async () => 'gemini-2.5-flash-image',
        resolvePromptContext: async () => promptContextFromSeed(peakoddsSeed, 'au'),
        generateImage: async () => ({ data: drawing, mimeType: 'image/png' }),
        uploadImage: async (name) => `https://storage.example/${name}`,
        listPosts: async () => [],
        setPostHero: async (_platformId, slug) => {
          heroWrites.push(slug);
        },
        recordPostArtAttempt: async (_platformId, slug) => {
          attempts.push(slug);
        },
        ...over,
      }),
  );
  return { lines, heroWrites, attempts, outcome };
}

const backfillLines = (lines: LoggedLine[]): LoggedLine[] => lines.filter(({ fields }) => fields.operation === 'post_art_backfill');

test('a backfill with no storage warns once, reads no posts and returns none', async () => {
  let reads = 0;
  const { lines, outcome } = await run({
    storageConfigured: () => false,
    postsWithoutHero: async () => {
      reads += 1;
      return [];
    },
  });

  assert.deepEqual(outcome.posts, []);
  assert.equal(reads, 0);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].level, 'warn');
  assert.deepEqual(lines[0].fields, { operation: 'post_art_backfill', outcome: 'refused', platform_id: 'peakodds' });
});

test('a failed read of the posts without art is logged with its class and stack, then rethrown', async () => {
  const boom = failure('connection reset');
  const { log, lines } = recordingLogger();
  await assert.rejects(
    backfillPostArt('peakodds', 5, {
      log,
      storageConfigured: () => true,
      postsWithoutHero: async () => {
        throw boom;
      },
    }),
    boom,
  );

  assert.equal(lines.length, 1);
  assert.equal(lines[0].level, 'error');
  assert.deepEqual(
    { ...lines[0].fields, duration_ms: typeof lines[0].fields.duration_ms, stack: typeof lines[0].fields.stack },
    {
      operation: 'post_art_backfill',
      outcome: 'failed',
      platform_id: 'peakodds',
      duration_ms: 'number',
      error: 'connection reset',
      error_class: 'BoomError',
      stack: 'string',
    },
  );
});

test('a failed context lookup leaves that post without art and the next post is still drawn', async () => {
  let lookups = 0;
  const { lines, heroWrites, attempts, outcome } = await run({
    resolvePromptContext: async () => {
      if ((lookups += 1) === 1) throw failure('no such edition');
      return promptContextFromSeed(peakoddsSeed, 'au');
    },
  });

  assert.deepEqual(outcome.posts.map(({ slug, heroImage }) => [slug, heroImage !== null]), [
    ['first', false],
    ['second', true],
  ]);
  assert.deepEqual(heroWrites, ['second']);
  assert.deepEqual(attempts, ['first'], 'only the post left without art has its try recorded');
  const [failed, finished] = backfillLines(lines);
  assert.equal(failed.level, 'error');
  assert.equal(failed.fields.outcome, 'failed');
  assert.equal(failed.fields.platform_id, 'peakodds');
  assert.equal(failed.fields.slug, 'first');
  assert.equal(failed.fields.error_class, 'BoomError');
  assert.equal(typeof failed.fields.stack, 'string');
  assert.equal(finished.fields.posts_drawn, 1);
  assert.equal(finished.fields.posts_without_art, 1);
});

test('a failed hero write is logged for its post, which is counted as without art while the run goes on', async () => {
  const { lines, outcome } = await run({
    setPostHero: async (_platformId, slug) => {
      if (slug === 'first') throw failure('disk full');
    },
  });

  assert.deepEqual(outcome.posts.map(({ slug, heroImage }) => [slug, heroImage !== null]), [
    ['first', false],
    ['second', true],
  ]);
  const errors = lines.filter(({ level }) => level === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fields.slug, 'first');
  assert.equal(errors[0].fields.error, 'disk full');
  assert.equal(lines.filter(({ message }) => message === 'post art backfilled').length, 1, 'only the post that was written');
  assert.equal(backfillLines(lines).at(-1)?.fields.posts_without_art, 1);
});

test('the Claude usage hold passes out of the backfill without a failure line or a finishing line', async () => {
  const hold = new ClaudeUsageHoldError(new Date('2026-12-30T12:00:00Z'), '5-hour limit');
  const { log, lines } = recordingLogger();
  await assert.rejects(
    withModelStub(
      async () => {
        throw hold;
      },
      () =>
        backfillPostArt('peakodds', 5, {
          log,
          storageConfigured: () => true,
          postsWithoutHero: async () => [post('first')],
          modelFor: async () => 'claude-opus-5',
          platformImageModel: async () => 'gemini-2.5-flash-image',
          resolvePromptContext: async () => promptContextFromSeed(peakoddsSeed, 'au'),
          listPosts: async () => [],
        }),
    ),
    hold,
  );

  assert.deepEqual(backfillLines(lines), []);
});

test('a run ends with one line counting the posts drawn and the posts left without art', async () => {
  const { lines, outcome } = await run({}, [post('first'), post('second'), post('third')]);

  assert.equal(outcome.posts.length, 3);
  const finishing = lines.filter(({ message }) => message === 'post art backfill finished');
  assert.equal(finishing.length, 1);
  assert.equal(finishing[0].level, 'info');
  assert.deepEqual(finishing[0].fields, {
    operation: 'post_art_backfill',
    outcome: 'ok',
    platform_id: 'peakodds',
    posts_drawn: 3,
    posts_without_art: 0,
    duration_ms: 5,
  });
  assert.equal(lines.filter(({ message }) => message === 'post art backfilled').length, 3);
});

test('a run that finds no posts still ends with its counts, both zero', async () => {
  const { lines } = await run({}, []);

  assert.equal(lines.length, 1);
  assert.equal(lines[0].message, 'post art backfill finished');
  assert.equal(lines[0].fields.posts_drawn, 0);
  assert.equal(lines[0].fields.posts_without_art, 0);
});

test('no backfill line carries a post title or a picture address', async () => {
  const { lines } = await run({
    setPostHero: async (_platformId, slug) => {
      if (slug === 'first') throw failure('disk full');
    },
  });

  const printed = JSON.stringify(lines);
  assert.doesNotMatch(printed, new RegExp(SECRET_TITLE));
  assert.doesNotMatch(printed, /storage\.example/);
});
