// Every channel post and every post insights reading is one span of its own,
// identified by its queue item, carrying the outcome it reached, and an error
// only when the post or reading genuinely failed. Against Postgres because the
// outcomes are decided by the rows the worker and collector read and write.
//
// A database of this file's own: an article published on the shared one is
// queued for every channel connected there, other suites' included, so their
// enqueues, claims, reaper and cleanup would reach this file's channels, and
// two suites deleting the queue rows they share deadlock.
//
// No network is involved: providers are stubs registered under names unique to
// this file, and the page fetcher is injected.
import '../lib/testOffline.js';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import type { DistributionItem, InsightSnapshot, PostReceipt, SocialProvider } from './types.js';
import type { ItemOutcome } from './worker.js';

const scratch = scratchDatabase('agent_job_spans');
if (reachable) await scratch.create();
// The pool binds its target when first imported, so it, and everything imported
// after it, keeps the scratch database once withEnv restores DATABASE_URL.
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () =>
  import('../db/pool.js'),
);
process.env.SITE_URL = 'https://sleekdrops.com';

const TOKEN = 'stub-spans-token-7d42c9';
const TOKEN_REF = 'channel-stub-spans-token';
process.env.CHANNEL_STUB_SPANS_TOKEN = TOKEN;
/** Names a secret no environment variable or setting holds. */
const MISSING_TOKEN_REF = 'channel-stub-spans-missing';

const { recordSpans } = await import('../lib/telemetryTesting.js');
const { recordingLogger } = await import('../lib/recordingLogger.js');
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertArticle, openPostingWindow } = await import('../db/testFixtures.js');
const { claimNextItem, DISTRIBUTION_GATE_SETTING, enqueuePublishedArticle } = await import('./queue.js');
const { registerProvider, unregisterProvider } = await import('./providers.js');
const { distributionTick, processItem } = await import('./worker.js');
const { claimDueInsights, collectItemInsights, insightsTick } = await import('./insights.js');
const { READINESS_WINDOW_SECONDS } = await import('./readiness.js');
const { PermanentProviderError, ProviderHoldError } = await import('./types.js');

if (reachable) {
  await migrate();
  await openPostingWindow('sleekdrops');
  await seedPlatforms();
  await openPostingWindow('peakodds');
  await setSetting('sleekdrops', DISTRIBUTION_GATE_SETTING, true);
}

const recording = recordSpans();
const registered: string[] = [];

beforeEach(() => recording.reset());

after(async () => {
  await recording.stop();
  for (const name of registered) unregisterProvider(name);
  await pool.end();
  if (reachable) await scratch.drop();
});

const TITLE = 'The headphones for a quiet commute';
const HERO = 'https://example.supabase.co/storage/v1/object/public/images/heroes/quiet.png';
const livePage = {
  status: 200,
  body: `<meta property="og:title" content="${TITLE} | SleekDrops" />
         <meta property="og:image" content="${HERO}" />`,
};
const notBuiltYet = { status: 404, body: '<html>Not found</html>' };

interface StubBehaviour {
  post?: (accessToken: string) => Promise<PostReceipt>;
  fetchInsights?: (accessToken: string, remotePostId: string) => Promise<InsightSnapshot>;
}

function stub(behaviour: StubBehaviour): string {
  const name = `stub-spans-${randomUUID().slice(0, 8)}`;
  const unused = async (): Promise<never> => {
    throw new Error('not used here');
  };
  const provider: SocialProvider = {
    name,
    authenticate: unused,
    refreshToken: unused,
    post: ({ accessToken }) => (behaviour.post ?? unused)(accessToken),
    fetchInsights: ({ accessToken, remotePostId }) => (behaviour.fetchInsights ?? unused)(accessToken, remotePostId),
  };
  registerProvider(provider);
  registered.push(name);
  return name;
}

async function connect(provider: string, tokenRef = TOKEN_REF): Promise<string> {
  const [row] = await q<{ id: string }>(
    `INSERT INTO channel_connections (platform_id, provider, external_account_id, token_ref)
     VALUES ('sleekdrops', $1, $2, $3) RETURNING id`,
    [provider, `page-${randomUUID().slice(0, 8)}`, tokenRef],
  );
  return row.id;
}

/**
 * Queue one finished article for one stub channel and claim it, as a tick
 * would. The channel is this test's alone, so the one item due on it is the
 * article's own.
 */
async function claimedItem(provider: string, tokenRef = TOKEN_REF): Promise<DistributionItem> {
  await connect(provider, tokenRef);
  const piece = await insertArticle({
    title: TITLE,
    frontmatter: { title: TITLE, dek: 'Four weeks on the 7:12, ranked.', heroImage: HERO },
    hero_image_source: 'generated',
  });
  await enqueuePublishedArticle(
    {
      id: piece.id,
      platform_id: piece.platform_id,
      slug: piece.slug,
      title: TITLE,
      frontmatter: { title: TITLE, dek: 'Four weeks on the 7:12, ranked.', heroImage: HERO },
      hero_image_url: null,
      hero_image_source: 'generated',
    },
    { postStatus: 'published' },
  );
  const claimed = await claimNextItem([provider]);
  assert.ok(claimed, 'the item was queued and due');
  assert.equal(claimed.slug, piece.slug, "the claim took this test's own item");
  return claimed;
}

/** A posted queue item past its first insights checkpoint, on a channel of its own. */
async function postedItem(
  provider: string,
  postedSecondsAgo = 2 * 3_600,
  tokenRef = TOKEN_REF,
): Promise<{ id: string; slug: string; remote_post_id: string }> {
  const connectionId = await connect(provider, tokenRef);
  const piece = await insertArticle();
  const [row] = await q<{ id: string; slug: string; remote_post_id: string }>(
    `INSERT INTO distribution_queue
       (article_id, slug, channel_connection_id, provider, payload, placement, status, remote_post_id, posted_at)
     VALUES ($1, $2, $3, $4, '{}'::jsonb, 'first_comment', 'posted', $5, now() - make_interval(secs => $6))
     RETURNING id, slug, remote_post_id`,
    [piece.id, piece.slug, connectionId, provider, `${randomUUID().slice(0, 8)}_900`, postedSecondsAgo],
  );
  return row;
}

function reading(impressions: number | null, clicks: number | null): InsightSnapshot {
  return { impressions, clicks, reactions: 0, fetchedAt: new Date().toISOString() };
}

function onlySpan(name: string, queueItemId: string) {
  const spans = recording.spans().filter((span) => span.name === name);
  assert.equal(spans.length, 1, `exactly one ${name} span, not ${spans.length}`);
  const [span] = spans;
  assert.equal(span.attributes.queue_item_id, queueItemId);
  assert.equal(span.parentSpanId, undefined, 'each item starts a trace of its own');
  return span;
}

async function lastError(id: string): Promise<string | null> {
  const [row] = await q<{ last_error: string | null }>('SELECT last_error FROM distribution_queue WHERE id = $1', [id]);
  return row.last_error;
}

function assertNoToken(span: { attributes: Record<string, unknown>; status: { message?: string } }): void {
  const exported = JSON.stringify(span.attributes) + (span.status.message ?? '');
  assert.ok(!exported.includes(TOKEN), 'the access token is in no attribute or status message');
}

// ── distribution.publish ───────────────────────────────────────────────────

test('a posted item is one publish span carrying its item, network, platform and outcome', { skip }, async () => {
  const provider = stub({ post: async () => ({ remotePostId: 'remote-spans-1' }) });
  const item = await claimedItem(provider);

  assert.equal(await processItem(item, { fetchPage: async () => livePage }), 'posted');

  const span = onlySpan('distribution.publish', item.id);
  assert.deepEqual(span.attributes, {
    queue_item_id: item.id,
    provider,
    slug: item.slug,
    placement: item.placement,
    platform_id: 'sleekdrops',
    outcome: 'posted',
  });
  assert.deepEqual(span.status, { code: 'unset' });
});

test('a post the network refuses for good marks its span as an error with the stored message', { skip }, async () => {
  const provider = stub({
    post: async (accessToken) => {
      throw new PermanentProviderError(`POST /me/feed rejected access_token=${accessToken}`);
    },
  });
  const item = await claimedItem(provider);

  assert.equal(await processItem(item, { fetchPage: async () => livePage }), 'failed');

  const span = onlySpan('distribution.publish', item.id);
  assert.equal(span.attributes.outcome, 'failed');
  assert.equal(span.status.code, 'error');
  assert.equal(span.status.message, await lastError(item.id));
  assert.match(span.status.message ?? '', /POST \/me\/feed rejected access_token=\[redacted/);
  assertNoToken(span);
});

test('an item whose page never appears marks its span as an error with the stored message', { skip }, async () => {
  const provider = stub({});
  const item = await claimedItem(provider);
  const late = new Date(Date.now() + (READINESS_WINDOW_SECONDS + 1) * 1_000);

  assert.equal(await processItem(item, { fetchPage: async () => notBuiltYet, now: () => late }), 'failed');

  const span = onlySpan('distribution.publish', item.id);
  assert.equal(span.status.code, 'error');
  assert.equal(span.status.message, await lastError(item.id));
  assert.match(span.status.message ?? '', /readiness gate never opened/);
});

test('an item whose connection is gone fails its span and carries no platform', { skip }, async () => {
  const provider = stub({});
  const item = await claimedItem(provider);
  await q('DELETE FROM channel_connections WHERE id = $1', [item.channelConnectionId]);

  assert.equal(await processItem(item, { fetchPage: async () => livePage }), 'failed');

  const span = onlySpan('distribution.publish', item.id);
  assert.equal(span.attributes.platform_id, undefined);
  assert.deepEqual(span.status, {
    code: 'error',
    message: 'the channel connection this item was queued for is gone',
  });
});

const notErrors: Array<{
  outcome: Exclude<ItemOutcome, 'posted' | 'failed'>;
  behaviour: StubBehaviour;
  tokenRef?: string;
  page?: typeof livePage;
}> = [
  {
    outcome: 'retry',
    behaviour: {
      post: async (accessToken) => {
        throw new Error(`HTTP 503 for access_token=${accessToken}`);
      },
    },
  },
  {
    outcome: 'held',
    behaviour: {
      post: async () => {
        throw new ProviderHoldError('the caption has no room for the link');
      },
    },
  },
  { outcome: 'blocked', behaviour: {}, tokenRef: MISSING_TOKEN_REF },
  { outcome: 'waiting', behaviour: {}, page: notBuiltYet },
];

for (const { outcome, behaviour, tokenRef, page } of notErrors) {
  test(`a ${outcome} item records its outcome on a span that is not an error`, { skip }, async () => {
    const provider = stub(behaviour);
    const item = await claimedItem(provider, tokenRef);

    assert.equal(await processItem(item, { fetchPage: async () => page ?? livePage }), outcome);

    const span = onlySpan('distribution.publish', item.id);
    assert.equal(span.attributes.outcome, outcome);
    assert.equal(span.attributes.platform_id, 'sleekdrops');
    assert.deepEqual(span.status, { code: 'unset' });
    assertNoToken(span);
  });
}

test('an unexpected throw marks the publish span as an error and still propagates', { skip }, async () => {
  const provider = stub({});
  const item = await claimedItem(provider);

  await assert.rejects(
    processItem(item, {
      fetchPage: async () => livePage,
      resolveProvider: () => {
        throw new Error('the provider registry is broken');
      },
    }),
    /the provider registry is broken/,
  );

  const span = onlySpan('distribution.publish', item.id);
  assert.equal(span.status.code, 'error');
  assert.equal(span.attributes.outcome, undefined);
});

test('a publish poll that claims nothing starts no span', { skip }, async () => {
  const idle = stub({});

  assert.deepEqual(await distributionTick({ availableProviders: () => [idle] }), []);
  assert.deepEqual(await distributionTick({ availableProviders: () => [] }), []);

  assert.deepEqual(recording.spans(), []);
});

// ── distribution.insights ──────────────────────────────────────────────────

test('a recorded reading is one insights span carrying its item, network, platform and outcome', { skip }, async () => {
  const provider = stub({ fetchInsights: async () => reading(40, 3) });
  const row = await postedItem(provider);
  const [item] = await claimDueInsights([provider]);

  assert.equal(await collectItemInsights(item), 'recorded');

  const span = onlySpan('distribution.insights', row.id);
  assert.deepEqual(span.attributes, {
    queue_item_id: row.id,
    provider,
    slug: row.slug,
    placement: 'first_comment',
    platform_id: 'sleekdrops',
    outcome: 'recorded',
  });
  assert.deepEqual(span.status, { code: 'unset' });
});

test('a flagged reading records its outcome on a span that is not an error', { skip }, async () => {
  const provider = stub({ fetchInsights: async () => reading(1_000, 0) });
  const row = await postedItem(provider);
  const [item] = await claimDueInsights([provider]);

  assert.equal(await collectItemInsights(item), 'flagged');

  const span = onlySpan('distribution.insights', row.id);
  assert.equal(span.attributes.outcome, 'flagged');
  assert.deepEqual(span.status, { code: 'unset' });
});

test('a failed insights fetch marks its span as an error with the redacted message', { skip }, async () => {
  const provider = stub({
    fetchInsights: async (accessToken) => {
      throw new Error(`GET /insights rejected access_token=${accessToken}`);
    },
  });
  const row = await postedItem(provider);
  const [item] = await claimDueInsights([provider]);

  assert.equal(await collectItemInsights(item), 'failed');

  const span = onlySpan('distribution.insights', row.id);
  assert.equal(span.attributes.outcome, 'failed');
  assert.equal(span.status.code, 'error');
  assert.match(span.status.message ?? '', /^GET \/insights rejected access_token=\[redacted/);
  assertNoToken(span);
});

test('an unavailable reading records its outcome on a span that is not an error', { skip }, async () => {
  const provider = stub({ fetchInsights: async () => reading(40, 3) });
  const row = await postedItem(provider, 2 * 3_600, MISSING_TOKEN_REF);
  const [item] = await claimDueInsights([provider]);

  assert.equal(await collectItemInsights(item), 'unavailable');

  const span = onlySpan('distribution.insights', row.id);
  assert.equal(span.attributes.outcome, 'unavailable');
  assert.equal(span.attributes.platform_id, 'sleekdrops');
  assert.deepEqual(span.status, { code: 'unset' });
});

test('a reading the database refuses is an error span, logged inside it, and the rest of the batch is still read', { skip }, async () => {
  // A counter Postgres cannot store as an integer makes the metrics insert throw.
  let refusedPostId = '';
  const provider = stub({
    fetchInsights: async (_accessToken, remotePostId) =>
      remotePostId === refusedPostId ? reading(1.5, 0) : reading(40, 3),
  });
  const refused = await postedItem(provider);
  refusedPostId = refused.remote_post_id;
  const read = await postedItem(provider);

  // The error line must be written while the reading's span is still open,
  // so it carries that span's trace: a span is recorded only once it ends.
  const { log, lines } = recordingLogger();
  const logError = log.error;
  let spanEndedBeforeErrorLine: boolean | undefined;
  log.error = (message, fields) => {
    spanEndedBeforeErrorLine = recording.spans().some((span) => span.attributes.queue_item_id === refused.id);
    logError(message, fields);
  };

  const outcomes = await insightsTick({ availableProviders: () => [provider], log });
  assert.deepEqual([...outcomes].sort(), ['failed', 'recorded']);

  const errorLines = lines.filter((line) => line.level === 'error');
  assert.equal(errorLines.length, 1);
  assert.equal(errorLines[0].message, 'post insights reading could not be completed');
  assert.equal(errorLines[0].fields.queue_item_id, refused.id);
  assert.equal(spanEndedBeforeErrorLine, false, 'the error line is written inside the reading span');

  const refusedSpan = recording.spans().find((span) => span.attributes.queue_item_id === refused.id);
  assert.ok(refusedSpan);
  assert.equal(refusedSpan.name, 'distribution.insights');
  assert.equal(refusedSpan.attributes.outcome, 'failed');
  assert.equal(refusedSpan.status.code, 'error');
  assert.match(refusedSpan.status.message ?? '', /^PostgreSQL error of type '.+' occurred \(code: 22P02\)$/);
  const readSpan = recording.spans().find((span) => span.attributes.queue_item_id === read.id);
  assert.equal(readSpan?.attributes.outcome, 'recorded');
});

test('an insights poll that claims nothing starts no span', { skip }, async () => {
  const idle = stub({});

  assert.deepEqual(await insightsTick({ availableProviders: () => [idle] }), []);

  assert.deepEqual(recording.spans(), []);
});
