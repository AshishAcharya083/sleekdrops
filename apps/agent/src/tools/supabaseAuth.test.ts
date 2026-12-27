// The admin API's session check against Supabase Auth's GET /auth/v1/user,
// with the project faked through the client's fetch dep.
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpStatusError } from '../lib/httpStatusError.js';
import { fetchSupabaseUser } from './supabaseAuth.js';

const SETTINGS = { url: 'https://project.supabase.example.test', publishableKey: 'sb_publishable_test' };
const TOKEN = 'supabase-access-token-9b3d';

interface Asked {
  url: string;
  headers: Record<string, string>;
}

function project(status: number, body: unknown): { fetch: typeof fetch; asked: Asked[] } {
  const asked: Asked[] = [];
  return {
    asked,
    fetch: async (url, init) => {
      asked.push({ url: String(url), headers: init?.headers as Record<string, string> });
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    },
  };
}

test('the session is checked with the publishable key and the access token, and its user read back', async () => {
  const supabase = project(200, {
    id: 'user-1',
    email: 'Ashish@Example.test',
    email_confirmed_at: '2026-12-27T07:00:00Z',
    app_metadata: { provider: 'google', providers: ['google'] },
  });
  const user = await fetchSupabaseUser(SETTINGS, TOKEN, { fetch: supabase.fetch });
  assert.deepEqual(user, { id: 'user-1', email: 'Ashish@Example.test', emailConfirmed: true, provider: 'google' });
  assert.deepEqual(supabase.asked, [
    {
      url: 'https://project.supabase.example.test/auth/v1/user',
      headers: { apikey: 'sb_publishable_test', Authorization: `Bearer ${TOKEN}` },
    },
  ]);
});

test('a user with no confirmed email or provider reads as unconfirmed with none', async () => {
  const supabase = project(200, { id: 'user-2', email: null, email_confirmed_at: null });
  assert.deepEqual(await fetchSupabaseUser(SETTINGS, TOKEN, { fetch: supabase.fetch }), {
    id: 'user-2',
    email: '',
    emailConfirmed: false,
    provider: '',
  });
});

test('a token Supabase refuses - expired, malformed or from a signed-out session - has no user', async () => {
  for (const status of [401, 403]) {
    const supabase = project(status, { code: 'session_not_found', msg: 'Session from session_id claim in JWT does not exist' });
    assert.equal(await fetchSupabaseUser(SETTINGS, TOKEN, { fetch: supabase.fetch }), null, String(status));
  }
});

test('an outage or a reply without a user throws, naming Supabase Auth', async () => {
  await assert.rejects(
    fetchSupabaseUser(SETTINGS, TOKEN, { fetch: project(502, 'bad gateway').fetch }),
    (err: unknown) => err instanceof HttpStatusError && err.status === 502 && /^Supabase Auth user lookup failed \(HTTP 502\)/.test(err.message),
  );
  await assert.rejects(fetchSupabaseUser(SETTINGS, TOKEN, { fetch: project(200, { email: 'x' }).fetch }), /Supabase Auth user lookup answered without a user/);
  await assert.rejects(
    fetchSupabaseUser(SETTINGS, TOKEN, {
      fetch: async () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
      },
    }),
    /Supabase Auth could not be reached: connect ECONNREFUSED/,
  );
});
