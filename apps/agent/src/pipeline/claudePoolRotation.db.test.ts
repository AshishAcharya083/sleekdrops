// Claude work on the token pool where the work is: the worker's claim, a stage
// whose run meets a pool token's limit, the rotation switch, and that no token
// value leaves the server. Vault and the Claude engine are stand-ins, every
// probe is answered by a stand-in for Anthropic, and every token is made up.
import '../lib/testOffline.js';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { captureConsole } from '../lib/captureConsole.js';
import { recordingLogger } from '../lib/recordingLogger.js';
import { recordSpans } from '../lib/telemetryTesting.js';
import { DAY_MS, HOUR_MS } from '../lib/timeUnits.js';

const scratch = scratchDatabase('agent_claude_pool_rotation');
if (reachable) await scratch.create();

const { pool, q } = await withEnv({ DATABASE_URL: scratch.url }, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { insertArticle } = await import('../db/testFixtures.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const usage = await import('../llm/claudeUsage.js');
const { ClaudeCredentialRejectedError } = await import('../llm/claude.js');
const claudePool = await import('../llm/claudePool.js');
const llm = await import('../llm/index.js');
const { vaultFake } = await import('../llm/vaultFake.js');
const { usageProbeFake, usageReply } = await import('../llm/usageProbeFake.js');
const { claimNext, stagesOnClaudeHold } = await import('./worker.js');
const { runStage } = await import('./runner.js');

import type { ChatDeps, LlmResult } from '../llm/index.js';
import type { AgentEvent } from '../lib/productEvents.js';
import type { ArticleRow } from './types.js';

if (reachable) {
  await migrate();
  await seedPlatforms();
}

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

const SINGLE_TOKEN = 'sk-ant-oat01-single-token-test-only';
const POOL_TOKENS = [1, 2, 3, 4, 5].map((n) => `sk-ant-oat01-pool-0${n}-test-only`);
const vaultName = (n: number) => `sleekdrops_claude_pool_0${n}`;

beforeEach(async () => {
  if (!reachable) return;
  await q("DELETE FROM shared_settings WHERE key IN ('claude_token_pool', 'claude_pool_usage', 'claude_usage', 'llm_credentials')");
  await q("DELETE FROM settings WHERE key = 'llm'");
  await q('DELETE FROM agent_sessions');
  await q('DELETE FROM articles');
  // Both sites sign Claude in with the single subscription token, as they did before the pool.
  await llm.saveLlmSettings('sleekdrops', { claude_token: SINGLE_TOKEN });
  clearSettingsCaches();
});

const inHours = (hours: number) => new Date(Date.now() + hours * HOUR_MS);

/** The five staged pool tokens, as the first deployment finds them, each read as `used` of both windows. */
async function stagedPool(tokens: string[] = POOL_TOKENS, used: (token: string) => number = () => 0.2) {
  await q('INSERT INTO shared_settings (key, value) VALUES ($1, $2::jsonb)', [
    claudePool.CLAUDE_TOKEN_POOL_SETTING,
    JSON.stringify({
      version: 1,
      tokens: tokens.map((_, i) => ({ id: `claude-0${i + 1}`, name: `Claude 0${i + 1}`, enabled: true, vault_name: vaultName(i + 1) })),
    }),
  ]);
  const vault = vaultFake(Object.fromEntries(tokens.map((token, i) => [vaultName(i + 1), token])));
  const probes = usageProbeFake();
  for (const token of tokens) {
    probes.answer(token, () =>
      usageReply({ used: used(token), resetsAt: inHours(3) }, { used: used(token), resetsAt: inHours(3 * 24) }),
    );
  }
  const { log, lines } = recordingLogger();
  return { probes, lines, deps: { vault: vault.vault, fetch: probes.fetch, log } };
}

/** A Claude engine stand-in: answers, or fails as `fail` says, and keeps the token each run signed in with. */
function claudeEngine(fail: (token: string) => Error | null = () => null) {
  const signedInWith: string[] = [];
  const claude: NonNullable<ChatDeps['claude']> = async (opts, _settings, _hooks, credential) => {
    const token = credential?.value ?? '';
    signedInWith.push(token);
    const err = fail(token);
    if (err) throw err;
    return { text: 'researched', model: opts.model, usage: { tokensInput: 1, tokensOutput: 1, costUsd: 0 } } satisfies LlmResult;
  };
  return { claude, signedInWith };
}

/** One research stage whose body makes one Claude call, as every prompt stage does. */
function researchCalling(deps: ChatDeps, completed: string[]) {
  return async (current: ArticleRow, _stage: string, model: string | null) => {
    await llm.chat({ platformId: current.platform_id, model: model ?? '', prompt: 'research this' }, deps);
    completed.push(current.id);
    return { next: { stage: 'done' as const, status: 'done' }, summary: 'researched' };
  };
}

const articleRow = async (id: string) =>
  (await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]))[0];

const usageRow = async (key: string) =>
  (await q<{ value: unknown }>('SELECT value FROM shared_settings WHERE key = $1', [key]))[0]?.value;

test('on first deployment the next Claude job runs on a pool token while the single token is held, and its hold is left alone', { skip }, async () => {
  const singleProbe = usageProbeFake();
  singleProbe.answer(SINGLE_TOKEN, () => usageReply({ used: 0.3, resetsAt: inHours(2) }, { used: 1, resetsAt: inHours(30) }));
  await usage.checkClaudeUsage(SINGLE_TOKEN, { fetch: singleProbe.fetch });
  const singleHold = await usageRow('claude_usage');
  assert.ok((singleHold as { holdUntil?: string }).holdUntil, 'the single token starts out held');

  const { deps } = await stagedPool();
  const queued = await insertArticle({ stage: 'research', status: 'queued' });
  const held = await stagesOnClaudeHold(['sleekdrops'], { pool: deps });
  assert.deepEqual(held, [], 'the worker goes by the pool, not the single token');
  const claimed = await claimNext(['sleekdrops'], held);
  assert.equal(claimed?.id, queued.id);

  const engine = claudeEngine();
  const completed: string[] = [];
  await runStage(claimed!, researchCalling({ claude: engine.claude, pool: deps }, completed));

  assert.equal(engine.signedInWith.length, 1);
  assert.ok(POOL_TOKENS.includes(engine.signedInWith[0]), 'the run signed in with a pool token');
  assert.equal((await articleRow(queued.id)).status, 'done');
  assert.deepEqual(await usageRow('claude_usage'), singleHold, "the single token's record is untouched");
  const poolUsage = (await usageRow(claudePool.CLAUDE_POOL_USAGE_SETTING)) as {
    tokens: Record<string, { holdUntil?: string | null }>;
  };
  assert.deepEqual(Object.keys(poolUsage.tokens).sort(), ['claude-01', 'claude-02', 'claude-03', 'claude-04', 'claude-05']);
  assert.ok(Object.values(poolUsage.tokens).every((state) => !state.holdUntil), 'the single hold is not copied into the pool');
});

test('each site is gated on its own: one rotating across a free pool is claimed while one on the held single token waits', { skip }, async () => {
  const singleProbe = usageProbeFake();
  singleProbe.answer(SINGLE_TOKEN, () => usageReply({ used: 1, resetsAt: inHours(2) }, { used: 0.5, resetsAt: inHours(30) }));
  await usage.checkClaudeUsage(SINGLE_TOKEN, { fetch: singleProbe.fetch });
  await llm.saveLlmSettings('peakodds', { prose_engine: 'claude' });
  await claudePool.setRotation('peakodds', false);
  const { deps } = await stagedPool();
  const rotating = await insertArticle({ platform_id: 'sleekdrops', stage: 'research', status: 'queued' });
  const onSingle = await insertArticle({ platform_id: 'peakodds', stage: 'research', status: 'queued' });

  const held = await stagesOnClaudeHold(['sleekdrops', 'peakodds'], { pool: deps });

  assert.ok(held.length > 0 && held.every((stage) => stage.platformId === 'peakodds'));
  assert.equal((await claimNext(['sleekdrops', 'peakodds'], held))?.id, rotating.id);
  assert.equal(await claimNext(['sleekdrops', 'peakodds'], held), null);
  assert.equal((await articleRow(onSingle.id)).status, 'queued');
});

test('a job that meets a pool token limit mid-run is handed back once with no attempt counted, and the next token takes it', { skip }, async () => {
  const [first, second] = POOL_TOKENS;
  const { deps } = await stagedPool(POOL_TOKENS.slice(0, 2), (token) => (token === first ? 0.1 : 0.4));
  const engine = claudeEngine((token) => (token === first ? new usage.ClaudeUsageLimitError(inHours(2)) : null));
  const completed: string[] = [];
  const events: AgentEvent[] = [];
  const article = await insertArticle({ stage: 'research', status: 'queued' });

  const console = captureConsole(['warn']);
  try {
    await runStage((await claimNext(['sleekdrops']))!, researchCalling({ claude: engine.claude, pool: deps }, completed), {
      trackEvent: (event) => events.push(event),
    });
  } finally {
    console.restore();
  }
  assert.equal(console.lines.filter((line) => line.includes('stage re-queued: claude usage hold')).length, 1);
  const handedBack = await articleRow(article.id);
  assert.equal(handedBack.status, 'queued');
  assert.equal(handedBack.stage, 'research');
  assert.equal(handedBack.stage_attempts, article.stage_attempts, 'no attempt counted');
  assert.deepEqual(completed, [], 'nothing after the limit ran');

  const held = await stagesOnClaudeHold(['sleekdrops'], { pool: deps });
  assert.deepEqual(held, [], 'the second token is free, so the work is claimed again at once');
  await runStage((await claimNext(['sleekdrops'], held))!, researchCalling({ claude: engine.claude, pool: deps }, completed), {
    trackEvent: (event) => events.push(event),
  });

  assert.deepEqual(engine.signedInWith, [first, second]);
  assert.deepEqual(completed, [article.id], 'the stage finished once');
  assert.equal((await articleRow(article.id)).status, 'done');
});

test('a job whose pool token Anthropic refuses mid-run is handed back once, and that token is skipped until replaced', { skip }, async () => {
  const [first, second] = POOL_TOKENS;
  const { deps, probes } = await stagedPool(POOL_TOKENS.slice(0, 2), (token) => (token === first ? 0.1 : 0.4));
  const refusal = () => new ClaudeCredentialRejectedError(401, 'Claude engine returned an error (HTTP 401): Invalid bearer token');
  const engine = claudeEngine((token) => (token === first ? refusal() : null));
  const completed: string[] = [];
  const article = await insertArticle({ stage: 'research', status: 'queued' });

  const console = captureConsole(['warn']);
  try {
    await runStage((await claimNext(['sleekdrops']))!, researchCalling({ claude: engine.claude, pool: deps }, completed));
  } finally {
    console.restore();
  }
  assert.deepEqual(engine.signedInWith, [first], 'the refused token is not tried again');
  assert.equal(console.lines.filter((line) => line.includes('stage re-queued: claude usage hold')).length, 1);
  const handedBack = await articleRow(article.id);
  assert.equal(handedBack.status, 'queued');
  assert.equal(handedBack.stage_attempts, article.stage_attempts, 'no attempt counted');
  const poolUsage = (await usageRow(claudePool.CLAUDE_POOL_USAGE_SETTING)) as {
    tokens: Record<string, { credentialRejected?: boolean }>;
  };
  assert.equal(poolUsage.tokens['claude-01'].credentialRejected, true);
  assert.notEqual(poolUsage.tokens['claude-02'].credentialRejected, true);

  const held = await stagesOnClaudeHold(['sleekdrops'], { pool: deps });
  assert.deepEqual(held, [], 'the other token is free, so the work is claimed again at once');
  await runStage((await claimNext(['sleekdrops'], held))!, researchCalling({ claude: engine.claude, pool: deps }, completed));
  await llm.chat({ platformId: 'sleekdrops', model: 'claude-opus-5', prompt: 'p' }, { claude: engine.claude, pool: deps });
  assert.deepEqual(engine.signedInWith, [first, second, second]);
  assert.deepEqual(completed, [article.id]);
  assert.equal((await articleRow(article.id)).status, 'done');

  const replacement = 'sk-ant-oat01-pool-01-replaced-test-only';
  probes.answer(replacement, () => usageReply({ used: 0.05, resetsAt: inHours(3) }, { used: 0.05, resetsAt: inHours(72) }));
  await claudePool.replacePoolToken({ id: 'claude-01', token: replacement }, deps);
  await llm.chat({ platformId: 'sleekdrops', model: 'claude-opus-5', prompt: 'p' }, { claude: engine.claude, pool: deps });
  assert.equal(engine.signedInWith.at(-1), replacement, 'the replaced token is taken again');
});

test('a refusal on the single token is retried as it always was, and holds nothing', { skip }, async () => {
  await claudePool.setRotation('sleekdrops', false);
  let calls = 0;
  const engine = claudeEngine(() => (++calls === 1 ? new ClaudeCredentialRejectedError(401, 'Claude engine returned an error (HTTP 401)') : null));
  const waits: number[] = [];
  const singleRecord = await usageRow('claude_usage');

  const answer = await llm.chat(
    { platformId: 'sleekdrops', model: 'claude-opus-5', prompt: 'p' },
    { claude: engine.claude, sleep: async (ms) => void waits.push(ms) },
  );

  assert.equal(answer.text, 'researched');
  assert.deepEqual(engine.signedInWith, [SINGLE_TOKEN, SINGLE_TOKEN]);
  assert.equal(waits.length, 1);
  assert.deepEqual(await usageRow('claude_usage'), singleRecord, "the single token's record is untouched");
});

test('a site with a pool and no single token runs its Claude stages on the pool, and reports Claude ready from it', { skip }, async (t) => {
  await llm.saveLlmSettings('sleekdrops', { claude_token: '' });
  clearSettingsCaches();
  if (await llm.engineConfigured('claude', 'sleekdrops')) {
    t.skip('a Claude credential is set in the environment, so this site is not without one');
    return;
  }
  const { deps } = await stagedPool();
  assert.deepEqual((await llm.engineStatus('sleekdrops', deps)).claude, {
    configured: true,
    source: 'token-pool',
    auth: 'subscription',
  });

  const engine = claudeEngine();
  const completed: string[] = [];
  const article = await insertArticle({ stage: 'research', status: 'queued' });
  await runStage((await claimNext(['sleekdrops']))!, researchCalling({ claude: engine.claude, pool: deps }, completed), {
    pool: deps,
  });

  assert.equal((await articleRow(article.id)).status, 'done');
  assert.ok(POOL_TOKENS.includes(engine.signedInWith[0]), 'the run signed in with a pool token');

  await claudePool.setRotation('sleekdrops', false);
  assert.equal(await llm.engineConfigured('claude', 'sleekdrops', deps), false, 'with rotation off the pool does not count');
});

test('with rotation off a site runs on the single token, and turning it on again moves it to the pool', { skip }, async () => {
  const { deps } = await stagedPool();
  await claudePool.setRotation('sleekdrops', false);
  const engine = claudeEngine();

  await llm.chat({ platformId: 'sleekdrops', model: 'claude-opus-5', prompt: 'p' }, { claude: engine.claude, pool: deps });
  await claudePool.setRotation('sleekdrops', true);
  await llm.chat({ platformId: 'sleekdrops', model: 'claude-opus-5', prompt: 'p' }, { claude: engine.claude, pool: deps });

  assert.equal(engine.signedInWith[0], SINGLE_TOKEN);
  assert.ok(POOL_TOKENS.includes(engine.signedInWith[1]));
});

test('no pool token value reaches a log line, a span, an event, an error, a stored row or a view', { skip }, async () => {
  const marker = 'SENTINEL7f3a9c';
  const sentinel = `sk-ant-oat01-${marker}-pool-token-test-only`;
  const other = 'sk-ant-oat01-other-pool-token-test-only';
  const { deps, probes, lines } = await stagedPool([sentinel, other], (token) => (token === sentinel ? 0.1 : 0.3));
  const spans = recordSpans();
  const console = captureConsole(['log', 'warn', 'error']);
  const events: AgentEvent[] = [];
  const errors: string[] = [];
  try {
    // A run that meets the sentinel's limit, then one Anthropic refuses it for.
    const limited = claudeEngine((token) => (token === sentinel ? new usage.ClaudeUsageLimitError(null) : null));
    await insertArticle({ stage: 'research', status: 'queued' });
    await runStage((await claimNext(['sleekdrops']))!, researchCalling({ claude: limited.claude, pool: deps }, []), {
      trackEvent: (event) => events.push(event),
    });
    await q("DELETE FROM shared_settings WHERE key = 'claude_pool_usage'");
    const refused = claudeEngine((token) =>
      token === sentinel
        ? new ClaudeCredentialRejectedError(401, 'Claude engine returned an error (HTTP 401): Invalid bearer token')
        : null,
    );
    await llm
      .chat({ platformId: 'sleekdrops', model: 'claude-opus-5', prompt: 'p' }, { claude: refused.claude, pool: deps })
      .catch((err: unknown) => errors.push(String(err), JSON.stringify(err)));
    probes.answer(sentinel, () => new Response('{}', { status: 403 }));
    await claudePool.checkPoolToken('claude-01', deps);
    await claudePool.replacePoolToken({ id: 'claude-02', token: `${sentinel}-x` }, deps).catch(() => {});
    await claudePool
      .addPoolToken({ name: 'Bad', token: `${sentinel} with a space` }, deps)
      .catch((err: unknown) => errors.push(String(err), JSON.stringify(err)));
  } finally {
    console.restore();
    await spans.stop();
  }

  const said = [
    ...console.lines,
    ...lines.map((line) => JSON.stringify(line)),
    JSON.stringify(spans.spans()),
    JSON.stringify(events),
    ...errors,
    JSON.stringify(await q('SELECT * FROM agent_sessions')),
    JSON.stringify(await q("SELECT value FROM shared_settings WHERE key LIKE 'claude%'")),
    JSON.stringify(await claudePool.poolUsageView(deps)),
    JSON.stringify(await claudePool.listPoolTokens()),
    JSON.stringify(await claudePool.choosePoolToken('sleekdrops', deps)),
  ];
  assert.ok(said.length > 10 && errors.length > 0 && console.lines.length > 0);
  for (const text of said) assert.ok(!text.includes(marker), `a pool token value leaked: ${text.slice(0, 300)}`);
});
