// The admin API's sign-in gate as the panel meets it: real routes on the real
// Hono app, with Supabase's user lookup, the allow-list and the clock faked
// through the middleware's deps.
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseUser } from '../tools/supabaseAuth.js';

const { createApp } = await import('./server.js');
const { OPERATOR_CHECK_TTL_MS } = await import('./operatorAuth.js');
const {
  EMAIL_UNCONFIRMED_ERROR,
  GOOGLE_SIGN_IN_REQUIRED_ERROR,
  OPERATOR_NOT_ALLOWED_ERROR,
  SESSION_ENDED_ERROR,
  SIGN_IN_CHECK_FAILED_ERROR,
  SIGN_IN_NOT_CONFIGURED_ERROR,
  SIGN_IN_REQUIRED_ERROR,
} = await import('../lib/operatorAccess.js');
const { recordingLogger } = await import('../lib/recordingLogger.js');

const SETTINGS = { url: 'https://project.supabase.example.test', publishableKey: 'sb_publishable_test' };
const TOKEN = 'supabase-access-token-4f1c';
const EMAIL = 'ashish@example.test';
const OPERATOR: SupabaseUser = { id: 'user-7a2e', email: 'Ashish@Example.test', emailConfirmed: true, provider: 'google' };

interface Harness {
  app: ReturnType<typeof createApp>;
  /** Every token Supabase was asked about. */
  lookups: string[];
  /** Every email the allow-list was asked about. */
  listChecks: string[];
  lines: ReturnType<typeof recordingLogger>['lines'];
  /** Who Supabase says a token belongs to; null refuses the token, a thrown error is an outage. */
  setUser(user: SupabaseUser | null | Error): void;
  setAllowed(emails: string[]): void;
  advanceMs(ms: number): void;
}

function harness({ configured = true, allowListFails = false } = {}): Harness {
  let user: SupabaseUser | null | Error = OPERATOR;
  let allowed = new Set([EMAIL]);
  let nowMs = 1_800_000_000_000;
  const lookups: string[] = [];
  const listChecks: string[] = [];
  const { log, lines } = recordingLogger();
  const app = createApp({
    operatorAuth: {
      settings: configured ? SETTINGS : null,
      fetchUser: async (_settings, token) => {
        lookups.push(token);
        if (user instanceof Error) throw user;
        return token === TOKEN ? user : null;
      },
      isOperator: async (email) => {
        listChecks.push(email);
        if (allowListFails) throw new Error('connection terminated unexpectedly');
        return allowed.has(email);
      },
      now: () => nowMs,
      log,
    },
  });
  return {
    app,
    lookups,
    listChecks,
    lines,
    setUser: (next) => (user = next),
    setAllowed: (emails) => (allowed = new Set(emails)),
    advanceMs: (ms) => (nowMs += ms),
  };
}

async function get(app: Harness['app'], path: string, token: string | null = TOKEN) {
  const res = await app.fetch(
    new Request(`http://localhost${path}`, { headers: token === null ? {} : { Authorization: `Bearer ${token}` } }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

test('an allowed Google operator is served, and /api/me answers only their email', async () => {
  const { app, listChecks } = harness();
  const reply = await get(app, '/api/me');
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body, { email: EMAIL });
  assert.deepEqual(listChecks, [EMAIL], 'the allow-list is asked with the lower-cased email');
});

test('each newly accepted sign-in is logged once by Supabase user id, never by email or token', async () => {
  const { app, lines, advanceMs } = harness();
  const accepted = { level: 'info', message: 'admin sign-in accepted', fields: { supabase_user_id: OPERATOR.id } };
  assert.equal((await get(app, '/api/me')).status, 200);
  assert.equal((await get(app, '/api/me')).status, 200);
  assert.deepEqual(lines, [accepted], 'a cached check is not logged again');
  advanceMs(OPERATOR_CHECK_TTL_MS);
  assert.equal((await get(app, '/api/me')).status, 200);
  assert.deepEqual(lines, [accepted, accepted]);
  const logged = JSON.stringify(lines).toLowerCase();
  assert.ok(!logged.includes(EMAIL) && !logged.includes(TOKEN), 'the email or the token reached a log line');
});

test('a request with no token is a 401 and Supabase is never asked', async () => {
  const { app, lookups, lines } = harness();
  for (const authorization of [null, '', 'Basic abc', 'Bearer ']) {
    const res = await app.fetch(
      new Request('http://localhost/api/me', { headers: authorization === null ? {} : { Authorization: authorization } }),
    );
    assert.equal(res.status, 401, String(authorization));
    assert.deepEqual(await res.json(), { error: SIGN_IN_REQUIRED_ERROR });
  }
  assert.deepEqual(lookups, []);
  assert.equal(lines.length, 4, 'each refusal is logged once');
  assert.deepEqual(lines[0], {
    level: 'warn',
    message: 'admin request refused',
    fields: { reason: 'missing_token', supabase_user_id: null, method: 'GET', path: '/api/me' },
  });
});

test('a token Supabase does not accept - bad, expired or revoked - is a 401', async () => {
  const { app } = harness();
  const reply = await get(app, '/api/me', 'not-a-live-session');
  assert.equal(reply.status, 401);
  assert.deepEqual(reply.body, { error: SESSION_ENDED_ERROR });
});

test('a session that did not sign in with Google is a 403, logged by user id', async () => {
  const { app, setUser, lines, listChecks } = harness();
  setUser({ ...OPERATOR, provider: 'email' });
  const reply = await get(app, '/api/me');
  assert.equal(reply.status, 403);
  assert.deepEqual(reply.body, { error: GOOGLE_SIGN_IN_REQUIRED_ERROR });
  assert.deepEqual(listChecks, [], 'the allow-list is not asked for a non-Google session');
  assert.equal(lines[0].fields.reason, 'not_google');
  assert.equal(lines[0].fields.supabase_user_id, OPERATOR.id);
});

test('a Google session whose email is not confirmed is a 403', async () => {
  const { app, setUser, listChecks } = harness();
  setUser({ ...OPERATOR, emailConfirmed: false });
  const reply = await get(app, '/api/me');
  assert.equal(reply.status, 403);
  assert.deepEqual(reply.body, { error: EMAIL_UNCONFIRMED_ERROR });
  assert.deepEqual(listChecks, []);
});

test('a confirmed Google email that is not on the allow-list is a 403, and the log names neither the email nor the token', async () => {
  const { app, setAllowed, lines } = harness();
  setAllowed(['someone-else@example.test']);
  const reply = await get(app, '/api/me');
  assert.equal(reply.status, 403);
  assert.deepEqual(reply.body, { error: OPERATOR_NOT_ALLOWED_ERROR });
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].fields, { reason: 'not_allowed', supabase_user_id: OPERATOR.id, method: 'GET', path: '/api/me' });
  const logged = JSON.stringify(lines).toLowerCase();
  assert.ok(!logged.includes(EMAIL) && !logged.includes(TOKEN), 'the email or the token reached a log line');
});

test('an accepted check is reused for under a minute, then asked again', async () => {
  const { app, lookups, advanceMs } = harness();
  assert.equal((await get(app, '/api/me')).status, 200);
  advanceMs(OPERATOR_CHECK_TTL_MS - 1);
  assert.equal((await get(app, '/api/me')).status, 200);
  assert.equal(lookups.length, 1, 'polling inside the minute does not ask Supabase again');
  advanceMs(1);
  assert.equal((await get(app, '/api/me')).status, 200);
  assert.equal(lookups.length, 2);
});

test('a revoked session or a deleted allow-list row stops working once the cached check expires', async () => {
  const revoked = harness();
  assert.equal((await get(revoked.app, '/api/me')).status, 200);
  revoked.setUser(null);
  revoked.advanceMs(OPERATOR_CHECK_TTL_MS);
  assert.deepEqual(await get(revoked.app, '/api/me'), { status: 401, body: { error: SESSION_ENDED_ERROR } });

  const removed = harness();
  assert.equal((await get(removed.app, '/api/me')).status, 200);
  removed.setAllowed([]);
  removed.advanceMs(OPERATOR_CHECK_TTL_MS);
  assert.deepEqual(await get(removed.app, '/api/me'), { status: 403, body: { error: OPERATOR_NOT_ALLOWED_ERROR } });
});

test('a refusal is not remembered: an operator added to the list gets in on the next request', async () => {
  const { app, setAllowed } = harness();
  setAllowed([]);
  assert.equal((await get(app, '/api/me')).status, 403);
  setAllowed([EMAIL]);
  assert.equal((await get(app, '/api/me')).status, 200);
});

test('without a Supabase project every protected route is a 503 and nothing is asked', async () => {
  const { app, lookups, listChecks } = harness({ configured: false });
  for (const [method, path] of [
    ['GET', '/api/me'],
    ['GET', '/api/platforms'],
    ['GET', '/api/topics'],
    ['POST', '/api/topics/approve'],
  ]) {
    const res = await app.fetch(new Request(`http://localhost${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}` } }));
    assert.equal(res.status, 503, `${method} ${path}`);
    assert.deepEqual(await res.json(), { error: SIGN_IN_NOT_CONFIGURED_ERROR });
  }
  assert.deepEqual([lookups, listChecks], [[], []]);
});

test('when Supabase cannot answer the request is refused with a 503, never let through', async () => {
  const { app, setUser, lines } = harness();
  setUser(new Error('Supabase Auth could not be reached: connect ECONNREFUSED'));
  const reply = await get(app, '/api/me');
  assert.deepEqual(reply, { status: 503, body: { error: SIGN_IN_CHECK_FAILED_ERROR } });
  assert.equal(lines[0].fields.reason, 'check_failed');
  assert.match(String(lines[0].fields.error), /ECONNREFUSED/);
});

test('when the allow-list cannot be read the request is refused with a 503 and logged by user id', async () => {
  const { app, lines } = harness({ allowListFails: true });
  const reply = await get(app, '/api/me');
  assert.deepEqual(reply, { status: 503, body: { error: SIGN_IN_CHECK_FAILED_ERROR } });
  assert.equal(lines.length, 1);
  assert.equal(lines[0].fields.reason, 'check_failed');
  assert.equal(lines[0].fields.supabase_user_id, OPERATOR.id);
  assert.match(String(lines[0].fields.error), /connection terminated/);
  assert.doesNotMatch(JSON.stringify(lines), new RegExp(`${EMAIL}|${TOKEN}`, 'i'));
});

test('GET /api/health answers without a token and never asks Supabase or the allow-list', async () => {
  for (const configured of [true, false]) {
    const { app, lookups, listChecks, lines } = harness({ configured });
    const res = await app.fetch(new Request('http://localhost/api/health'));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.deepEqual([lookups, listChecks, lines], [[], [], []]);
  }
});
