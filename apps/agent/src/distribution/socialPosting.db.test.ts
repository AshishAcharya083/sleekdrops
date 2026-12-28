// A site's social posting setup against the real database: the routes that
// read and save it, the filter and the slot an enqueue applies, and the
// re-check at claim that moves an item without spending an attempt.
//
// Everything runs on a platform of this file's own, because the setup is a
// per-site row and other suites post to SleekDrops at the same time.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { poolSkip } from '../db/testProbe.js';

const { pool, q, setSetting } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { insertPlatformCopy } = await import('../db/testFixtures.js');
const { TEST_OPERATOR_AUTH, call } = await import('../api/testClient.js');
const { createApp } = await import('../api/server.js');
const { captureConsole } = await import('../lib/captureConsole.js');
const { withEnv } = await import('../lib/testEnv.js');
const { claimNextItem, DISTRIBUTION_GATE_SETTING, enqueuePublishedArticle } = await import('./queue.js');
const { registerProvider, unregisterProvider } = await import('./providers.js');
const { processItem } = await import('./worker.js');
const { saveSocialPosting, defaultSocialPosting, TIME_ZONE_ERROR } = await import('./socialPosting.js');

import type { SocialPosting } from './socialPosting.js';
import type { DistributableArticle, SocialProvider } from './types.js';

const skip = await poolSkip(pool);
const reachable = skip === false;

const PLATFORM = `test-social-${randomUUID().slice(0, 8)}`;
const SITE_URL = `https://${PLATFORM}.example.test`;
const PROVIDER = `stub-social-${randomUUID().slice(0, 8)}`;
let removePlatform = async (): Promise<void> => {};

/** A provider that must never be asked to post: every item here waits for its slot. */
const neverPosts: SocialProvider = {
  name: PROVIDER,
  authenticate: async () => assert.fail('not used here'),
  refreshToken: async () => assert.fail('not used here'),
  post: async () => assert.fail('an item outside its posting window was posted'),
  fetchInsights: async () => assert.fail('not used here'),
};

if (reachable) {
  await migrate();
  removePlatform = await insertPlatformCopy(PLATFORM);
  await setSetting(PLATFORM, DISTRIBUTION_GATE_SETTING, true);
  registerProvider(neverPosts);
}

after(async () => {
  unregisterProvider(PROVIDER);
  if (reachable) {
    await q('DELETE FROM channel_connections WHERE platform_id = $1', [PLATFORM]);
    await q('DELETE FROM articles WHERE platform_id = $1', [PLATFORM]);
    await removePlatform();
  }
  await pool.end();
});

const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH });
const PATH = '/api/distribution/social-posting';

/** The site's own choices, as the copied profile has them. */
async function profile(): Promise<{ postTypes: string[]; categories: string[] }> {
  const [row] = await q<{ post_types: string[]; categories: string[] }>(
    'SELECT post_types, categories FROM platforms WHERE id = $1',
    [PLATFORM],
  );
  return { postTypes: row.post_types, categories: row.categories };
}

async function setup(fields: Partial<SocialPosting>): Promise<void> {
  await saveSocialPosting(PLATFORM, { ...defaultSocialPosting(await profile()), ...fields });
}

/** The one channel the site has: an enqueue fans out to every channel, so earlier tests' go first. */
async function connect(): Promise<string> {
  await q('DELETE FROM channel_connections WHERE platform_id = $1', [PLATFORM]);
  const [row] = await q<{ id: string }>(
    `INSERT INTO channel_connections (platform_id, provider, external_account_id, token_ref)
     VALUES ($1, $2, $3, 'channel-stub-social-token') RETURNING id`,
    [PLATFORM, PROVIDER, `page-${randomUUID().slice(0, 8)}`],
  );
  return row.id;
}

async function article(fields: { category?: string; post_type?: string } = {}): Promise<DistributableArticle> {
  const slug = `social-setup-${randomUUID().slice(0, 8)}`;
  const [row] = await q<{ id: string }>(
    `INSERT INTO articles (platform_id, edition_id, title, slug, category, post_type, stage, status, frontmatter)
     VALUES ($1, 'au', 'A quiet commute', $2, $3, $4, 'done', 'done', '{"title": "A quiet commute"}'::jsonb)
     RETURNING id`,
    [PLATFORM, slug, fields.category ?? 'Tech', fields.post_type ?? 'guide'],
  );
  return {
    id: row.id,
    platform_id: PLATFORM,
    slug,
    title: 'A quiet commute',
    frontmatter: { title: 'A quiet commute' },
    hero_image_url: null,
    hero_image_source: 'generated',
  };
}

function enqueue(target: DistributableArticle) {
  return withEnv({ TEST_PLATFORM_SITE_URL: SITE_URL }, () =>
    enqueuePublishedArticle(target, { postStatus: 'published' }),
  );
}

async function queued(channelId: string): Promise<Array<{ id: string; scheduled_at: Date; attempts: number; status: string }>> {
  return q('SELECT id, scheduled_at, attempts, status FROM distribution_queue WHERE channel_connection_id = $1 ORDER BY scheduled_at', [
    channelId,
  ]);
}

const UTC_DAY_MS = 24 * 3_600_000;

test('a site that never saved its setup reads the defaults, with its own post types and categories to pick from', { skip }, async () => {
  const site = await profile();
  const reply = await call<{ social_posting: SocialPosting; choices: { post_types: string[]; categories: string[]; networks: string[] } }>(
    app,
    PLATFORM,
    PATH,
  );
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body.social_posting, defaultSocialPosting(site));
  assert.deepEqual(reply.body.choices.post_types, site.postTypes);
  assert.deepEqual(reply.body.choices.categories, site.categories);
  assert.ok(reply.body.choices.networks.includes('instagram'));
});

test('a save stores the setup, logs one line, and the next read returns it', { skip }, async () => {
  const site = await profile();
  const body = {
    ...defaultSocialPosting(site),
    post_types: [site.postTypes[0]],
    time_zone: 'Australia/Perth',
    start_hour: 9,
    end_hour: 17,
    voice_notes: 'Dry and practical.',
    hashtags: ['#deals'],
  };
  const output = captureConsole(['log']);
  let saved;
  try {
    saved = await call<{ social_posting: SocialPosting }>(app, PLATFORM, PATH, { method: 'PUT', body });
  } finally {
    output.restore();
  }
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.social_posting, { ...body, hashtags: ['deals'] });
  const lines = output.lines.filter((line) => line.includes('"social posting saved"'));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(`"platform_id":"${PLATFORM}"`));
  assert.ok(!lines[0].includes('Dry and practical'), 'the request body is not logged');

  const read = await call<{ social_posting: SocialPosting }>(app, PLATFORM, PATH);
  assert.deepEqual(read.body.social_posting, saved.body.social_posting);
});

test('a refused save names the field and changes nothing', { skip }, async () => {
  const before = await call<{ social_posting: SocialPosting }>(app, PLATFORM, PATH);
  const refused = await call<{ error: string }>(app, PLATFORM, PATH, {
    method: 'PUT',
    body: { ...before.body.social_posting, time_zone: 'Australia/Sidney', daily_limit: 2 },
  });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, `time_zone: ${TIME_ZONE_ERROR}`);
  const after = await call<{ social_posting: SocialPosting }>(app, PLATFORM, PATH);
  assert.deepEqual(after.body.social_posting, before.body.social_posting);
});

test("another site's setup is neither read nor written through this one", { skip }, async () => {
  await setup({ voice_notes: 'Only for the copy site.' });
  const sleekdrops = await call<{ social_posting: SocialPosting }>(app, 'sleekdrops', PATH);
  assert.notEqual(sleekdrops.body.social_posting.voice_notes, 'Only for the copy site.');
});

test('an article whose category or post type the site did not select is not queued, and says why', { skip }, async () => {
  await setup({ categories: ['Home'], start_hour: 0, end_hour: 24, time_zone: 'UTC' });
  const channel = await connect();
  const output = captureConsole(['log']);
  let byCategory;
  try {
    byCategory = await enqueue(await article({ category: 'Tech' }));
  } finally {
    output.restore();
  }
  assert.deepEqual(byCategory, {
    created: 0,
    alreadyQueued: 0,
    skipped: 'filtered',
    filter: { field: 'category', value: 'Tech' },
  });
  assert.deepEqual(await queued(channel), []);
  const line = output.lines.find((text) => text.includes('"not queued for distribution"'));
  assert.ok(line?.includes(`"platform_id":"${PLATFORM}"`));
  assert.ok(line?.includes('"reason":"not distributed (category Tech not selected)"'));

  await setup({ post_types: ['roundup'], start_hour: 0, end_hour: 24, time_zone: 'UTC' });
  const byType = await enqueue(await article({ post_type: 'guide', category: 'Home' }));
  assert.deepEqual(byType.filter, { field: 'post_type', value: 'guide' });
});

test('an enqueue outside the posting hours is due at the next opening, and the next one a gap after it', { skip }, async () => {
  const now = new Date();
  // A one-hour UTC window that is never the current hour.
  const startHour = now.getUTCHours() < 12 ? 12 : 1;
  await setup({ time_zone: 'UTC', start_hour: startHour, end_hour: startHour + 2, min_gap_minutes: 30 });
  const channel = await connect();

  const first = await enqueue(await article());
  const second = await enqueue(await article());
  assert.equal(first.created, 1);
  assert.equal(second.created, 1);

  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const opening = dayStart + (startHour === 12 ? 0 : UTC_DAY_MS) + startHour * 3_600_000;
  const items = await queued(channel);
  assert.deepEqual(
    items.map((item) => item.scheduled_at.getTime()),
    [opening, opening + 30 * 60_000],
  );
});

test('a claimed item now outside its hours is put back for its slot without spending an attempt', { skip }, async () => {
  await setup({ time_zone: 'UTC', start_hour: 0, end_hour: 24 });
  const channel = await connect();
  await enqueue(await article());
  // A retry that has already spent one attempt, due now - and then the window changes under it.
  // It was already waiting on the site's rebuild, so its readiness clock is running.
  await q(
    `UPDATE distribution_queue
        SET attempts = 1, scheduled_at = now() - interval '1 minute', readiness_started_at = now() - interval '5 minutes'
      WHERE channel_connection_id = $1`,
    [channel],
  );
  await setup({ time_zone: 'UTC', start_hour: 9, end_hour: 17 });

  const item = await claimNextItem([PROVIDER]);
  assert.ok(item);
  const outcome = await processItem(item, { now: () => new Date('2027-01-04T03:00:00.000Z') });

  assert.equal(outcome, 'scheduled');
  const [row] = await queued(channel);
  assert.equal(row.status, 'pending');
  assert.equal(row.attempts, 1, 'no attempt spent, none handed back');
  assert.equal(row.scheduled_at.toISOString(), '2027-01-04T09:00:00.000Z');
  const [{ readiness_started_at }] = await q<{ readiness_started_at: Date | null }>(
    'SELECT readiness_started_at FROM distribution_queue WHERE id = $1',
    [row.id],
  );
  assert.equal(readiness_started_at, null, 'the full readiness wait starts again at the slot');
});

test('a claimed item on a channel already at its daily limit waits for the next local day', { skip }, async () => {
  await setup({ time_zone: 'UTC', start_hour: 0, end_hour: 24, daily_limit: 1, min_gap_minutes: 0 });
  const channel = await connect();
  await enqueue(await article());
  await enqueue(await article());
  const [firstItem] = await queued(channel);
  await q(`UPDATE distribution_queue SET status = 'posted', posted_at = now() WHERE id = $1`, [firstItem.id]);
  await q(`UPDATE distribution_queue SET scheduled_at = now() WHERE channel_connection_id = $1 AND status = 'pending'`, [channel]);

  const item = await claimNextItem([PROVIDER]);
  assert.ok(item);
  const now = new Date();
  assert.equal(await processItem(item, { now: () => now }), 'scheduled');
  const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + UTC_DAY_MS;
  const waiting = (await queued(channel)).find((row) => row.status === 'pending');
  assert.equal(waiting?.scheduled_at.getTime(), nextDay);
  assert.equal(waiting?.attempts, 0);
});
