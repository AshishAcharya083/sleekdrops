// The Claude token pool on a real database: which token a run takes, holds,
// resets, refused tokens, the rotation switch and changes to the pool. Vault is
// a stand-in (plain Postgres has none), every probe is answered by a stand-in
// for Anthropic, the clock is injected, and every token here is made up.
import '../lib/testOffline.js';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { recordingLogger } from '../lib/recordingLogger.js';
import { captureConsole } from '../lib/captureConsole.js';
import { HOUR_MS, MINUTE_MS, DAY_MS } from '../lib/timeUnits.js';
import { setImmediate as nextTurn } from 'node:timers/promises';

const scratch = scratchDatabase('agent_claude_pool');
if (reachable) await scratch.create();

const { pool, q } = await withEnv({ DATABASE_URL: scratch.url }, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const usage = await import('./claudeUsage.js');
const poolModule = await import('./claudePool.js');
const { claudeHeldUntil, saveLlmSettings } = await import('./index.js');
const { vaultFake } = await import('./vaultFake.js');
const { usageProbeFake, usageReply } = await import('./usageProbeFake.js');

import type { ClaudePoolDeps, PoolChoice } from './claudePool.js';

const {
  CLAUDE_POOL_USAGE_SETTING,
  CLAUDE_TOKEN_POOL_SETTING,
  addPoolToken,
  choosePoolToken,
  holdPoolTokenForLimit,
  listPoolTokens,
  poolGate,
  poolUsageView,
  removePoolToken,
  replacePoolToken,
  rotationEnabled,
  setRotation,
  PoolTokenError,
} = poolModule;

if (reachable) {
  await migrate();
  await seedPlatforms();
}

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

const T0 = new Date('2026-12-28T10:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

/** Pool token values, by entry id, and the Vault secret each lives in. */
const TOKENS = {
  'claude-01': 'sk-ant-oat01-pool-one-test-only',
  'claude-02': 'sk-ant-oat01-pool-two-test-only',
  'claude-03': 'sk-ant-oat01-pool-three-test-only',
} as const;
type TokenId = keyof typeof TOKENS;
const vaultNameOf = (id: string) => `sleekdrops_claude_pool_${id.slice(-2)}`;

beforeEach(async () => {
  if (!reachable) return;
  await q('DELETE FROM shared_settings WHERE key = ANY($1::text[])', [
    [CLAUDE_TOKEN_POOL_SETTING, CLAUDE_POOL_USAGE_SETTING, 'claude_usage', 'llm_credentials'],
  ]);
  await q("DELETE FROM settings WHERE key = 'llm'");
  clearSettingsCaches();
});

async function savePool(entries: Array<{ id: string; name?: string; enabled?: boolean; vault_name?: string }>): Promise<void> {
  const tokens = entries.map((entry) => ({
    id: entry.id,
    name: entry.name ?? `Claude ${entry.id.slice(-2)}`,
    enabled: entry.enabled ?? true,
    vault_name: entry.vault_name ?? vaultNameOf(entry.id),
  }));
  await q(
    `INSERT INTO shared_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [CLAUDE_TOKEN_POOL_SETTING, JSON.stringify({ version: 1, tokens })],
  );
}

/** A pool of the given tokens, each read as `used` of both windows, at `now`. */
function poolSetUp(used: Partial<Record<TokenId, number>>, now: () => Date = () => T0) {
  const ids = Object.keys(used) as TokenId[];
  const vault = vaultFake(Object.fromEntries(ids.map((id) => [vaultNameOf(id), TOKENS[id]])));
  const probes = usageProbeFake();
  for (const id of ids) {
    const share = used[id] ?? 0;
    probes.answer(TOKENS[id], () =>
      usageReply({ used: share, resetsAt: at(3 * HOUR_MS) }, { used: share / 2, resetsAt: at(3 * DAY_MS) }),
    );
  }
  const { log, lines } = recordingLogger();
  const deps: ClaudePoolDeps = { vault: vault.vault, fetch: probes.fetch, now, log };
  return { ids, vault, probes, deps, lines };
}

async function poolUsageRow(): Promise<{ lastUsedId?: string | null; tokens?: Record<string, { holdUntil?: string | null }> }> {
  const [row] = await q<{ value: { lastUsedId?: string | null } }>('SELECT value FROM shared_settings WHERE key = $1', [
    CLAUDE_POOL_USAGE_SETTING,
  ]);
  return row?.value ?? {};
}

/** Wait until `count` statements on this file's database are waiting for a lock another transaction holds. */
async function untilLockWaiters(count: number): Promise<void> {
  for (let tries = 0; tries < 2000; tries++) {
    const [{ waiting }] = await q<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (waiting >= count) return;
    await nextTurn();
  }
  assert.fail(`${count} statements never waited on the pool usage row`);
}

function tokenOf(choice: PoolChoice): string {
  assert.equal(choice.kind, 'token', `expected a token, got ${JSON.stringify(choice)}`);
  return choice.kind === 'token' ? choice.id : '';
}

test('a run takes the pool token with the most allowance left, by the fuller of its two windows', { skip }, async () => {
  await savePool([{ id: 'claude-01' }, { id: 'claude-02' }, { id: 'claude-03' }]);
  const { deps, probes } = poolSetUp({ 'claude-01': 0.5, 'claude-02': 0.2, 'claude-03': 0.3 });
  // claude-02's seven-day window is the fuller of its two: 0.6 against 0.2.
  probes.answer(TOKENS['claude-02'], () =>
    usageReply({ used: 0.2, resetsAt: at(3 * HOUR_MS) }, { used: 0.6, resetsAt: at(3 * DAY_MS) }),
  );

  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-03');
  assert.equal((await poolUsageRow()).lastUsedId, 'claude-03', 'the choice is remembered for the next tie');
  for (const id of ['claude-01', 'claude-02', 'claude-03'] as const) {
    assert.equal(probes.probesWith(TOKENS[id]), 1, `${id}'s stale reading is probed once before the run`);
  }

  assert.equal(tokenOf(await choosePoolToken('peakodds', deps)), 'claude-03', 'both sites share the pool');
  assert.equal(probes.probesWith(TOKENS['claude-03']), 1, 'a fresh reading is not probed again');
});

test('on a tie the token the last run took is kept', { skip }, async () => {
  await savePool([{ id: 'claude-01' }, { id: 'claude-02' }]);
  const { deps } = poolSetUp({ 'claude-01': 0.4, 'claude-02': 0.4 });
  await q('INSERT INTO shared_settings (key, value) VALUES ($1, $2::jsonb)', [
    CLAUDE_POOL_USAGE_SETTING,
    JSON.stringify({ lastUsedId: 'claude-02' }),
  ]);

  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-02');
  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-02');
});

test('concurrent runs choose under the row lock: a limit two runs meet holds the token once, and the next run moves on', { skip }, async () => {
  await savePool([{ id: 'claude-01' }, { id: 'claude-02' }]);
  const { deps } = poolSetUp({ 'claude-01': 0.1, 'claude-02': 0.3 });
  const choices = await Promise.all(Array.from({ length: 6 }, () => choosePoolToken('sleekdrops', deps)));
  assert.deepEqual(new Set(choices.map(tokenOf)), new Set(['claude-01']));

  const [first] = choices;
  assert.equal(first.kind, 'token');
  if (first.kind !== 'token') return;
  const reset = at(2 * HOUR_MS);
  const console = captureConsole(['warn']);
  let holds;
  try {
    holds = await Promise.all([
      holdPoolTokenForLimit('sleekdrops', first, { resetAt: reset }, deps),
      holdPoolTokenForLimit('sleekdrops', first, { resetAt: reset }, deps),
    ]);
  } finally {
    console.restore();
  }
  assert.equal(console.lines.filter((line) => line.includes('claude usage hold started')).length, 1);
  for (const hold of holds) {
    assert.ok(usage.isClaudeUsageHold(hold));
    assert.equal(hold.until.getTime(), T0.getTime(), 'claude-02 has room, so the work may go again at once');
  }

  const [record] = await q<{ value: { tokens: Record<string, { holdUntil?: string; readAt?: string }> } }>(
    'SELECT value FROM shared_settings WHERE key = $1',
    [CLAUDE_POOL_USAGE_SETTING],
  );
  assert.equal(record.value.tokens['claude-01'].holdUntil, reset.toISOString());
  assert.ok(record.value.tokens['claude-02'].readAt, "claude-02's reading survived every concurrent write");
  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-02');
});

test("a choice made while a limit's hold is being written waits for it, chooses around it and keeps it", { skip }, async () => {
  await savePool([{ id: 'claude-01' }, { id: 'claude-02' }]);
  const { deps } = poolSetUp({ 'claude-01': 0.1, 'claude-02': 0.3 });
  const first = await choosePoolToken('sleekdrops', deps);
  assert.equal(tokenOf(first), 'claude-01');
  if (first.kind !== 'token') return;
  const reset = at(2 * HOUR_MS);

  // Another transaction holds the row, so the hold and then the choice queue on it in that order.
  const locker = await pool.connect();
  let choosing: Promise<PoolChoice> | undefined;
  let holding: Promise<unknown> | undefined;
  try {
    await locker.query('BEGIN');
    await locker.query('SELECT value FROM shared_settings WHERE key = $1 FOR UPDATE', [CLAUDE_POOL_USAGE_SETTING]);
    holding = holdPoolTokenForLimit('sleekdrops', first, { resetAt: reset }, deps);
    await untilLockWaiters(1);
    choosing = choosePoolToken('sleekdrops', deps);
    await untilLockWaiters(2);
  } finally {
    await locker.query('COMMIT');
    locker.release();
  }
  await holding;
  const chosen = await choosing;

  assert.equal(tokenOf(chosen), 'claude-02', 'the choice saw the hold written before it');
  const record = await poolUsageRow();
  assert.equal(record.tokens?.['claude-01'].holdUntil, reset.toISOString(), 'the hold survived the choice');
  assert.equal(record.lastUsedId, 'claude-02');
});

test('a token Anthropic asks to retry later is held until the time it gave, skipped meanwhile and taken again after', { skip }, async () => {
  await savePool([{ id: 'claude-01' }, { id: 'claude-02' }]);
  let now = T0;
  const { deps, probes } = poolSetUp({ 'claude-01': 0.1, 'claude-02': 0.5 }, () => now);
  const busy = (retryAfter: string) => () => new Response('{}', { status: 429, headers: { 'retry-after': retryAfter } });
  const holdOf = async (id: TokenId) => (await poolUsageView(deps)).tokens.find((token) => token.id === id)?.usage.hold_until;
  const retryAt = at(30 * MINUTE_MS);
  probes.answer(TOKENS['claude-01'], busy('1800'));

  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-02');
  assert.equal(await holdOf('claude-01'), retryAt.toISOString());

  now = at(10 * MINUTE_MS);
  probes.answer(TOKENS['claude-01'], busy('60'));
  await poolModule.checkPoolToken('claude-01', deps);
  assert.equal(await holdOf('claude-01'), retryAt.toISOString(), 'a sooner retry time does not shorten the hold');
  probes.answer(TOKENS['claude-02'], busy(at(-MINUTE_MS).toUTCString()));
  await poolModule.checkPoolToken('claude-02', deps);
  assert.equal(await holdOf('claude-02'), null, 'a retry time already past holds nothing');
  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-02');

  now = at(31 * MINUTE_MS);
  probes.answer(TOKENS['claude-01'], () =>
    usageReply({ used: 0.05, resetsAt: at(4 * HOUR_MS) }, { used: 0.05, resetsAt: at(3 * DAY_MS) }),
  );
  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-01');
});

test('a token at the hold share is held until its window resets, then taken again', { skip }, async () => {
  await savePool([{ id: 'claude-01' }, { id: 'claude-02' }]);
  let now = T0;
  const { deps, probes } = poolSetUp({ 'claude-01': 0.96, 'claude-02': 0.5 }, () => now);
  const reset = at(90 * MINUTE_MS);
  probes.answer(TOKENS['claude-01'], () =>
    usageReply({ used: 0.96, resetsAt: reset }, { used: 0.1, resetsAt: at(3 * DAY_MS) }),
  );

  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-02');

  now = new Date(reset.getTime() + MINUTE_MS);
  probes.answer(TOKENS['claude-01'], () =>
    usageReply({ used: 0.01, resetsAt: at(6 * HOUR_MS) }, { used: 0.1, resetsAt: at(3 * DAY_MS) }),
  );
  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-01');
});

test('a token Anthropic refuses is skipped and not probed again until it is replaced', { skip }, async () => {
  await savePool([{ id: 'claude-01' }, { id: 'claude-02' }]);
  let now = T0;
  const { deps, probes, vault } = poolSetUp({ 'claude-01': 0.1, 'claude-02': 0.5 }, () => now);
  probes.answer(TOKENS['claude-01'], () => new Response('{}', { status: 401 }));

  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-02');
  now = at(HOUR_MS);
  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-02');
  assert.equal(probes.probesWith(TOKENS['claude-01']), 1, 'a refused token is left alone');
  const refused = (await poolUsageView(deps)).tokens.find((token) => token.id === 'claude-01');
  assert.equal(refused?.usage.credential_rejected, true);

  const replacement = 'sk-ant-oat01-pool-one-replaced-test-only';
  probes.answer(replacement, () =>
    usageReply({ used: 0.05, resetsAt: at(4 * HOUR_MS) }, { used: 0.05, resetsAt: at(3 * DAY_MS) }),
  );
  await replacePoolToken({ id: 'claude-01', token: replacement }, deps);
  assert.equal(vault.secrets.get('sleekdrops_claude_pool_01'), replacement);
  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-01');
});

test('with every pool token held, work waits for the first reset and never falls back to the single token', { skip }, async () => {
  await saveLlmSettings('sleekdrops', { claude_token: 'sk-ant-oat01-single-test-only' });
  await savePool([{ id: 'claude-01' }, { id: 'claude-02' }, { id: 'claude-03', enabled: false }]);
  const { deps, probes } = poolSetUp({ 'claude-01': 1, 'claude-02': 1 });
  const first = at(40 * MINUTE_MS);
  probes.answer(TOKENS['claude-01'], () => usageReply({ used: 1, resetsAt: at(2 * HOUR_MS) }, { used: 0.2, resetsAt: at(DAY_MS) }));
  probes.answer(TOKENS['claude-02'], () => usageReply({ used: 1, resetsAt: first }, { used: 0.2, resetsAt: at(DAY_MS) }));

  const choice = await choosePoolToken('sleekdrops', deps);
  assert.equal(choice.kind, 'held');
  assert.equal(choice.kind === 'held' && choice.until.toISOString(), first.toISOString());
  assert.deepEqual(await poolGate('sleekdrops', {}, deps), { route: 'pool', heldUntil: first });
  assert.equal(
    (await claudeHeldUntil('sleekdrops', { now: () => T0, pool: deps }))?.toISOString(),
    first.toISOString(),
    'the single token has no hold, and the site still waits for the pool',
  );
});

test('with no pool token left to use, work waits for a recheck rather than the single token', { skip }, async () => {
  await savePool([{ id: 'claude-01', enabled: false }]);
  const { deps } = poolSetUp({});
  const choice = await choosePoolToken('sleekdrops', deps);
  assert.equal(choice.kind, 'held');
  assert.equal(choice.kind === 'held' && choice.until.getTime(), T0.getTime() + usage.UNKNOWN_RESET_HOLD_MS);
});

test('only pool secrets the row lists are read; an entry naming another secret is refused and logged by its id', { skip }, async () => {
  await savePool([{ id: 'claude-01' }, { id: 'sneaky', vault_name: 'service_role_key' }]);
  const { deps, vault, lines } = poolSetUp({ 'claude-01': 0.3 });
  vault.secrets.set('service_role_key', 'sk-ant-oat01-not-a-pool-secret-test-only');

  assert.equal(tokenOf(await choosePoolToken('sleekdrops', deps)), 'claude-01');
  await choosePoolToken('sleekdrops', deps);
  assert.ok(vault.asked.length > 0 && vault.asked.every((name) => name === 'sleekdrops_claude_pool_01'));
  const refusals = lines.filter((line) => line.fields.pool_token_id === 'sneaky');
  assert.equal(refusals.length, 1, 'said once, not on every run');
  assert.match(refusals[0].message, /outside the pool/);
  const view = (await poolUsageView(deps)).tokens.find((token) => token.id === 'sneaky');
  assert.equal(view?.refusal, 'vault_name_refused');
});

test('the site runs on the single token while the pool or Vault cannot be read, and says why once', { skip }, async () => {
  const { deps, vault, lines } = poolSetUp({ 'claude-01': 0.3 });

  assert.deepEqual(await choosePoolToken('sleekdrops', deps), { kind: 'legacy', reason: 'no token pool is saved' });
  await q('INSERT INTO shared_settings (key, value) VALUES ($1, $2::jsonb)', [
    CLAUDE_TOKEN_POOL_SETTING,
    JSON.stringify({ version: 2, tokens: [] }),
  ]);
  assert.equal((await choosePoolToken('sleekdrops', deps)).kind, 'legacy');
  await savePool([{ id: 'claude-01' }]);
  vault.breakVault();
  const broken = await choosePoolToken('sleekdrops', deps);
  assert.equal(broken.kind, 'legacy');
  assert.match(broken.kind === 'legacy' ? broken.reason : '', /^Vault could not be read/);
  await choosePoolToken('sleekdrops', deps);

  const reasons = lines.filter((line) => line.message === 'claude token pool not used; runs use the single token');
  assert.deepEqual(
    reasons.map((line) => line.fields.reason),
    ['no token pool is saved', 'the token pool is not a version 1 pool', broken.kind === 'legacy' && broken.reason],
  );
  assert.equal((await poolUsageView(deps)).readable, false);
});

test('a saved pool with no token leaves the site on the single token rather than waiting', { skip }, async () => {
  await savePool([]);
  const { deps } = poolSetUp({});
  assert.deepEqual(await choosePoolToken('sleekdrops', deps), { kind: 'legacy', reason: 'the token pool is empty' });
  assert.deepEqual(await poolGate('sleekdrops', {}, deps), { route: 'legacy', reason: 'the token pool is empty' });
});

test('rotation is on unless a site turned it off, and an off survives a settings save and a redeploy', { skip }, async () => {
  assert.equal(await rotationEnabled('sleekdrops'), true, 'no row: on');
  await saveLlmSettings('sleekdrops', { prose_engine: 'claude' });
  assert.equal(await rotationEnabled('sleekdrops'), true, 'a row without the switch: on');

  await setRotation('sleekdrops', false);
  assert.equal(await rotationEnabled('sleekdrops'), false);
  assert.equal(await rotationEnabled('peakodds'), true, 'each site has its own switch');
  await saveLlmSettings('sleekdrops', { prose_engine: 'gemini' });
  clearSettingsCaches();
  assert.equal(await rotationEnabled('sleekdrops'), false, 'a settings save keeps the switch');

  // A redeploy: migrations and the platform seed run again, and the process starts with empty caches.
  await migrate();
  await seedPlatforms();
  clearSettingsCaches();
  assert.equal(await rotationEnabled('sleekdrops'), false);
  const [row] = await q<{ value: Record<string, unknown> }>(
    "SELECT value FROM settings WHERE platform_id = 'peakodds' AND key = 'llm'",
  );
  assert.equal(row?.value.claude_pool_rotation, undefined, 'nothing writes the default');

  const { deps } = poolSetUp({ 'claude-01': 0.3 });
  await savePool([{ id: 'claude-01' }]);
  assert.deepEqual(await choosePoolToken('sleekdrops', deps), {
    kind: 'legacy',
    reason: 'rotation is off for this site',
  });
  assert.equal(tokenOf(await choosePoolToken('peakodds', deps)), 'claude-01');
});

test('tokens are added to pool Vault secrets up to the limit, and removed with their secret and usage', { skip }, async () => {
  const vault = vaultFake();
  const probes = usageProbeFake();
  for (let n = 1; n <= 7; n++) {
    probes.answer(`sk-ant-oat01-added-${n}-test-only`, () =>
      usageReply({ used: 0.1, resetsAt: at(HOUR_MS) }, { used: 0.1, resetsAt: at(DAY_MS) }),
    );
  }
  const deps: ClaudePoolDeps = { vault: vault.vault, fetch: probes.fetch, now: () => T0, log: recordingLogger().log };
  const added = [];
  for (let n = 1; n <= poolModule.POOL_TOKEN_LIMIT; n++) {
    added.push(await addPoolToken({ name: `Claude 0${n}`, token: `sk-ant-oat01-added-${n}-test-only` }, deps));
  }
  assert.deepEqual(
    added.map((entry) => entry.vault_name),
    ['01', '02', '03', '04', '05'].map((nn) => `sleekdrops_claude_pool_${nn}`),
  );
  await assert.rejects(
    addPoolToken({ name: 'Claude 06', token: 'sk-ant-oat01-added-6-test-only' }, deps),
    (err) => err instanceof PoolTokenError && err.code === 'pool_full',
  );
  await assert.rejects(
    addPoolToken({ name: 'Key', token: 'sk-ant-api03-a-billed-key-test-only' }, deps),
    (err) => err instanceof PoolTokenError && err.code === 'invalid_token' && !err.message.includes('sk-ant-api03'),
  );

  await removePoolToken({ id: added[1].id }, deps);
  assert.equal(vault.secrets.has('sleekdrops_claude_pool_02'), false);
  assert.deepEqual(
    (await listPoolTokens()).map((entry) => entry.name),
    ['Claude 01', 'Claude 03', 'Claude 04', 'Claude 05'],
  );
  const next = await addPoolToken({ name: 'Claude 02b', token: 'sk-ant-oat01-added-7-test-only' }, deps);
  assert.equal(next.vault_name, 'sleekdrops_claude_pool_02', 'a freed secret name is used again');
});
