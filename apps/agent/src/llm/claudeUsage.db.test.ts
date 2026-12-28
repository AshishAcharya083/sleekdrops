// The Claude usage state every process shares, on a real database: when a
// hold starts and ends, when the gate probes and when it does not, and that an
// API key is never read or held. A database of this file's own, because a
// subscription token saved here would make every other suite's model check
// stand down. Every probe is answered by a stand-in for fetch, and the only
// tokens anywhere in this file are made up.
import '../lib/testOffline.js';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { captureConsole } from '../lib/captureConsole.js';

const scratch = scratchDatabase('agent_claude_usage');
if (reachable) {
  await scratch.create();
  process.env.DATABASE_URL = scratch.url;
}
// A Claude CLI started by mistake would talk to nothing rather than to Anthropic.
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';

const { pool, q } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const usage = await import('./claudeUsage.js');
const llm = await import('./index.js');

const TOKEN = 'sk-ant-oat01-test-only-not-a-real-token';
const API_KEY = 'sk-ant-api03-test-only-not-a-real-key';
const T0 = new Date('2026-12-12T12:00:00Z');
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const RESET_5H = new Date('2026-12-12T14:30:00Z');
const RESET_7D = new Date('2026-12-14T09:00:00Z');
const seconds = (at: Date) => String(Math.floor(at.getTime() / 1000));

if (reachable) {
  await migrate();
  await seedPlatforms();
}

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

beforeEach(async () => {
  if (!reachable) return;
  await q("DELETE FROM shared_settings WHERE key IN ('claude_usage', 'llm_credentials')");
  await q("DELETE FROM settings WHERE key = 'llm'");
  clearSettingsCaches();
});

/** A probe reply carrying these usage headers. */
function reply(status: number, fields: Record<string, string>): Response {
  return new Response('{}', {
    status,
    headers: Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [`anthropic-ratelimit-unified-${key}`, value]),
    ),
  });
}

/** A stand-in for fetch that answers every probe with `answer()` and counts them. */
function probes(answer: () => Response) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return answer();
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const atLimit = (reset: Date = RESET_5H) =>
  reply(429, { '5h-status': 'rejected', '5h-utilization': '1', '5h-reset': seconds(reset), status: 'rejected' });
/** At the limit until two hours from the real clock, for the code that reads it. */
const atLimitFromNow = () => atLimit(new Date(Date.now() + 2 * 3_600_000));
const withRoom = (utilization = '0.3') =>
  reply(200, {
    '5h-status': 'allowed',
    '5h-utilization': utilization,
    '5h-reset': seconds(RESET_5H),
    '7d-status': 'allowed',
    '7d-utilization': '0.4',
    '7d-reset': seconds(RESET_7D),
  });

test('a probe at the limit starts a hold until the reset; a later probe with room ends it', { skip }, async () => {
  const logged = captureConsole(['log', 'warn', 'error']);
  try {
    const limit = probes(atLimit);
    assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => T0, fetch: limit.fetchImpl }), false);
    assert.equal(limit.calls.length, 1, 'no reading yet, so one probe');
    const state = await usage.readClaudeUsage();
    assert.equal(state.holdUntil, RESET_5H.toISOString());
    assert.equal(state.holdReason, 'the 5-hour window is at its limit');

    // Held: the gate answers from the state, without another probe.
    assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => minutes(30), fetch: limit.fetchImpl }), false);
    assert.equal(limit.calls.length, 1);

    const room = probes(() => withRoom());
    await usage.checkClaudeUsage(TOKEN, { now: () => minutes(31), fetch: room.fetchImpl });
    assert.equal((await usage.readClaudeUsage()).holdUntil, null);
    assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => minutes(32), fetch: room.fetchImpl }), true);
    assert.equal(room.calls.length, 1, 'the reading is fresh');

    const lines = logged.lines.join('\n');
    assert.equal(lines.match(/claude usage hold started/g)?.length, 1);
    assert.equal(lines.match(/claude usage hold ended/g)?.length, 1);
    assert.doesNotMatch(lines, /sk-ant/, 'no log line carries the token');
  } finally {
    logged.restore();
  }
});

test("the single token is not held on a 429's retry-after: the hold waits for a reading", { skip }, async () => {
  const busy = probes(() => new Response('{}', { status: 429, headers: { 'retry-after': '1800' } }));
  await usage.checkClaudeUsage(TOKEN, { now: () => T0, fetch: busy.fetchImpl });
  const state = await usage.readClaudeUsage();
  assert.equal(state.checkError, 'Anthropic answered 429 with no usage headers');
  assert.equal(state.holdUntil ?? null, null);
});

test('a hold ends by itself at the reset, and only one caller ends it', { skip }, async () => {
  await usage.checkClaudeUsage(TOKEN, { now: () => T0, fetch: probes(atLimit).fetchImpl });
  const logged = captureConsole(['log', 'warn', 'error']);
  try {
    const afterReset = new Date(RESET_5H.getTime() + 1000);
    const states = await Promise.all([1, 2, 3].map(() => usage.currentClaudeUsage(afterReset)));
    for (const state of states) assert.equal(usage.activeHold(state, afterReset), null);
    assert.equal((await usage.readClaudeUsage()).holdUntil, null);
    assert.equal(logged.lines.join('\n').match(/claude usage hold ended/g)?.length, 1);
  } finally {
    logged.restore();
  }
});

test('a fresh reading is not probed again; a stale one is probed once for every caller at once', { skip }, async () => {
  const room = probes(() => withRoom());
  await usage.checkClaudeUsage(TOKEN, { now: () => T0, fetch: room.fetchImpl });
  assert.equal(room.calls.length, 1);

  assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => minutes(4), fetch: room.fetchImpl }), true);
  assert.equal(room.calls.length, 1, 'four minutes old is fresh');

  const answers = await Promise.all(
    [1, 2, 3].map(() => usage.usageAllowsStart(TOKEN, { now: () => minutes(6), fetch: room.fetchImpl })),
  );
  assert.deepEqual(answers, [true, true, true]);
  assert.equal(room.calls.length, 2, 'six minutes old is stale: one probe, shared');
});

test('a stale reading is not probed when no Claude work is waiting', { skip }, async () => {
  const room = probes(() => withRoom());
  assert.equal(
    await usage.usageAllowsStart(TOKEN, { now: () => T0, fetch: room.fetchImpl, needed: async () => false }),
    true,
  );
  assert.equal(room.calls.length, 0);
});

test('a reading from a run keeps the gate from probing', { skip }, async () => {
  await usage.noteRunReading(
    { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.5, resetsAt: Number(seconds(RESET_5H)) },
    TOKEN,
    T0,
  );
  const room = probes(() => withRoom());
  assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => minutes(2), fetch: room.fetchImpl }), true);
  assert.equal(room.calls.length, 0);
  const state = await usage.readClaudeUsage();
  assert.equal(state.readFrom, 'run');
  assert.equal(state.fiveHour?.utilization, 0.5);
});

test('a probe that brings no reading never starts a hold, and its failure is logged once', { skip }, async () => {
  const logged = captureConsole(['log', 'warn', 'error']);
  try {
    const failing = probes(() => new Response('{}', { status: 500 }));
    assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => T0, fetch: failing.fetchImpl }), true);
    assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => minutes(2), fetch: failing.fetchImpl }), true);
    assert.equal(failing.calls.length, 1, 'a failed check also counts as a check for the freshness allowance');
    assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => minutes(6), fetch: failing.fetchImpl }), true);
    assert.equal(failing.calls.length, 2);

    const state = await usage.readClaudeUsage();
    assert.equal(state.holdUntil ?? null, null);
    assert.equal(state.checkError, 'Anthropic answered 500 with no usage headers');
    assert.equal(logged.lines.join('\n').match(/claude usage check failed/g)?.length, 1);

    await usage.checkClaudeUsage(TOKEN, { now: () => minutes(7), fetch: probes(() => withRoom()).fetchImpl });
    assert.equal((await usage.readClaudeUsage()).checkError, null, 'a reading clears the failure');
  } finally {
    logged.restore();
  }
});

test('a refused token is reported as refused, and still holds nothing', { skip }, async () => {
  const refused = probes(() => new Response('{}', { status: 401 }));
  assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => T0, fetch: refused.fetchImpl }), true);
  const state = await usage.readClaudeUsage();
  assert.equal(state.credentialRejected, true);
  assert.equal(state.holdUntil ?? null, null);
});

test("a run's reading can start or extend a hold, but never end one", { skip }, async () => {
  await usage.recordUsageReading(
    { fiveHour: { utilization: 1, status: 'rejected', resetAt: RESET_5H.toISOString() }, sevenDay: null, overall: null },
    'run',
    TOKEN,
    T0,
  );
  assert.equal((await usage.readClaudeUsage()).holdUntil, RESET_5H.toISOString());

  await usage.recordUsageReading(
    { fiveHour: { utilization: 0.2, status: 'allowed', resetAt: RESET_5H.toISOString() }, sevenDay: null, overall: null },
    'run',
    TOKEN,
    minutes(1),
  );
  assert.equal((await usage.readClaudeUsage()).holdUntil, RESET_5H.toISOString(), 'a late reply does not lift the hold');

  await usage.recordUsageReading(
    { fiveHour: null, sevenDay: { utilization: 0.97, status: 'allowed_warning', resetAt: RESET_7D.toISOString() }, overall: null },
    'run',
    TOKEN,
    minutes(2),
  );
  const state = await usage.readClaudeUsage();
  assert.equal(state.holdUntil, RESET_7D.toISOString(), 'extended to the later reset');
  assert.equal(state.fiveHour?.utilization, 0.2, 'the other window is kept');
});

test('a run that met the limit holds until the reset it was told, else a probe’s, else fifteen minutes', { skip }, async () => {
  const none = probes(() => new Response('{}', { status: 500 }));
  const told = await usage.holdForUsageLimit({ resetAt: RESET_5H }, TOKEN, { now: () => T0, fetch: none.fetchImpl });
  assert.equal(told.until.toISOString(), RESET_5H.toISOString());
  assert.equal(none.calls.length, 0, 'the reset was known, so nothing is probed');

  await q("DELETE FROM shared_settings WHERE key = 'claude_usage'");
  const limit = probes(atLimit);
  const probed = await usage.holdForUsageLimit({ resetAt: null }, TOKEN, { now: () => T0, fetch: limit.fetchImpl });
  assert.equal(probed.until.toISOString(), RESET_5H.toISOString());
  assert.equal(limit.calls.length, 1);

  await q("DELETE FROM shared_settings WHERE key = 'claude_usage'");
  const unknown = await usage.holdForUsageLimit({ resetAt: null }, TOKEN, { now: () => T0, fetch: none.fetchImpl });
  assert.equal(unknown.until.toISOString(), new Date(T0.getTime() + usage.UNKNOWN_RESET_HOLD_MS).toISOString());

  // The limit was met, so a probe that says there is room does not cancel the hold.
  await q("DELETE FROM shared_settings WHERE key = 'claude_usage'");
  const roomy = await usage.holdForUsageLimit({ resetAt: null }, TOKEN, {
    now: () => T0,
    fetch: probes(() => withRoom()).fetchImpl,
  });
  assert.equal(roomy.until.toISOString(), new Date(T0.getTime() + usage.UNKNOWN_RESET_HOLD_MS).toISOString());
});

test('the panel view carries the reading and the hold, and nothing of the token', { skip }, async () => {
  await usage.checkClaudeUsage(TOKEN, { now: () => T0, fetch: probes(atLimit).fetchImpl });
  const view = usage.usageView(await usage.readClaudeUsage(), minutes(1), 0.95);
  assert.deepEqual(view, {
    five_hour: { utilization: 1, status: 'rejected', resets_at: RESET_5H.toISOString() },
    seven_day: null,
    read_at: T0.toISOString(),
    read_from: 'probe',
    checked_at: T0.toISOString(),
    check_error: null,
    credential_rejected: false,
    hold_until: RESET_5H.toISOString(),
    hold_reason: 'the 5-hour window is at its limit',
    hold_at: 0.95,
  });
  assert.equal(usage.usageView(await usage.readClaudeUsage(), new Date(RESET_5H.getTime() + 1)).hold_until, null);
});

test('an API key is never probed or held, and a Claude call on the token waits out the hold', { skip }, async () => {
  await llm.saveLlmSettings('sleekdrops', { claude_token: TOKEN, anthropic_api_key: API_KEY });
  await llm.saveLlmSettings('peakodds', { claude_auth: 'api_key' });
  clearSettingsCaches();
  await usage.checkClaudeUsage(TOKEN, { fetch: probes(atLimitFromNow).fetchImpl });

  const realFetch = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    sent.push(String(url));
    return atLimitFromNow();
  }) as typeof fetch;
  try {
    // PeakOdds signs Claude in with the API key: no hold, no probe, no reading.
    assert.equal(await llm.claudeUsageApplies('peakodds'), false);
    assert.equal(await llm.claudeMayStart('peakodds'), true);
    assert.equal(await llm.claudeUsageForPanel('peakodds'), null);
    assert.equal(await llm.checkClaudeUsageNow('peakodds'), null);
    assert.deepEqual(sent, [], 'an API key is never probed');

    // SleekDrops is on the token, which is held: its Claude calls do not run.
    assert.equal(await llm.claudeUsageApplies('sleekdrops'), true);
    assert.equal(await llm.claudeMayStart('sleekdrops'), false);
    await assert.rejects(
      llm.chat({ platformId: 'sleekdrops', model: 'claude-opus-5', prompt: 'hello' }),
      (err: unknown) => usage.isClaudeUsageHold(err) && err.until.getTime() > Date.now(),
    );
    assert.deepEqual(sent, [], 'the hold is read from the state, not probed');
  } finally {
    globalThis.fetch = realFetch;
  }
});

const NEW_TOKEN = 'sk-ant-oat01-another-test-token';

test('saving a new token starts it with no reading and no hold, marked as that token’s', { skip }, async () => {
  await llm.saveLlmSettings('sleekdrops', { claude_token: TOKEN });
  await usage.checkClaudeUsage(TOKEN, { fetch: probes(atLimitFromNow).fetchImpl });
  assert.ok((await usage.readClaudeUsage()).holdUntil);

  await llm.saveLlmSettings('sleekdrops', { claude_token: NEW_TOKEN });
  assert.deepEqual(await usage.readClaudeUsage(), { tokenId: usage.usageTokenId(NEW_TOKEN) });

  // A save that leaves the token alone keeps the reading.
  await usage.checkClaudeUsage(NEW_TOKEN, { fetch: probes(() => withRoom()).fetchImpl });
  await llm.saveLlmSettings('sleekdrops', { claude_model: 'claude-opus-5' });
  const state = await usage.readClaudeUsage();
  assert.equal(state.readFrom, 'probe');
  assert.doesNotMatch(JSON.stringify(state), /sk-ant/, 'the state keeps an id, never the token');

  // Cleared, with no token in the environment either: nothing is anyone's.
  await llm.saveLlmSettings('sleekdrops', { claude_token: '' });
  assert.deepEqual(await usage.readClaudeUsage(), {});
});

test('a replaced token, still cached elsewhere or still running, neither probes nor holds the new one', { skip }, async () => {
  await llm.saveLlmSettings('sleekdrops', { claude_token: TOKEN });
  await usage.checkClaudeUsage(TOKEN, { now: () => T0, fetch: probes(atLimit).fetchImpl });
  await llm.saveLlmSettings('sleekdrops', { claude_token: NEW_TOKEN });
  const fresh = { tokenId: usage.usageTokenId(NEW_TOKEN) };
  const saved = async () => NEW_TOKEN;

  // Another process's gate, its cache still on the old token, with Claude work queued.
  const exhausted = probes(atLimit);
  const gate = await usage.usageHoldUntil(TOKEN, {
    now: () => minutes(1),
    fetch: exhausted.fetchImpl,
    needed: async () => true,
    savedToken: saved,
  });
  assert.equal(gate, null);
  assert.equal(exhausted.calls.length, 0, 'the old token is not probed');
  assert.equal(await usage.usageAllowsStart(TOKEN, { now: () => minutes(1), fetch: exhausted.fetchImpl }), true);
  assert.equal(exhausted.calls.length, 0, 'nor without a way to read the saved token');

  // A run that started on the old token reports its readings and meets the limit.
  await usage.noteRunReading(
    { status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: Number(seconds(RESET_5H)) },
    TOKEN,
    minutes(2),
  );
  const held = await usage.holdForUsageLimit({ resetAt: null }, TOKEN, { now: () => minutes(2), fetch: exhausted.fetchImpl });
  assert.equal(
    held.until.toISOString(),
    new Date(minutes(2).getTime() + usage.UNKNOWN_RESET_HOLD_MS).toISOString(),
    'that run waits on its own',
  );
  await usage.checkClaudeUsage(TOKEN, { now: () => minutes(3), fetch: exhausted.fetchImpl });
  assert.equal(exhausted.calls.length, 1, 'only an explicit check sends it');
  await usage.assertNoUsageHold(NEW_TOKEN, minutes(3));
  assert.deepEqual(await usage.readClaudeUsage(), fresh, 'none of it reached the new token’s state');

  // The new token is read as usual.
  const room = probes(() => withRoom());
  assert.equal(await usage.usageHoldUntil(NEW_TOKEN, { now: () => minutes(4), fetch: room.fetchImpl, savedToken: saved }), null);
  assert.equal(room.calls.length, 1);
  assert.equal((await usage.readClaudeUsage()).tokenId, fresh.tokenId);
});

test('a token changed with no save takes the state over once it is the one saved', { skip }, async () => {
  // The state is the old token's, as after CLAUDE_CODE_OAUTH_TOKEN is replaced and the agent restarted.
  await usage.resetClaudeUsage(TOKEN, T0);
  await usage.checkClaudeUsage(TOKEN, { now: () => T0, fetch: probes(atLimit).fetchImpl });

  const room = probes(() => withRoom());
  const stale = await usage.usageHoldUntil(NEW_TOKEN, {
    now: () => minutes(1),
    fetch: room.fetchImpl,
    savedToken: async () => TOKEN,
  });
  assert.equal(stale, null, 'while the old one is still the saved one, the new one is the stale one');
  assert.equal(room.calls.length, 0);
  assert.equal((await usage.readClaudeUsage()).holdUntil, RESET_5H.toISOString());

  const logged = captureConsole(['log', 'warn', 'error']);
  try {
    const taken = await usage.usageHoldUntil(NEW_TOKEN, {
      now: () => minutes(2),
      fetch: room.fetchImpl,
      savedToken: async () => NEW_TOKEN,
    });
    assert.equal(taken, null, 'the old token’s hold is not the new one’s');
    assert.equal(room.calls.length, 1, 'and the new one is read');
    const state = await usage.readClaudeUsage();
    assert.equal(state.tokenId, usage.usageTokenId(NEW_TOKEN));
    assert.equal(state.readFrom, 'probe');
    assert.equal(logged.lines.join('\n').match(/claude usage hold ended/g)?.length, 1);
  } finally {
    logged.restore();
  }
});
