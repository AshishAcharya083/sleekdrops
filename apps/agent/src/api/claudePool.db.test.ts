// The Claude token pool through the admin API as the Settings panel calls it,
// and the epic's acceptance through the app: on first deployment with default
// settings Claude work runs on the pool while the single token is held, and a
// site turned off in Settings stays on the single token across a redeploy.
// Vault is Supabase's SQL surface installed in a scratch database, so the
// agent's own Vault queries run; Anthropic and the Claude engine are
// stand-ins, and every token here is made up.
import '../lib/testOffline.js';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { captureConsole } from '../lib/captureConsole.js';
import { recordingLogger } from '../lib/recordingLogger.js';
import { DAY_MS, HOUR_MS } from '../lib/timeUnits.js';
import { call, TEST_OPERATOR_AUTH } from './testClient.js';

const scratch = scratchDatabase('agent_claude_pool_api');
if (reachable) await scratch.create();

const { pool, q } = await withEnv({ DATABASE_URL: scratch.url, CLAUDE_CODE_OAUTH_TOKEN: undefined }, () =>
  import('../db/pool.js'),
);
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertArticle } = await import('../db/testFixtures.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const usage = await import('../llm/claudeUsage.js');
const llm = await import('../llm/index.js');
const { usageProbeFake, usageReply } = await import('../llm/usageProbeFake.js');
const { claimNext, stagesOnClaudeHold } = await import('../pipeline/worker.js');
const { runStage } = await import('../pipeline/runner.js');
const { createApp } = await import('./server.js');

import type { PoolPanelView, PoolTokenEntry } from '../llm/claudePool.js';
import type { ChatDeps, LlmResult } from '../llm/index.js';
import type { ArticleRow } from '../pipeline/types.js';

if (reachable) {
  await migrate();
  await seedPlatforms();
}

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/**
 * Supabase Vault's SQL surface in a scratch database, kept in plain text: the
 * vault.secrets table, the vault.decrypted_secrets view and the create_secret
 * and update_secret functions with Supabase's signatures, so a test runs the
 * agent's own Vault queries rather than a stand-in for them.
 */
async function installVaultStandIn(q: (sql: string) => Promise<unknown>): Promise<void> {
  await q('DROP SCHEMA IF EXISTS vault CASCADE');
  await q('CREATE SCHEMA vault');
  await q(`CREATE TABLE vault.secrets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text UNIQUE,
    description text NOT NULL DEFAULT '',
    secret text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await q(`CREATE VIEW vault.decrypted_secrets AS
    SELECT id, name, description, secret, secret AS decrypted_secret, created_at, updated_at FROM vault.secrets`);
  await q(`CREATE FUNCTION vault.create_secret(
    new_secret text, new_name text DEFAULT NULL, new_description text DEFAULT '', new_key_id uuid DEFAULT NULL
  ) RETURNS uuid LANGUAGE sql AS $$
    INSERT INTO vault.secrets (secret, name, description) VALUES (new_secret, new_name, new_description) RETURNING id
  $$`);
  await q(`CREATE FUNCTION vault.update_secret(
    secret_id uuid, new_secret text DEFAULT NULL, new_name text DEFAULT NULL,
    new_description text DEFAULT NULL, new_key_id uuid DEFAULT NULL
  ) RETURNS void LANGUAGE sql AS $$
    UPDATE vault.secrets
    SET secret = coalesce(new_secret, secret), name = coalesce(new_name, name),
        description = coalesce(new_description, description), updated_at = now()
    WHERE id = secret_id
  $$`);
}

const SINGLE_TOKEN = 'sk-ant-oat01-single-token-test-only';
const POOL_TOKENS = [1, 2, 3, 4, 5].map((n) => `sk-ant-oat01-pool-0${n}-test-only`);
const vaultName = (n: number) => `sleekdrops_claude_pool_0${n}`;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR_MS);

const POOL_PATH = '/api/settings/claude-pool';
const TOKENS_PATH = `${POOL_PATH}/tokens`;

type PoolReply = { claude_pool: PoolPanelView };
type Refusal = { error: string };

beforeEach(async () => {
  if (!reachable) return;
  await installVaultStandIn(q);
  await q("DELETE FROM shared_settings WHERE key IN ('claude_token_pool', 'claude_pool_usage', 'claude_usage', 'llm_credentials')");
  await q("DELETE FROM settings WHERE key = 'llm'");
  await q('DELETE FROM agent_sessions');
  await q('DELETE FROM articles');
  // Both sites sign Claude in with the single subscription token, as they did before the pool.
  await llm.saveLlmSettings('sleekdrops', { claude_token: SINGLE_TOKEN });
  await llm.saveLlmSettings('peakodds', { prose_engine: 'claude' });
  clearSettingsCaches();
});

/** Anthropic answering every probe a token is sent with: `used` of both windows, or 401 for a refused one. */
function anthropic(tokens: readonly string[], used = 0.2) {
  const probes = usageProbeFake();
  for (const token of tokens) {
    probes.answer(token, () => usageReply({ used, resetsAt: inHours(3) }, { used, resetsAt: inHours(72) }));
  }
  return probes;
}

/**
 * The staged pool as the first deployment finds it: Claude 0N in
 * `claude_token_pool` for each slot N, its value POOL_TOKENS[N - 1] in Vault.
 */
async function stagedPool(slots: readonly number[] = [1, 2, 3, 4, 5]): Promise<void> {
  await q('INSERT INTO shared_settings (key, value) VALUES ($1, $2::jsonb)', [
    'claude_token_pool',
    JSON.stringify({
      version: 1,
      tokens: slots.map((n) => ({ id: `claude-0${n}`, name: `Claude 0${n}`, enabled: true, vault_name: vaultName(n) })),
    }),
  ]);
  for (const n of slots) await q('SELECT vault.create_secret($1, $2)', [POOL_TOKENS[n - 1], vaultName(n)]);
}

/** The app as deployed, with Anthropic answered by `probes` and the pool's own lines kept. */
function deployedApp(probes = anthropic(POOL_TOKENS)) {
  const { log, lines } = recordingLogger();
  const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH, claudePool: { fetch: probes.fetch, log } });
  return { app, lines, probes };
}

const vaultSecret = async (name: string) =>
  (await q<{ decrypted_secret: string }>('SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = $1', [name]))[0]
    ?.decrypted_secret;

const sharedRow = async (key: string) =>
  (await q<{ value: unknown }>('SELECT value FROM shared_settings WHERE key = $1', [key]))[0]?.value;

const poolEntries = async () => ((await sharedRow('claude_token_pool')) as { tokens: PoolTokenEntry[] }).tokens;

test('the pool is listed for a site with each token\'s usage, the one in use and rotation on by default, and no value', { skip }, async () => {
  await stagedPool();
  const { app } = deployedApp();

  const reply = await call<PoolReply>(app, 'sleekdrops', POOL_PATH);

  assert.equal(reply.status, 200);
  const view = reply.body.claude_pool;
  assert.equal(view.rotation, true, 'nothing saved reads on');
  assert.equal(view.runs_on, 'pool');
  assert.equal(view.readable, true);
  assert.equal(view.limit, 5);
  assert.deepEqual(view.tokens.map((token) => token.name), ['Claude 01', 'Claude 02', 'Claude 03', 'Claude 04', 'Claude 05']);
  const [first] = view.tokens;
  assert.deepEqual(Object.keys(first).sort(), [
    'enabled',
    'id',
    'last_used',
    'name',
    'refusal',
    'retry_at',
    'unavailable',
    'usage',
    'vault_name',
  ]);
  assert.equal(first.unavailable, false);
  assert.equal(first.usage.hold_until, null);
  for (const token of POOL_TOKENS) assert.ok(!JSON.stringify(reply.body).includes(token.slice(12)));
});

test('Add probes the token, keeps it in the next free pool secret and its usage from the probe; refused, duplicate and malformed tokens save nothing', { skip }, async () => {
  await stagedPool([2, 3]);
  const added = 'sk-ant-oat01-added-test-only';
  const refused = 'sk-ant-oat01-refused-test-only';
  const probes = anthropic([...POOL_TOKENS, added]);
  probes.answer(refused, () => new Response('{}', { status: 401 }));
  const { app, lines } = deployedApp(probes);

  const reply = await call<PoolReply>(app, 'sleekdrops', TOKENS_PATH, {
    method: 'POST',
    body: { name: 'Team account', token: `  ${added}\n` },
  });

  assert.equal(reply.status, 201);
  const entry = (await poolEntries()).find((candidate) => candidate.name === 'Team account');
  assert.equal(entry?.vault_name, 'sleekdrops_claude_pool_01', 'the first free pool secret');
  assert.equal(await vaultSecret('sleekdrops_claude_pool_01'), added, 'the value is in Vault, trimmed');
  assert.ok(!JSON.stringify(await sharedRow('claude_token_pool')).includes(added), 'the pool row keeps only the reference');
  const shown = reply.body.claude_pool.tokens.find((token) => token.id === entry?.id);
  assert.equal(shown?.usage.five_hour?.utilization, 0.2, 'the probe is its first reading');
  assert.equal(shown?.usage.read_from, 'probe');
  assert.deepEqual(
    lines.filter((line) => line.level === 'info').map((line) => [line.message, line.fields.pool_token_id]),
    [['claude pool token added', entry?.id]],
  );

  const duplicate = await call<Refusal>(app, 'sleekdrops', TOKENS_PATH, {
    method: 'POST',
    body: { name: 'Again', token: POOL_TOKENS[1] },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error, 'this token is already saved as Claude 02');

  const notAccepted = await call<Refusal>(app, 'sleekdrops', TOKENS_PATH, {
    method: 'POST',
    body: { name: 'Refused', token: refused },
  });
  assert.equal(notAccepted.status, 400);
  assert.equal(notAccepted.body.error, 'Anthropic did not accept this token, so nothing was saved');

  const apiKey = await call<Refusal>(app, 'sleekdrops', TOKENS_PATH, {
    method: 'POST',
    body: { name: 'Billed', token: 'sk-ant-api03-billed-key-test-only' },
  });
  assert.equal(apiKey.status, 400);
  assert.equal(probes.probesWith('sk-ant-api03-billed-key-test-only'), 0, 'a malformed token is never sent to Anthropic');

  const noBody = await call<Refusal>(app, 'sleekdrops', TOKENS_PATH, { method: 'POST', body: { name: 'No token' } });
  assert.equal(noBody.status, 400);

  assert.equal((await poolEntries()).length, 3, 'no refusal added an entry');
  assert.equal((await q('SELECT name FROM vault.secrets')).length, 3, 'no refusal wrote a Vault secret');
});

test('Add stops at five tokens', { skip }, async () => {
  await stagedPool();
  const extra = 'sk-ant-oat01-sixth-test-only';
  const { app } = deployedApp(anthropic([...POOL_TOKENS, extra]));

  const reply = await call<Refusal>(app, 'sleekdrops', TOKENS_PATH, { method: 'POST', body: { name: 'Six', token: extra } });

  assert.equal(reply.status, 409);
  assert.equal(reply.body.error, 'the pool already holds 5 tokens');
  assert.equal(await vaultSecret('sleekdrops_claude_pool_06'), undefined);
});

test('Replace puts the new value in the entry\'s own secret and starts its usage over; a refused token leaves it as it was', { skip }, async () => {
  await stagedPool([1, 2]);
  const replacement = 'sk-ant-oat01-replacement-test-only';
  const refused = 'sk-ant-oat01-refused-test-only';
  const probes = anthropic([...POOL_TOKENS, replacement], 0.05);
  probes.answer(refused, () => new Response('{}', { status: 403 }));
  const { app, lines } = deployedApp(probes);
  await q("INSERT INTO shared_settings (key, value) VALUES ('claude_pool_usage', $1::jsonb)", [
    JSON.stringify({ tokens: { 'claude-01': { credentialRejected: true, checkError: 'Anthropic refused the subscription token (401)' } } }),
  ]);
  assert.equal((await call<PoolReply>(app, 'sleekdrops', POOL_PATH)).body.claude_pool.tokens[0].unavailable, true);

  const notAccepted = await call<Refusal>(app, 'sleekdrops', `${TOKENS_PATH}/claude-01`, {
    method: 'PUT',
    body: { token: refused },
  });
  assert.equal(notAccepted.status, 400);
  assert.equal(await vaultSecret(vaultName(1)), POOL_TOKENS[0], 'the old value stays');

  const taken = await call<Refusal>(app, 'sleekdrops', `${TOKENS_PATH}/claude-01`, {
    method: 'PUT',
    body: { token: POOL_TOKENS[1] },
  });
  assert.equal(taken.status, 409);
  assert.equal(taken.body.error, 'this token is already saved as Claude 02');

  const reply = await call<PoolReply>(app, 'sleekdrops', `${TOKENS_PATH}/claude-01`, {
    method: 'PUT',
    body: { token: replacement },
  });
  assert.equal(reply.status, 200);
  assert.equal(await vaultSecret(vaultName(1)), replacement);
  const [replaced] = reply.body.claude_pool.tokens;
  assert.equal(replaced.unavailable, false, 'a new value lifts the refusal');
  assert.equal(replaced.usage.five_hour?.utilization, 0.05);
  assert.deepEqual(
    lines.filter((line) => line.level === 'info').map((line) => [line.message, line.fields.pool_token_id]),
    [['claude pool token replaced', 'claude-01']],
  );

  const missing = await call<Refusal>(app, 'sleekdrops', `${TOKENS_PATH}/claude-09`, { method: 'PUT', body: { token: replacement } });
  assert.equal(missing.status, 404);
});

test('Remove deletes the entry with its Vault secret; switching a token and checking its usage run at once', { skip }, async () => {
  await stagedPool([1, 2, 3]);
  const probes = anthropic(POOL_TOKENS);
  const { app, lines } = deployedApp(probes);

  const off = await call<PoolReply>(app, 'sleekdrops', `${TOKENS_PATH}/claude-02/enabled`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(off.status, 200);
  assert.equal(off.body.claude_pool.tokens[1].enabled, false);

  const checked = await call<PoolReply>(app, 'sleekdrops', `${TOKENS_PATH}/claude-03/check`, { method: 'POST' });
  assert.equal(checked.status, 200);
  assert.equal(checked.body.claude_pool.tokens[2].usage.read_from, 'probe');
  assert.equal(probes.probesWith(POOL_TOKENS[2]), 1);

  const removed = await call<PoolReply>(app, 'sleekdrops', `${TOKENS_PATH}/claude-01`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.claude_pool.tokens.map((token) => token.id), ['claude-02', 'claude-03']);
  assert.equal(await vaultSecret(vaultName(1)), undefined, 'its Vault secret is gone');
  assert.equal(await vaultSecret(vaultName(2)), POOL_TOKENS[1]);

  assert.equal((await call(app, 'sleekdrops', `${TOKENS_PATH}/claude-01`, { method: 'DELETE' })).status, 404);
  assert.equal((await call(app, 'sleekdrops', `${TOKENS_PATH}/claude-02/enabled`, { method: 'PUT', body: { enabled: 'no' } })).status, 400);
  assert.deepEqual(
    lines.filter((line) => line.level === 'info').map((line) => [line.message, line.fields.pool_token_id]),
    [
      ['claude pool token switched', 'claude-02'],
      ['claude pool token checked', 'claude-03'],
      ['claude pool token removed', 'claude-01'],
    ],
  );
});

test('the rotation switch saves an explicit value for the site it is sent for, and only that site', { skip }, async () => {
  await stagedPool();
  const { app, lines } = deployedApp();

  const off = await call<PoolReply>(app, 'peakodds', `${POOL_PATH}/rotation`, { method: 'PUT', body: { rotation: false } });

  assert.equal(off.status, 200);
  assert.equal(off.body.claude_pool.rotation, false);
  assert.equal(off.body.claude_pool.runs_on, 'single_token');
  const sleekdrops = (await call<PoolReply>(app, 'sleekdrops', POOL_PATH)).body.claude_pool;
  assert.equal(sleekdrops.rotation, true);
  assert.equal(sleekdrops.runs_on, 'pool');
  const rows = await q<{ platform_id: string; value: Record<string, unknown> }>(
    "SELECT platform_id, value FROM settings WHERE key = 'llm' ORDER BY platform_id",
  );
  assert.deepEqual(
    rows.map((row) => [row.platform_id, row.value.claude_pool_rotation]),
    [
      ['peakodds', false],
      ['sleekdrops', undefined],
    ],
  );
  assert.deepEqual(
    lines.map((line) => [line.message, line.fields.platform_id]),
    [['claude pool rotation set', 'peakodds']],
  );
  // Saving the Settings form afterwards keeps the opt-out: only the switch writes it.
  const saved = await call(app, 'peakodds', '/api/settings', {
    method: 'PUT',
    body: { llm: { claude_model: 'claude-opus-5', claude_pool_rotation: true } },
  });
  assert.equal(saved.status, 200);
  assert.equal((await call<PoolReply>(app, 'peakodds', POOL_PATH)).body.claude_pool.rotation, false);
  const on = await call<PoolReply>(app, 'peakodds', `${POOL_PATH}/rotation`, { method: 'PUT', body: { rotation: true } });
  assert.equal(on.body.claude_pool.runs_on, 'pool');
  assert.equal((await call(app, 'peakodds', `${POOL_PATH}/rotation`, { method: 'PUT', body: {} })).status, 400);
});

test('with Vault unreadable the pool is reported unavailable, and an empty pool leaves the site on the single token', { skip }, async () => {
  const fresh = 'sk-ant-oat01-fresh-test-only';
  const { app } = deployedApp(anthropic([...POOL_TOKENS, fresh]));
  const empty = (await call<PoolReply>(app, 'sleekdrops', POOL_PATH)).body.claude_pool;
  assert.deepEqual([empty.readable, empty.tokens.length, empty.runs_on], [true, 0, 'single_token']);

  await stagedPool([1, 2]);
  await q('DROP SCHEMA vault CASCADE');
  const reply = await call<PoolReply>(app, 'sleekdrops', POOL_PATH);

  assert.equal(reply.status, 200);
  const view = reply.body.claude_pool;
  assert.equal(view.readable, false);
  assert.match(view.unreadable_reason ?? '', /^Vault could not be read/);
  assert.equal(view.runs_on, 'single_token');
  assert.equal(view.tokens.length, 2, 'the entries are still listed');
  const add = await call<Refusal>(app, 'sleekdrops', TOKENS_PATH, {
    method: 'POST',
    body: { name: 'New', token: fresh },
  });
  assert.equal(add.status, 503);
});

test('no reply, log line or error from the pool routes carries any part of a token', { skip }, async () => {
  const marker = 'SENTINEL41c7e2';
  const sentinel = `sk-ant-oat01-${marker}-test-only`;
  await stagedPool([1, 2]);
  const probes = anthropic([...POOL_TOKENS, sentinel]);
  const { app, lines } = deployedApp(probes);
  const console = captureConsole(['log', 'info', 'warn', 'error']);
  const replies: unknown[] = [];
  try {
    const say = async (method: string, path: string, body?: unknown) =>
      replies.push((await call(app, 'sleekdrops', path, { method, body })).body);
    await say('POST', TOKENS_PATH, { name: 'Sentinel', token: sentinel });
    await say('POST', TOKENS_PATH, { name: 'Twice', token: sentinel });
    await say('POST', TOKENS_PATH, { name: 'Spaced', token: `${sentinel} x` });
    await say('PUT', `${TOKENS_PATH}/claude-02`, { token: sentinel });
    await say('PUT', `${TOKENS_PATH}/claude-02`, { token: `${sentinel}-unchecked` });
    probes.answer(sentinel, () => new Response('{}', { status: 401 }));
    const id = (await poolEntries()).find((entry) => entry.name === 'Sentinel')?.id;
    await say('POST', `${TOKENS_PATH}/${id}/check`);
    await say('PUT', `${TOKENS_PATH}/${id}`, { token: sentinel });
    await say('GET', POOL_PATH);
    await say('DELETE', `${TOKENS_PATH}/${id}`);
  } finally {
    console.restore();
  }

  const said = [...replies.map((reply) => JSON.stringify(reply)), ...console.lines, ...lines.map((line) => JSON.stringify(line))];
  assert.ok(replies.length === 9 && lines.length > 0);
  for (const text of said) assert.ok(!text.includes(marker), `a token value leaked: ${text.slice(0, 300)}`);
});

// ── Acceptance through the app ─────────────────────────────────────────────

/** A Claude engine stand-in that reports a reading on every run, as the SDK does, and keeps the token each run signed in with. */
function claudeEngine() {
  const signedInWith: string[] = [];
  const claude: NonNullable<ChatDeps['claude']> = async (opts, _settings, hooks, credential) => {
    signedInWith.push(credential?.value ?? '');
    hooks?.onRateLimit?.({
      status: 'allowed',
      rateLimitType: 'five_hour',
      utilization: 0.42,
      resetsAt: Math.floor(inHours(2).getTime() / 1000),
    });
    return { text: 'researched', model: opts.model, usage: { tokensInput: 1, tokensOutput: 1, costUsd: 0 } } satisfies LlmResult;
  };
  return { claude, signedInWith };
}

/** One worker tick as the scheduler runs it: the Claude gate per site, one claim, and its stage, whose body makes one Claude call. */
async function workerTick(platformIds: string[], deps: ChatDeps): Promise<ArticleRow | null> {
  const held = await stagesOnClaudeHold(platformIds, { fetch: deps.pool?.fetch });
  const claimed = await claimNext(platformIds, held);
  if (!claimed) return null;
  await runStage(claimed, async (current, _stage, model) => {
    await llm.chat({ platformId: current.platform_id, model: model ?? '', prompt: 'research this' }, deps);
    return { next: { stage: 'done' as const, status: 'done' }, summary: 'researched' };
  });
  return claimed;
}

/** The single token held on its 7-day window, as it was on 27 Dec. */
async function holdSingleToken(): Promise<unknown> {
  const probe = usageProbeFake();
  probe.answer(SINGLE_TOKEN, () => usageReply({ used: 0.3, resetsAt: inHours(2) }, { used: 0.96, resetsAt: inHours(46) }));
  await usage.checkClaudeUsage(SINGLE_TOKEN, { fetch: probe.fetch });
  const held = await sharedRow('claude_usage');
  assert.ok((held as { holdUntil?: string }).holdUntil, 'the single token starts out held');
  return held;
}

async function untilRunReadingLands(id: string): Promise<{ readFrom?: string; fiveHour?: { utilization: number } }> {
  for (let turn = 0; turn < 200; turn++) {
    const row = (await sharedRow('claude_pool_usage')) as { tokens?: Record<string, { readFrom?: string; fiveHour?: { utilization: number } }> };
    const state = row?.tokens?.[id];
    if (state?.readFrom === 'run') return state;
    await nextTurn();
  }
  assert.fail(`no run reading landed in ${id}'s pool record`);
}

test('first deployment with default settings: with the single token held, the next Claude stage runs on a pool token whose record takes its usage', { skip }, async () => {
  const singleHold = await holdSingleToken();
  await stagedPool();
  const probes = anthropic(POOL_TOKENS);
  const engine = claudeEngine();
  const article = await insertArticle({ stage: 'research', status: 'queued' });

  const ran = await workerTick(['sleekdrops', 'peakodds'], { claude: engine.claude, pool: { fetch: probes.fetch } });

  assert.equal(ran?.id, article.id, 'the stage was claimed although the single token is held');
  assert.equal(engine.signedInWith.length, 1);
  const tokenIndex = POOL_TOKENS.indexOf(engine.signedInWith[0]);
  assert.ok(tokenIndex >= 0, 'it signed in with a pool token');
  const record = await untilRunReadingLands(`claude-0${tokenIndex + 1}`);
  assert.equal(record.fiveHour?.utilization, 0.42, "the run's usage is in that token's pool record");
  assert.deepEqual(await sharedRow('claude_usage'), singleHold, 'claude_usage is unchanged');
  const pooled = (await sharedRow('claude_pool_usage')) as { tokens: Record<string, { holdUntil?: string | null }> };
  assert.ok(Object.values(pooled.tokens).every((state) => !state.holdUntil), "the single token's hold is not copied into the pool");
  const { app } = deployedApp(probes);
  const view = (await call<PoolReply>(app, 'sleekdrops', POOL_PATH)).body.claude_pool;
  assert.equal(view.tokens.find((token) => token.last_used)?.id, `claude-0${tokenIndex + 1}`, 'shown In use now');
});

test('a site turned off in Settings stays on the single token across a redeploy, while the other keeps rotating', { skip }, async () => {
  await stagedPool();
  const probes = anthropic([...POOL_TOKENS, SINGLE_TOKEN], 0.1);
  const before = deployedApp(probes);
  const off = await call<PoolReply>(before.app, 'peakodds', `${POOL_PATH}/rotation`, { method: 'PUT', body: { rotation: false } });
  assert.equal(off.status, 200);

  // The redeploy: migrations and the platform seed run again, and a new process starts with empty caches.
  await migrate();
  await seedPlatforms();
  clearSettingsCaches();
  const { app } = deployedApp(probes);

  const engine = claudeEngine();
  const deps: ChatDeps = { claude: engine.claude, pool: { fetch: probes.fetch } };
  await insertArticle({ platform_id: 'peakodds', stage: 'research', status: 'queued' });
  await workerTick(['peakodds'], deps);
  await insertArticle({ platform_id: 'sleekdrops', stage: 'research', status: 'queued' });
  await workerTick(['sleekdrops'], deps);

  assert.equal(engine.signedInWith[0], SINGLE_TOKEN, 'the site turned off runs on the single token');
  assert.ok(POOL_TOKENS.includes(engine.signedInWith[1]), 'the other site still rotates');
  const view = (await call<PoolReply>(app, 'peakodds', POOL_PATH)).body.claude_pool;
  assert.deepEqual([view.rotation, view.runs_on], [false, 'single_token']);
});
