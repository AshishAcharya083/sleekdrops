// The Claude usage hold where the work is: the worker's claim, a stage that
// meets the limit, the topic scout and a social post. A database of this
// file's own, because the subscription token saved here would make every
// other suite's model check stand down. No model runs: the hold is set from a
// probe answered by a stand-in for fetch, stage bodies are stand-ins, and the
// only tokens anywhere in this file are made up.
import '../lib/testOffline.js';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';

const scratch = scratchDatabase('agent_claude_usage_hold');
if (reachable) {
  await scratch.create();
  process.env.DATABASE_URL = scratch.url;
}
process.env.SITE_URL = 'https://sleekdrops.com';
// A Claude CLI started by mistake would talk to nothing rather than to Anthropic.
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
const CHANNEL_TOKEN = 'stub-channel-token-7d2e';
process.env.CHANNEL_STUB_USAGE_TOKEN = CHANNEL_TOKEN;

const { pool, q } = await import('../db/pool.js');
const { openPostingWindow } = await import('../db/testFixtures.js');
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const { saveLlmSettings } = await import('../llm/index.js');
const usage = await import('../llm/claudeUsage.js');
const { claimNext, stagesOnClaudeHold } = await import('./worker.js');
const { runStage, updateArticle } = await import('./runner.js');
const { claimNextScoutRun, enqueueScoutRun, runClaimedScout, scoutWaitsForClaude } = await import('./scout.js');
const { claimNextItem, enqueuePublishedArticle, getItem, storeRenderedPayload } = await import(
  '../distribution/queue.js'
);
const { registerProvider, unregisterProvider } = await import('../distribution/providers.js');
const { processItem } = await import('../distribution/worker.js');
const { writeHeadline } = await import('../distribution/render/copy.js');
const { channelSpec } = await import('../distribution/render/channels.js');

import type { DistributionItem, PostReceipt, SocialProvider } from '../distribution/types.js';
import type { ArticleRow, Stage } from './types.js';

const TOKEN = 'sk-ant-oat01-test-only-not-a-real-token';
const PLATFORMS = ['sleekdrops', 'peakodds'];
const HOUR = 3_600_000;

if (reachable) {
  await migrate();
  await openPostingWindow('sleekdrops');
  await seedPlatforms();
  await openPostingWindow('peakodds');
}

const providers: string[] = [];
const realFetch = globalThis.fetch;

after(async () => {
  globalThis.fetch = realFetch;
  for (const name of providers) unregisterProvider(name);
  await pool.end();
  if (reachable) await scratch.drop();
});

/** Every outbound request this file makes goes here; only the usage probe is answered. */
let probeReply: () => Response = () => new Response('{}', { status: 500 });
const sent: string[] = [];

beforeEach(async () => {
  if (!reachable) return;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const target = String(url);
    sent.push(target);
    if (target === usage.USAGE_PROBE.url) return probeReply();
    throw new TypeError(`fetch failed: this test makes no call to ${target}`);
  }) as typeof fetch;
  sent.length = 0;
  await q("DELETE FROM shared_settings WHERE key IN ('claude_usage', 'llm_credentials')");
  await q("DELETE FROM settings WHERE key = 'llm'");
  await q('DELETE FROM agent_sessions');
  await q('DELETE FROM articles');
  await q('DELETE FROM scout_runs');
  // SleekDrops writes on Claude with the subscription token; PeakOdds on Gemini.
  await saveLlmSettings('sleekdrops', { claude_token: TOKEN });
  await saveLlmSettings('peakodds', { prose_engine: 'gemini' });
  clearSettingsCaches();
});

const probesSent = () => sent.filter((url) => url === usage.USAGE_PROBE.url).length;

function usageReply(status: number, fields: Record<string, string>): Response {
  return new Response('{}', {
    status,
    headers: Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [`anthropic-ratelimit-unified-${key}`, value]),
    ),
  });
}

/** The token at its five-hour limit, resetting two hours from now. */
function atLimit(): { reply: () => Response; reset: Date } {
  const reset = new Date(Math.ceil((Date.now() + 2 * HOUR) / 1000) * 1000);
  const seconds = String(reset.getTime() / 1000);
  return {
    reset,
    reply: () => usageReply(429, { '5h-status': 'rejected', '5h-utilization': '1', '5h-reset': seconds }),
  };
}

const withRoom = () =>
  usageReply(200, {
    '5h-status': 'allowed',
    '5h-utilization': '0.2',
    '5h-reset': String(Math.floor((Date.now() + 3 * HOUR) / 1000)),
  });

/** Hold the token the way a probe at its limit does. */
async function holdTheToken(): Promise<Date> {
  const limit = atLimit();
  probeReply = limit.reply;
  await usage.checkClaudeUsage(TOKEN);
  assert.equal((await usage.readClaudeUsage()).holdUntil, limit.reset.toISOString());
  return limit.reset;
}

async function queueArticle(platformId: string, stage: Stage, waitingSince = '2000-01-01T00:00:00Z'): Promise<string> {
  const [row] = await q<{ id: string }>(
    `INSERT INTO articles (title, category, post_type, stage, status, platform_id, edition_id, updated_at)
     VALUES ('Usage hold card', 'Tech', 'guide', $1, 'queued', $2, 'au', $3)
     RETURNING id`,
    [stage, platformId, waitingSince],
  );
  return row.id;
}

const row = async (id: string): Promise<ArticleRow & Record<string, unknown>> =>
  (await q<ArticleRow & Record<string, unknown>>('SELECT * FROM articles WHERE id = $1', [id]))[0];

test('while the token is held, the claim passes over Claude stages and still takes the rest', { skip }, async () => {
  await holdTheToken();
  const onClaude = await queueArticle('sleekdrops', 'research');
  const choosingPhoto = await queueArticle('sleekdrops', 'image');
  const publishStage = await queueArticle('sleekdrops', 'publish');
  const onGemini = await queueArticle('peakodds', 'research');
  const before = await row(onClaude);

  const held = await stagesOnClaudeHold(PLATFORMS);
  assert.deepEqual(
    held.map((h) => `${h.platformId}:${h.stage}`).sort(),
    ['angle', 'approve', 'assemble', 'edit', 'image', 'keyword', 'outline', 'research', 'seo_review', 'write'].map((s) => `sleekdrops:${s}`).sort(),
    "SleekDrops' prompt stages on Claude - assemble's compliance repair runs on the editor's - and none of PeakOdds' Gemini ones",
  );

  const claimed: string[] = [];
  for (let n = 0; n < 5; n++) {
    const next = await claimNext(PLATFORMS, held);
    if (!next) break;
    claimed.push(next.id);
  }
  assert.deepEqual(claimed.sort(), [publishStage, onGemini].sort());
  assert.equal((await row(choosingPhoto)).status, 'queued', 'the photo is chosen on Claude too, so it waits as well');
  assert.deepEqual(await row(onClaude), before, 'the Claude stage waits in the queue exactly as it was');
  assert.equal(probesSent(), 1, 'the hold came from one probe and the claim read it, not another');
});

test("PunterGang's art is drawn on Claude's word, so its image stage waits out the hold too", { skip }, async () => {
  await holdTheToken();
  await saveLlmSettings('peakodds', { prose_engine: 'claude' });
  clearSettingsCaches();
  const writing = await queueArticle('peakodds', 'write');
  const atImage = await queueArticle('peakodds', 'image');

  const held = await stagesOnClaudeHold(PLATFORMS);

  assert.ok(held.some((h) => h.platformId === 'peakodds' && h.stage === 'image'));
  assert.equal(await claimNext(PLATFORMS, held), null);
  assert.deepEqual([(await row(writing)).status, (await row(atImage)).status], ['queued', 'queued']);
});

test('when the hold ends the next poll claims the Claude stage', { skip }, async () => {
  await holdTheToken();
  const onClaude = await queueArticle('sleekdrops', 'research');
  assert.equal(await claimNext(PLATFORMS, await stagesOnClaudeHold(PLATFORMS)), null);

  probeReply = withRoom;
  await usage.checkClaudeUsage(TOKEN);
  const held = await stagesOnClaudeHold(PLATFORMS);
  assert.deepEqual(held, []);
  assert.equal((await claimNext(PLATFORMS, held))?.id, onClaude);
});

test('a stale reading is checked before a Claude stage is claimed, and not while none is queued', { skip }, async () => {
  probeReply = atLimit().reply;
  await queueArticle('peakodds', 'research');
  assert.deepEqual(await stagesOnClaudeHold(PLATFORMS), []);
  assert.equal(probesSent(), 0, 'only Gemini work is queued, so nothing is checked');

  await queueArticle('sleekdrops', 'write');
  const held = await stagesOnClaudeHold(PLATFORMS);
  assert.equal(probesSent(), 1);
  assert.ok(held.some((h) => h.platformId === 'sleekdrops' && h.stage === 'write'));

  await stagesOnClaudeHold(PLATFORMS);
  assert.equal(probesSent(), 1, 'held: nothing is checked again until the hold ends');
});

test('a platform that signs Claude in with an API key is never held or probed', { skip }, async () => {
  await holdTheToken();
  await saveLlmSettings('peakodds', { prose_engine: 'claude', claude_auth: 'api_key', anthropic_api_key: 'sk-ant-api03-test-only' });
  clearSettingsCaches();
  sent.length = 0;
  const onKey = await queueArticle('peakodds', 'research');
  const held = await stagesOnClaudeHold(PLATFORMS);
  assert.ok(held.every((h) => h.platformId === 'sleekdrops'));
  assert.equal((await claimNext(PLATFORMS, held))?.id, onKey);
  assert.equal(probesSent(), 0);
});

async function claimedForResearch(): Promise<ArticleRow> {
  const id = await queueArticle('sleekdrops', 'research');
  const [claimed] = await q<ArticleRow>(
    `UPDATE articles SET status = 'running', claimed_by = $2, claimed_at = now(), heartbeat_at = now(),
            lease_expires_at = now() + interval '10 minutes', attempt = 1, stage_attempts = 1,
            failure_class = 'transient', error = 'an earlier attempt said this'
     WHERE id = $1 RETURNING *`,
    [id, `test-worker/${randomUUID()}`],
  );
  return claimed;
}

test('a stage that meets the usage limit goes back to the queue without an attempt counted', { skip }, async () => {
  const article = await claimedForResearch();
  const until = new Date(Date.now() + 2 * HOUR);
  let runs = 0;

  await runStage(article, async (current) => {
    runs += 1;
    await updateArticle(current, { draft_md: 'what the stage wrote before the limit' });
    throw new usage.ClaudeUsageHoldError(until, 'a run reached the usage limit');
  });

  assert.equal(runs, 1, 'a hold is not retried like a transient fault');
  const after = await row(article.id);
  assert.equal(after.status, 'queued');
  assert.equal(after.stage, 'research');
  assert.equal(after.claimed_by, null);
  assert.equal(after.lease_expires_at, null);
  assert.equal(after.attempt, 1);
  assert.equal(after.stage_attempts, 1, 'no attempt counted');
  assert.equal(after.failure_class, 'transient', 'no failure recorded');
  assert.equal(after.error, 'an earlier attempt said this');
  assert.equal(after.draft_md, 'what the stage wrote before the limit', 'what the stage wrote is kept');

  const sessions = await q<{ status: string; summary: string; error: string }>(
    'SELECT status, summary, error FROM agent_sessions WHERE article_id = $1',
    [article.id],
  );
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].summary, 'research paused for the Claude usage hold');
  assert.match(sessions[0].error, new RegExp(`paused until ${until.toISOString()}`));
});

test('a stage whose engine call meets a hold that started meanwhile goes back to the queue too', { skip }, async () => {
  const article = await claimedForResearch();
  await holdTheToken();
  // The real call path: chat() reads the hold and throws before any engine runs.
  const { chat } = await import('../llm/index.js');
  await runStage(article, async (current, _stage, model) => {
    await chat({ platformId: current.platform_id, model: model!, prompt: 'never sent' });
    throw new Error('unreachable');
  });
  const after = await row(article.id);
  assert.equal(after.status, 'queued');
  assert.equal(after.stage_attempts, 1);
});

test('the scout does not start while held; one that meets the hold mid-run goes back to the queue', { skip }, async () => {
  await holdTheToken();
  const id = await enqueueScoutRun('sleekdrops', 'au');
  assert.equal(await scoutWaitsForClaude('sleekdrops'), true);
  assert.equal(await scoutWaitsForClaude('peakodds'), false, "PeakOdds' scout runs on Gemini");

  // A run claimed before the hold began meets it at its first model call.
  const run = await claimNextScoutRun('sleekdrops');
  assert.equal(run?.id, id);
  await runClaimedScout(run!);
  const [scoutRun] = await q<{ status: string; error: string | null }>(
    'SELECT status, error FROM scout_runs WHERE id = $1',
    [id],
  );
  assert.deepEqual(scoutRun, { status: 'queued', error: null });
  const [session] = await q<{ status: string; summary: string }>(
    'SELECT status, summary FROM agent_sessions WHERE scout_run_id = $1',
    [id],
  );
  assert.equal(session.status, 'failed');
  assert.match(session.summary, /^scout paused for the Claude usage hold; searches: \d+ failed \(web access not set up\)$/);
});

// ── Social copy ─────────────────────────────────────────────────────────────

/** A stub channel provider, recording what it was asked to post. */
function provider(post: (item: DistributionItem) => Promise<PostReceipt>): { name: string; posts: number } {
  const name = `stub-usage-${randomUUID().slice(0, 8)}`;
  const counter = { name, posts: 0 };
  const stub: SocialProvider = {
    name,
    authenticate: async () => {
      throw new Error('not used here');
    },
    refreshToken: async () => {
      throw new Error('not used here');
    },
    post: async ({ item }) => {
      counter.posts += 1;
      return post(item);
    },
    fetchInsights: async () => ({ impressions: 0, clicks: 0, reactions: 0, fetchedAt: new Date().toISOString() }),
  };
  registerProvider(stub);
  providers.push(name);
  return counter;
}

const TITLE = 'The headphones for a quiet commute';
const livePage = async () => ({ status: 200, body: `<meta property="og:title" content="${TITLE} | SleekDrops" />` });

async function queuedPost(providerName: string): Promise<DistributionItem> {
  await q(
    `INSERT INTO channel_connections (platform_id, provider, external_account_id, token_ref)
     VALUES ('sleekdrops', $1, $2, 'channel-stub-usage-token')`,
    [providerName, `page-${randomUUID().slice(0, 8)}`],
  );
  const slug = `quiet-commutes-${randomUUID().slice(0, 8)}`;
  const frontmatter = { title: TITLE, dek: 'Four commutes, ranked.' };
  const [article] = await q<{ id: string }>(
    `INSERT INTO articles (platform_id, edition_id, title, slug, category, post_type, stage, status, frontmatter)
     VALUES ('sleekdrops', 'au', $1, $2, 'Tech', 'guide', 'done', 'done', $3::jsonb) RETURNING id`,
    [TITLE, slug, JSON.stringify(frontmatter)],
  );
  await enqueuePublishedArticle(
    { id: article.id, platform_id: 'sleekdrops', slug, title: TITLE, frontmatter, hero_image_url: null, hero_image_source: null },
    { postStatus: 'published' },
  );
  const item = await claimNextItem([providerName]);
  assert.ok(item);
  return item;
}

const minutesBetween = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) / 60_000;

test('a post whose copy is not written yet waits for the hold, without an attempt spent', { skip }, async () => {
  const until = await holdTheToken();
  const stub = provider(async () => ({ remotePostId: 'never' }));
  const item = await queuedPost(stub.name);

  assert.equal(await processItem(item, { fetchPage: livePage }), 'waiting');
  assert.equal(stub.posts, 0);
  const after = await getItem(item.id);
  assert.equal(after?.status, 'pending');
  assert.equal(after?.attempts, 0);
  assert.ok(minutesBetween(new Date(after!.scheduledAt), until) < 1, 'due again when the hold ends');
  assert.match(after?.lastError ?? '', /waiting for the Claude subscription's usage to reset/);
});

test('a post whose copy is already written goes out during the hold', { skip }, async () => {
  await holdTheToken();
  const stub = provider(async () => ({ remotePostId: 'post-1' }));
  const item = await queuedPost(stub.name);
  const rendered = { ...item.payload, renderedAt: new Date().toISOString() };
  await storeRenderedPayload(item.id, rendered);
  assert.equal(await processItem({ ...item, payload: rendered }, { fetchPage: livePage }), 'posted');
  assert.equal(stub.posts, 1);
});

test('a copy call that meets the hold hands its attempt back and waits for the reset', { skip }, async () => {
  const until = new Date(Date.now() + 2 * HOUR);
  // Not held when the item is claimed; the copy call is what meets the limit.
  probeReply = withRoom;
  await usage.checkClaudeUsage(TOKEN);
  const stub = provider(async () => {
    throw new usage.ClaudeUsageHoldError(until, 'a run reached the usage limit');
  });
  const item = await queuedPost(stub.name);

  assert.equal(await processItem(item, { fetchPage: livePage }), 'waiting');
  assert.equal(stub.posts, 1);
  const after = await getItem(item.id);
  assert.equal(after?.status, 'pending');
  assert.equal(after?.attempts, 0, 'the attempt the copy call spent is handed back');
  assert.ok(minutesBetween(new Date(after!.scheduledAt), until) < 1);
});

test('the copy ladder passes the hold up instead of falling back to the dek', async () => {
  const request = {
    platformId: 'sleekdrops',
    title: TITLE,
    dek: 'Four commutes, ranked.',
    keyword: '',
    channel: channelSpec('facebook'),
    budget: 200,
  };
  const hold = new usage.ClaudeUsageHoldError(new Date(Date.now() + HOUR), null);
  await assert.rejects(
    writeHeadline(request, async () => {
      throw hold;
    }),
    (err: unknown) => err === hold,
  );
  const fallback = await writeHeadline(request, async () => {
    throw new Error('engine not configured');
  });
  assert.equal(fallback.source, 'fallback');
});
