// The art backfill against the shared posts table: which of a platform's posts
// it draws for, how many, in which order, and what it writes into each one's
// frontmatter. The model, the image model and the bucket are stand-ins; the
// posts, the prompt context and the hero write are real. A database of this
// file's own, because the order and the limit are over every post the platform has.
import '../lib/testOffline.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_post_art_backfill');
if (reachable) await scratch.create();
const { pool, q } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertPost } = await import('../db/testFixtures.js');
const { ClaudeUsageHoldError } = await import('../llm/claudeUsage.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { backfillPostArt } = await import('./postArtBackfill.js');

import type { PostArtBackfillDeps } from './postArtBackfill.js';
import type { StubbedCall } from '../llm/modelStub.js';

const CONCEPT = { concept: 'A bowler at full stretch under storm clouds.', alt: 'A bowler delivering under dark clouds' };
const ACCEPT = { accept: true, reason: 'Anonymous figures and no text.' };

const drawing = await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 27, g: 21, b: 48 } } })
  .png()
  .toBuffer();

const uploaded: string[] = [];
const deps: PostArtBackfillDeps = {
  storageConfigured: () => true,
  modelFor: async () => 'claude-opus-5',
  platformImageModel: async () => 'gemini-2.5-flash-image',
  generateImage: async () => ({ data: drawing, mimeType: 'image/png' }),
  uploadImage: async (name) => {
    uploaded.push(name);
    return `https://storage.example/${name}`;
  },
};

/** A model that writes a concept for every post and passes every drawing, or answers `call` as `override` says. */
const model =
  (override: (call: StubbedCall, i: number) => object | Error | undefined = () => undefined) =>
  async (call: StubbedCall): Promise<string> => {
    const i = calls.push(call) - 1;
    const answer = override(call, i) ?? (call.images ? ACCEPT : CONCEPT);
    if (answer instanceof Error) throw answer;
    return JSON.stringify(answer);
  };
let calls: StubbedCall[] = [];

const peakoddsPost = (slug: string, fields: { event?: string; heroImage?: string; status?: string } = {}) =>
  insertPost(q, {
    platform_id: 'peakodds',
    edition_id: 'au',
    slug,
    category: 'Cricket',
    status: fields.status ?? 'published',
    title: `Post ${slug}`,
    frontmatter_json: { title: `Post ${slug}`, dek: `About ${slug}.`, ...(fields.heroImage ? { heroImage: fields.heroImage } : {}) },
    body_md: '## The first section\n\nText.\n\n### A smaller heading\n\n## The second section\n\nMore text.',
    ...(fields.event ? { event_starts_at: fields.event } : {}),
  });

async function frontmatterOf(platformId: string, slug: string): Promise<Record<string, unknown>> {
  const [row] = await q<{ frontmatter_json: Record<string, unknown> }>(
    'SELECT frontmatter_json FROM posts WHERE platform_id = $1 AND slug = $2',
    [platformId, slug],
  );
  return row.frontmatter_json;
}

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

beforeEach(async () => {
  if (!reachable) return;
  await q('DELETE FROM posts');
  uploaded.length = 0;
  calls = [];
  await peakoddsPost('late-event', { event: '2026-12-20T08:00:00Z' });
  await peakoddsPost('no-event');
  await peakoddsPost('early-event', { event: '2026-12-01T08:00:00Z' });
  await peakoddsPost('mid-event', { event: '2026-12-10T08:00:00Z' });
  await peakoddsPost('has-art', { event: '2026-11-01T08:00:00Z', heroImage: 'https://storage.example/heroes/peakodds/has-art.png' });
  await peakoddsPost('draft', { event: '2026-10-01T08:00:00Z', status: 'draft' });
  await insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: 'early-event', frontmatter_json: { title: 'SleekDrops post' } });
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('the backfill draws for no more published posts without art than its limit, the oldest event first', { skip }, async () => {
  const { posts, tracker } = await withModelStub(model(), () => backfillPostArt('peakodds', 2, deps));

  assert.deepEqual(
    posts.map(({ slug, heroImage }) => [slug, heroImage?.startsWith('https://storage.example/heroes/peakodds/')]),
    [
      ['early-event', true],
      ['mid-event', true],
    ],
  );
  assert.equal(tracker.llmCalls, 4, 'a concept and a check for each post');
  assert.match(calls[0].prompt, /Title: Post early-event\nSummary: About early-event\.\nSport: Cricket\nIts sections: The first section; The second section\n/);
  assert.deepEqual(await frontmatterOf('peakodds', 'early-event'), {
    title: 'Post early-event',
    dek: 'About early-event.',
    heroImage: posts[0].heroImage,
    heroAlt: 'AI illustration: A bowler delivering under dark clouds',
  });
  for (const slug of ['late-event', 'no-event', 'draft']) {
    assert.equal((await frontmatterOf('peakodds', slug)).heroImage, undefined, `${slug} is left for a later run`);
  }
  assert.equal((await frontmatterOf('peakodds', 'has-art')).heroImage, 'https://storage.example/heroes/peakodds/has-art.png');
  assert.deepEqual(await frontmatterOf('sleekdrops', 'early-event'), { title: 'SleekDrops post' }, "another platform's post of the same slug is untouched");
});

test('a post the art director cannot draw for keeps no art, and the next one is still drawn', { skip }, async () => {
  const turnedDown = { accept: false, reason: 'The scoreboard shows letters.' };
  const { posts } = await withModelStub(
    model((call, i) => (call.images && i < 3 ? turnedDown : undefined)),
    () => backfillPostArt('peakodds', 2, deps),
  );

  assert.deepEqual(posts.map(({ slug, heroImage }) => [slug, heroImage !== null]), [
    ['early-event', false],
    ['mid-event', true],
  ]);
  assert.equal((await frontmatterOf('peakodds', 'early-event')).heroImage, undefined);
});

test('the Claude usage hold stops the backfill, keeping the art already drawn', { skip }, async () => {
  const hold = new ClaudeUsageHoldError(new Date('2026-12-30T12:00:00Z'), '5-hour limit');
  await assert.rejects(
    withModelStub(model((_call, i) => (i === 2 ? hold : undefined)), () => backfillPostArt('peakodds', 3, deps)),
    hold,
  );

  assert.match(String((await frontmatterOf('peakodds', 'early-event')).heroImage), /^https:\/\/storage\.example\//);
  assert.equal((await frontmatterOf('peakodds', 'mid-event')).heroImage, undefined);
  assert.equal(uploaded.length, 1);
});

test('posts whose art keeps failing wait a day behind the rest, so the next runs reach the posts after them', { skip }, async () => {
  const turnedDown = { accept: false, reason: 'The scoreboard shows letters.' };
  const slugsOf = (run: Awaited<ReturnType<typeof backfillPostArt>>) =>
    run.posts.map(({ slug, heroImage }) => [slug, heroImage !== null]);

  const failing = await withModelStub(model((call) => (call.images ? turnedDown : undefined)), () =>
    backfillPostArt('peakodds', 2, deps),
  );
  assert.deepEqual(slugsOf(failing), [
    ['early-event', false],
    ['mid-event', false],
  ]);

  const next = await withModelStub(model(), () => backfillPostArt('peakodds', 2, deps));
  assert.deepEqual(slugsOf(next), [
    ['late-event', true],
    ['no-event', true],
  ]);

  calls = [];
  const cooling = await withModelStub(model(), () => backfillPostArt('peakodds', 2, deps));
  assert.deepEqual(cooling.posts, [], 'the failed posts are not tried again within the day');
  assert.equal(calls.length, 0);

  await q(`UPDATE post_art_attempts SET last_tried_at = now() - interval '25 hours' WHERE platform_id = 'peakodds'`);
  const retried = await withModelStub(model(), () => backfillPostArt('peakodds', 2, deps));
  assert.deepEqual(slugsOf(retried), [
    ['early-event', true],
    ['mid-event', true],
  ]);
});
