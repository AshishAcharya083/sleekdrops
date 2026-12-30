// The post art backfill tick against the real posts, settings, lease and
// session tables: which platforms it visits, how its lease spaces and guards
// the runs, and when it asks for a rebuild. The model, the image model, the
// bucket and the rebuild dispatch are stand-ins. A database of this file's
// own, because the runs read every post the platform has.
import '../lib/testOffline.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { recordingLogger } from '../lib/recordingLogger.js';

const scratch = scratchDatabase('agent_post_art_backfill_tick');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { loadPlatform } = await import('../platform/registry.js');
const { insertPost } = await import('../db/testFixtures.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const { ClaudeUsageHoldError } = await import('../llm/claudeUsage.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { WORKER_ENABLED_SETTING } = await import('./platforms.js');
const { backfillPostArt } = await import('./postArtBackfill.js');
const { POST_ART_BACKFILL_EVERY_MINUTES, POST_ART_BACKFILL_POSTS, backfillPlatformArt, postArtBackfillTick } = await import(
  './postArtBackfillTick.js'
);

import type { PostArtBackfillTickDeps } from './postArtBackfillTick.js';
import type { StubbedCall } from '../llm/modelStub.js';
import type { LoggedLine } from '../lib/recordingLogger.js';

const CONCEPT = { concept: 'A bowler at full stretch under storm clouds.', alt: 'A bowler delivering under dark clouds' };
const ACCEPT = { accept: true, reason: 'Anonymous figures and no text.' };
const TURNED_DOWN = { accept: false, reason: 'The scoreboard shows letters.' };

const drawing = await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 27, g: 21, b: 48 } } })
  .png()
  .toBuffer();

/** A model that writes a concept for every post and gives every drawing `verdict`, or answers call `i` as `override` says. */
const model =
  (verdict: object = ACCEPT, override: (i: number) => Error | undefined = () => undefined) =>
  async (call: StubbedCall): Promise<string> => {
    const answer = override(calls++) ?? (call.images ? verdict : CONCEPT);
    if (answer instanceof Error) throw answer;
    return JSON.stringify(answer);
  };
let calls = 0;

interface World {
  deps: PostArtBackfillTickDeps;
  dispatched: string[];
  backfilled: string[];
  lines: LoggedLine[];
}

/** The tick's outside world: an agent copy named `copy`, a rebuild that starts, and a backfill that records whom it ran for. */
function world(copy = 'copy-a', over: PostArtBackfillTickDeps = {}): World {
  const dispatched: string[] = [];
  const backfilled: string[] = [];
  const { log, lines } = recordingLogger();
  return {
    dispatched,
    backfilled,
    lines,
    deps: {
      log,
      claimedBy: () => copy,
      model: async () => 'claude-opus-5',
      heldForUsage: async () => false,
      dispatch: async (platformId) => {
        dispatched.push(platformId);
      },
      backfill: (platformId, limit, deps) => {
        backfilled.push(platformId);
        return backfillPostArt(platformId, limit, deps);
      },
      backfillDeps: {
        log,
        storageConfigured: () => true,
        modelFor: async () => 'claude-opus-5',
        platformImageModel: async () => 'gemini-2.5-flash-image',
        generateImage: async () => ({ data: drawing, mimeType: 'image/png' }),
        uploadImage: async (name) => `https://storage.example/${name}`,
      },
      ...over,
    },
  };
}

const peakoddsPost = (slug: string, event: string) =>
  insertPost(q, {
    platform_id: 'peakodds',
    edition_id: 'au',
    slug,
    category: 'Cricket',
    status: 'published',
    title: `Post ${slug}`,
    frontmatter_json: { title: `Post ${slug}`, dek: `About ${slug}.` },
    body_md: '## The first section\n\nText.',
    event_starts_at: event,
  });

async function heroesOf(platformId: string): Promise<Record<string, unknown>> {
  const rows = await q<{ slug: string; hero: unknown }>(
    "SELECT slug, frontmatter_json->'heroImage' hero FROM posts WHERE platform_id = $1 ORDER BY slug",
    [platformId],
  );
  return Object.fromEntries(rows.map(({ slug, hero }) => [slug, hero !== null]));
}

const leaseOf = async (platformId: string) =>
  (
    await q<{ claimed_by: string | null; started_ago_minutes: number }>(
      `SELECT claimed_by, extract(epoch FROM now() - last_started_at) / 60 started_ago_minutes
         FROM post_art_backfill_leases WHERE platform_id = $1`,
      [platformId],
    )
  )[0];

const peakodds = () => loadPlatform('peakodds');

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

beforeEach(async () => {
  if (!reachable) return;
  await q('DELETE FROM posts');
  await q('DELETE FROM post_art_backfill_leases');
  await q('DELETE FROM agent_sessions');
  await setSetting('peakodds', WORKER_ENABLED_SETTING, true);
  clearSettingsCaches();
  calls = 0;
  await peakoddsPost('first', '2026-12-01T08:00:00Z');
  await peakoddsPost('second', '2026-12-02T08:00:00Z');
  await peakoddsPost('third', '2026-12-03T08:00:00Z');
  await peakoddsPost('fourth', '2026-12-04T08:00:00Z');
  await insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: 'a-photo-post', frontmatter_json: { title: 'SleekDrops post' } });
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('a run draws art for a few posts, rebuilds the site once and bills the model work', { skip }, async () => {
  const { deps, dispatched, lines } = world();
  await withModelStub(model(), () => postArtBackfillTick(deps));

  assert.deepEqual(await heroesOf('peakodds'), { first: true, fourth: false, second: true, third: true });
  assert.equal(POST_ART_BACKFILL_POSTS, 3);
  assert.deepEqual(dispatched, ['peakodds'], 'one rebuild for the whole run');
  assert.deepEqual(await heroesOf('sleekdrops'), { 'a-photo-post': false }, 'a site that does not draw its art is not visited');
  const sessions = await q<{ agent: string; article_id: string | null; status: string; summary: string; llm_calls: number }>(
    'SELECT agent, article_id, status, summary, llm_calls FROM agent_sessions',
  );
  assert.deepEqual(sessions, [
    {
      agent: 'image_agent',
      article_id: null,
      status: 'done',
      summary: 'post art backfill: drew art for 3 of 3 posts without a picture',
      llm_calls: 6,
    },
  ]);
  assert.equal((await leaseOf('peakodds')).claimed_by, null, 'the lease is let go');
  assert.ok(lines.some((line) => line.message === 'post art rebuild dispatched' && line.fields.posts_stored === 3));
});

test('a paused platform gets no art and no rebuild', { skip }, async () => {
  await setSetting('peakodds', WORKER_ENABLED_SETTING, false);
  clearSettingsCaches();
  const { deps, dispatched, backfilled } = world();

  await withModelStub(model(), () => postArtBackfillTick(deps));

  assert.deepEqual([backfilled, dispatched], [[], []]);
  assert.deepEqual(await heroesOf('peakodds'), { first: false, fourth: false, second: false, third: false });
  assert.equal(await leaseOf('peakodds'), undefined, 'not even a lease is taken');
});

test('one copy at a time runs, and the next run waits its turn across every copy', { skip }, async () => {
  await q(
    `INSERT INTO post_art_backfill_leases (platform_id, claimed_by, lease_expires_at, last_started_at)
     VALUES ('peakodds', 'copy-b', now() + interval '5 minutes', now() - interval '2 hours')`,
  );
  const held = world('copy-a');
  assert.equal((await backfillPlatformArt(await peakodds(), held.deps)).outcome, 'busy', 'another copy holds the lease');
  assert.deepEqual(held.backfilled, []);

  await q(`UPDATE post_art_backfill_leases SET lease_expires_at = now() - interval '1 second'`);
  const platform = await peakodds();
  const first = await withModelStub(model(), () => backfillPlatformArt(platform, held.deps));
  assert.equal(first.outcome, 'ran', 'a lapsed lease is taken over');

  const again = world('copy-c');
  assert.equal((await backfillPlatformArt(await peakodds(), again.deps)).outcome, 'busy');
  assert.deepEqual(again.backfilled, [], `no second run within ${POST_ART_BACKFILL_EVERY_MINUTES} minutes`);
});

test('a run that stores no art asks for no rebuild', { skip }, async () => {
  const { deps, dispatched } = world();
  const platform = await peakodds();
  const run = await withModelStub(model(TURNED_DOWN), () => backfillPlatformArt(platform, deps));

  assert.deepEqual([run.outcome, run.stored, run.rebuild], ['ran', 0, null]);
  assert.deepEqual(dispatched, []);
  assert.deepEqual(await heroesOf('peakodds'), { first: false, fourth: false, second: false, third: false });
});

test('a rebuild that cannot be started is one error line, and the art stays stored', { skip }, async () => {
  const { deps, lines } = world('copy-a', {
    dispatch: async () => {
      throw new Error('GitHub answered 502');
    },
  });
  const platform = await peakodds();
  const run = await withModelStub(model(), () => backfillPlatformArt(platform, deps));

  assert.deepEqual(run.rebuild, { dispatched: false, dispatch_error: 'GitHub answered 502' });
  assert.equal(run.stored, 3);
  assert.deepEqual(
    lines.filter((line) => line.level === 'error').map(({ message, fields }) => [message, fields.platform_id, fields.error]),
    [['post art rebuild dispatch failed', 'peakodds', 'GitHub answered 502']],
  );
});

test('the Claude usage hold hands the run back, and the art drawn before it still gets its rebuild', { skip }, async () => {
  const hold = new ClaudeUsageHoldError(new Date('2026-12-30T12:00:00Z'), '5-hour limit');
  const { deps, dispatched } = world();
  const platform = await peakodds();
  const run = await withModelStub(
    model(ACCEPT, (i) => (i === 2 ? hold : undefined)),
    () => backfillPlatformArt(platform, deps),
  );

  assert.deepEqual([run.outcome, run.stored], ['held', 1]);
  assert.deepEqual(dispatched, ['peakodds']);
  const lease = await leaseOf('peakodds');
  assert.equal(lease.claimed_by, null);
  assert.ok(lease.started_ago_minutes >= POST_ART_BACKFILL_EVERY_MINUTES, 'the run is not counted, so the next may start at once');
  const [session] = await q<{ status: string; summary: string }>('SELECT status, summary FROM agent_sessions');
  assert.deepEqual(session, {
    status: 'done',
    summary: 'post art backfill: drew art for 1 post without a picture, then waited for the Claude usage hold',
  });
});

test('a platform whose Claude runs are held is passed over before its lease is taken', { skip }, async () => {
  const { deps, backfilled } = world('copy-a', { heldForUsage: async () => true });
  const run = await backfillPlatformArt(await peakodds(), deps);

  assert.equal(run.outcome, 'held');
  assert.deepEqual(backfilled, []);
  assert.equal(await leaseOf('peakodds'), undefined);
});

test("a platform's failure is one error line, never a failed tick", { skip }, async () => {
  const { deps, lines } = world('copy-a', {
    model: async () => {
      throw new Error('image_agent is set to run on claude-opus-5. Claude engine not configured');
    },
  });
  await postArtBackfillTick(deps);

  assert.deepEqual(
    lines.map(({ level, message, fields }) => [level, message, fields.platform_id]),
    [['error', 'post art backfill failed', 'peakodds']],
  );
});
