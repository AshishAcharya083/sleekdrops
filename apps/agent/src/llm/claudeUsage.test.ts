// The subscription usage reading, read the way Hera reads it, and the hold a
// reading calls for. Offline: the probe's every request is answered by a
// stand-in for fetch, and no real token exists anywhere in this file.
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  holdFor,
  isUsageLimitText,
  parseUtilization,
  probeClaudeUsage,
  readingFromRateLimitInfo,
  readUsageHeaders,
  resetFromLimitText,
  retryAfter,
  UNKNOWN_RESET_HOLD_MS,
  USAGE_PROBE,
  usageTokenId,
} from './claudeUsage.js';

const TOKEN = 'sk-ant-oat01-test-only-not-a-real-token';
const NOW = new Date('2026-12-12T12:00:00Z');
/** 14:30 UTC on the same day, as unix seconds. */
const RESET_5H = Math.floor(new Date('2026-12-12T14:30:00Z').getTime() / 1000);
/** Monday 09:00 UTC, as unix seconds. */
const RESET_7D = Math.floor(new Date('2026-12-14T09:00:00Z').getTime() / 1000);

function usageHeaders(fields: Record<string, string>): Headers {
  return new Headers(
    Object.fromEntries(Object.entries(fields).map(([key, value]) => [`anthropic-ratelimit-unified-${key}`, value])),
  );
}

test('a utilization above 1 is a percentage, and one at or below 1 a fraction', () => {
  assert.equal(parseUtilization('0.62'), 0.62);
  assert.equal(parseUtilization('62'), 0.62);
  assert.equal(parseUtilization('62.5'), 0.625);
  assert.equal(parseUtilization('1'), 1);
  assert.equal(parseUtilization('0'), 0);
  assert.equal(parseUtilization('150'), 1, 'clamped to a full window');
  assert.equal(parseUtilization(0.4), 0.4);
  for (const unreadable of ['', '  ', 'abc', '-1', 'NaN', null, undefined]) {
    assert.equal(parseUtilization(unreadable), null, `${String(unreadable)} is no reading`);
  }
});

test('both windows and the overall status are read off the headers, resets as times', () => {
  const reading = readUsageHeaders(
    usageHeaders({
      '5h-status': 'allowed',
      '5h-utilization': '0.62',
      '5h-reset': String(RESET_5H),
      '7d-status': 'allowed_warning',
      '7d-utilization': '81',
      '7d-reset': String(RESET_7D),
      status: 'allowed',
      reset: String(RESET_5H),
    }),
  );
  assert.deepEqual(reading, {
    fiveHour: { utilization: 0.62, status: 'allowed', resetAt: '2026-12-12T14:30:00.000Z' },
    sevenDay: { utilization: 0.81, status: 'allowed_warning', resetAt: '2026-12-14T09:00:00.000Z' },
    overall: { status: 'allowed', resetAt: '2026-12-12T14:30:00.000Z' },
  });
});

test('a response with no usage headers is no reading, and one window alone is still one', () => {
  assert.equal(readUsageHeaders(new Headers({ 'anthropic-ratelimit-requests-limit': '50' })), null);
  const reading = readUsageHeaders(usageHeaders({ '7d-utilization': '0.3' }));
  assert.deepEqual(reading, {
    fiveHour: null,
    sevenDay: { utilization: 0.3, status: null, resetAt: null },
    overall: null,
  });
});

test("a run's rate_limit_event is read into the window it names", () => {
  assert.deepEqual(
    readingFromRateLimitInfo({ status: 'allowed', rateLimitType: 'five_hour', resetsAt: RESET_5H, utilization: 0.4 }),
    {
      fiveHour: { utilization: 0.4, status: 'allowed', resetAt: '2026-12-12T14:30:00.000Z' },
      sevenDay: null,
      overall: null,
    },
  );
  for (const type of ['seven_day', 'seven_day_opus', 'seven_day_sonnet']) {
    const reading = readingFromRateLimitInfo({ status: 'rejected', rateLimitType: type, resetsAt: RESET_7D });
    assert.equal(reading?.sevenDay?.status, 'rejected', type);
    assert.equal(reading?.fiveHour, null, type);
  }
  assert.deepEqual(readingFromRateLimitInfo({ status: 'rejected', rateLimitType: 'overage' })?.overall, {
    status: 'rejected',
    resetAt: null,
  });
  assert.equal(readingFromRateLimitInfo({}), null);
});

test('a window at its limit holds until it resets', () => {
  const reading = readUsageHeaders(
    usageHeaders({ '5h-status': 'rejected', '5h-utilization': '1', '5h-reset': String(RESET_5H) }),
  )!;
  assert.deepEqual(holdFor(reading, NOW, 0.95), {
    until: new Date(RESET_5H * 1000),
    reason: 'the 5-hour window is at its limit',
  });
});

test('a window at the hold threshold holds; one under it does not', () => {
  const at = (utilization: string) =>
    holdFor(readUsageHeaders(usageHeaders({ '5h-status': 'allowed', '5h-utilization': utilization, '5h-reset': String(RESET_5H) }))!, NOW, 0.95);
  assert.equal(at('0.94'), null);
  assert.deepEqual(at('0.95'), { until: new Date(RESET_5H * 1000), reason: 'the 5-hour window is 95% used' });
  assert.deepEqual(at('97'), { until: new Date(RESET_5H * 1000), reason: 'the 5-hour window is 97% used' });
});

test('with both windows over, the hold lasts until the later reset', () => {
  const reading = readUsageHeaders(
    usageHeaders({
      '5h-status': 'rejected',
      '5h-reset': String(RESET_5H),
      '7d-status': 'allowed_warning',
      '7d-utilization': '0.96',
      '7d-reset': String(RESET_7D),
    }),
  )!;
  assert.deepEqual(holdFor(reading, NOW, 0.95), {
    until: new Date(RESET_7D * 1000),
    reason: 'the 7-day window is 96% used',
  });
});

test('a window that has already reset holds nothing, and one with no reset holds for the unknown-reset wait', () => {
  const past = Math.floor(new Date('2026-12-12T11:00:00Z').getTime() / 1000);
  assert.equal(holdFor(readUsageHeaders(usageHeaders({ '5h-status': 'rejected', '5h-reset': String(past) }))!, NOW), null);
  assert.deepEqual(holdFor(readUsageHeaders(usageHeaders({ '5h-status': 'rejected' }))!, NOW), {
    until: new Date(NOW.getTime() + UNKNOWN_RESET_HOLD_MS),
    reason: 'the 5-hour window is at its limit',
  });
  assert.deepEqual(holdFor(readUsageHeaders(usageHeaders({ status: 'rejected', reset: String(RESET_5H) }))!, NOW), {
    until: new Date(RESET_5H * 1000),
    reason: 'the subscription is at its limit',
  });
});

test("the CLI's usage-limit wordings are recognised, and a passing refusal is not one", () => {
  for (const text of [
    "You've hit your session limit · resets 8pm (Europe/London)",
    'You’ve hit your weekly limit · resets Dec 15, 9am',
    "You've hit your Opus limit",
    "You've hit your usage limit · resets 3pm",
    "You've hit your limit · resets 3pm",
    'Claude AI usage limit reached|1767225600',
  ]) {
    assert.equal(isUsageLimitText(text), true, text);
  }
  for (const text of ['API Error: 529 Overloaded', 'rate_limit_error: too many requests', 'Invalid API key', '']) {
    assert.equal(isUsageLimitText(text), false, text);
  }
  assert.deepEqual(resetFromLimitText('Claude AI usage limit reached|1767225600'), new Date(1767225600 * 1000));
  assert.equal(resetFromLimitText("You've hit your session limit · resets 8pm"), null);
});

/** A stand-in for fetch that records each request and answers with `reply`. */
function stubFetch(reply: () => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return reply();
  }) as typeof fetch;
  return { calls, fetchImpl };
}

test("the probe is Hera's: one '.' to Haiku 4.5, max_tokens 1, the token as a Bearer behind the OAuth beta", async () => {
  const { calls, fetchImpl } = stubFetch(
    () => new Response('{}', { status: 200, headers: usageHeaders({ '5h-utilization': '0.1' }) }),
  );
  await probeClaudeUsage(TOKEN, fetchImpl);
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(init.method, 'POST');
  const headers = new Headers(init.headers);
  assert.equal(headers.get('authorization'), `Bearer ${TOKEN}`);
  assert.equal(headers.get('anthropic-beta'), USAGE_PROBE.oauthBeta);
  assert.equal(headers.get('anthropic-version'), '2023-06-01');
  assert.equal(headers.get('x-api-key'), null, 'a subscription token is never sent as an API key');
  assert.deepEqual(JSON.parse(String(init.body)), {
    model: 'claude-haiku-4-5',
    max_tokens: 1,
    messages: [{ role: 'user', content: '.' }],
  });
});

test('a 200 with usage headers is a reading', async () => {
  const { fetchImpl } = stubFetch(
    () =>
      new Response('{}', {
        status: 200,
        headers: usageHeaders({ '5h-utilization': '0.62', '5h-reset': String(RESET_5H), '7d-utilization': '0.4' }),
      }),
  );
  const outcome = await probeClaudeUsage(TOKEN, fetchImpl);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.ok && outcome.reading.fiveHour?.utilization, 0.62);
});

test('a 429 with usage headers is a reading, not a failure', async () => {
  const { fetchImpl } = stubFetch(
    () =>
      new Response('{"type":"error","error":{"type":"rate_limit_error"}}', {
        status: 429,
        headers: usageHeaders({ '5h-status': 'rejected', '5h-reset': String(RESET_5H), status: 'rejected' }),
      }),
  );
  const outcome = await probeClaudeUsage(TOKEN, fetchImpl);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.httpStatus, 429);
  assert.equal(outcome.ok && outcome.reading.fiveHour?.status, 'rejected');
});

test('a 401 or 403 with no reading says the token is refused; any other status with none is unknown', async () => {
  for (const status of [401, 403]) {
    const { fetchImpl } = stubFetch(() => new Response('{}', { status }));
    const outcome = await probeClaudeUsage(TOKEN, fetchImpl);
    assert.deepEqual(outcome, {
      ok: false,
      httpStatus: status,
      error: `Anthropic refused the subscription token (${status})`,
      credentialRejected: true,
    });
  }
  for (const status of [200, 429, 500, 529]) {
    const { fetchImpl } = stubFetch(() => new Response('{}', { status }));
    const outcome = await probeClaudeUsage(TOKEN, fetchImpl);
    assert.equal(outcome.ok, false, String(status));
    assert.equal(!outcome.ok && outcome.credentialRejected, false, String(status));
    assert.equal(!outcome.ok && outcome.error, `Anthropic answered ${status} with no usage headers`);
  }
});

test('a retry-after in seconds counts from now, an HTTP date is taken as given, and anything else is no time', () => {
  assert.equal(retryAfter('120', NOW), '2026-12-12T12:02:00.000Z');
  assert.equal(retryAfter(' 0 ', NOW), NOW.toISOString());
  assert.equal(retryAfter('Sat, 12 Dec 2026 12:30:00 GMT', NOW), '2026-12-12T12:30:00.000Z');
  for (const raw of [null, '', 'soon', '-5', '1.5']) assert.equal(retryAfter(raw, NOW), null, String(raw));
});

test("a 429 with no reading carries the retry time Anthropic gave, counted from the probe's clock", async () => {
  const { fetchImpl } = stubFetch(() => new Response('{}', { status: 429, headers: { 'retry-after': '600' } }));
  const outcome = await probeClaudeUsage(TOKEN, fetchImpl, NOW);
  assert.equal(!outcome.ok && outcome.retryAt, '2026-12-12T12:10:00.000Z');
});

test('a probe that cannot reach Anthropic is a failure that names the fault, never the token', async () => {
  const { fetchImpl } = stubFetch(() => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
  });
  const outcome = await probeClaudeUsage(TOKEN, fetchImpl);
  assert.equal(outcome.ok, false);
  assert.equal(!outcome.ok && outcome.error, 'the usage check could not reach Anthropic (TypeError, ECONNREFUSED)');
  assert.doesNotMatch(JSON.stringify(outcome), /sk-ant/);
});

/** Made up: a token's two halves either side of a line break, as a bad paste or env value leaves it. */
const BROKEN_HALVES = ['sk-ant-oat01-AAAAmadeUpFirstHalf', 'BBBBmadeUpSecondHalf'];

test("fetch's own error, which carries a refused header value whole, never reaches the outcome", async () => {
  // The real fetch, sent nowhere: it refuses the header before any request.
  // The stand-in only puts the broken value where fetch will refuse it.
  const realFetch = globalThis.fetch;
  let refusal = '';
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    try {
      return await realFetch('http://127.0.0.1:9', {
        ...init,
        headers: { authorization: `Bearer ${BROKEN_HALVES.join('\n')}` },
      });
    } catch (err) {
      refusal = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }) as typeof fetch;
  const outcome = await probeClaudeUsage(TOKEN, fetchImpl);
  assert.ok(refusal.includes(BROKEN_HALVES[0]), 'the refusal fetch raised does carry the value');
  assert.equal(outcome.ok, false);
  const text = JSON.stringify(outcome);
  for (const half of BROKEN_HALVES) assert.equal(text.includes(half), false, half);
});

test('a token a header cannot carry is never sent, and the outcome holds no part of it', async () => {
  for (const broken of [BROKEN_HALVES.join('\n'), BROKEN_HALVES.join('\r\n'), BROKEN_HALVES.join(' ')]) {
    const { calls, fetchImpl } = stubFetch(() => new Response('{}', { status: 200 }));
    const outcome = await probeClaudeUsage(broken, fetchImpl);
    assert.equal(calls.length, 0);
    assert.equal(outcome.ok, false);
    assert.equal(!outcome.ok && outcome.credentialRejected, false);
    const text = JSON.stringify(outcome);
    for (const half of BROKEN_HALVES) assert.equal(text.includes(half), false, half);
  }
});

test("a token's id is short, fixed and one-way: no part of the token is in it", () => {
  const id = usageTokenId(TOKEN);
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.equal(usageTokenId(TOKEN), id);
  assert.notEqual(usageTokenId('sk-ant-oat01-another-test-token'), id);
  assert.equal(TOKEN.includes(id), false);
});
