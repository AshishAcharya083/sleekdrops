// Continue with Facebook through the admin API the panel calls: the routes,
// the sign-in rows on a real database, and the Graph calls of the real sign-in
// and adapter stubbed at fetch. What it proves is what the panel cannot check
// for itself - that a state works once, for one site, for ten minutes; that a
// code becomes Page tokens that land where a pasted token does; and that no
// reply or log line ever carries one.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { captureConsole } from '../lib/captureConsole.js';
import { poolSkip } from '../db/testProbe.js';
import { call, TEST_OPERATOR_AUTH } from '../api/testClient.js';
import { debugToken, graphError, mockGraph, type Reply, type RecordedCall } from './providers/facebookGraphFake.js';

const { pool, q } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { checkConstraintValues } = await import('../db/testFixtures.js');
const { createApp } = await import('../api/server.js');
const { loadPlatform } = await import('../platform/registry.js');
const { registerProvider } = await import('./providers.js');
const { removeCredential, resolveCredential } = await import('./channels.js');
const { createFacebookProvider, createMetaSignInGraph, FACEBOOK_PROVIDER } = await import('./providers/facebook.js');
const {
  declinedScopesMessage,
  META_CALLBACK_PATH,
  META_SIGN_IN_SCOPES,
  metaAppMissingMessage,
  SIGN_IN_CANDIDATE_ERROR,
  SIGN_IN_GONE_ERROR,
  SIGN_IN_IDENTITY_PROVIDERS,
  SIGN_IN_TTL_SECONDS,
} = await import('./metaSignIn.js');

const skip = await poolSkip(pool);
const reachable = skip === false;
if (reachable) await migrate();

const SITE = 'sleekdrops';
const OTHER_SITE = `other-${randomUUID().slice(0, 8)}`;
const ORIGIN = 'https://admin.example.com';
const APP = { appId: '1029384756', appSecret: 'app-secret-5d1e0c7b9a', graphVersion: 'v21.0' };

const CODE = `code-${randomUUID()}`;
const SHORT_USER_TOKEN = `EAAshort-user-${randomUUID()}`;
const LONG_USER_TOKEN = `EAAlong-user-${randomUUID()}`;

/** Pages of this file's own, so no other suite's channels collide with them. */
function page(name: string, canPost = true) {
  const id = `9${randomUUID().replace(/\D/g, '').slice(0, 13)}`;
  return { id, name, token: `EAApage-${id}-${randomUUID()}`, canPost };
}
const NEWS = page('Sleek Drops News');
const DEALS = page('Sleek Drops Deals');
const VIEWER = page('Sleek Drops Archive', false);
const PAGES = [NEWS, DEALS, VIEWER];

/** Every secret the flow handles; none may reach a reply or a log line. */
const SECRETS = [CODE, SHORT_USER_TOKEN, LONG_USER_TOKEN, APP.appSecret, ...PAGES.map((p) => p.token)];

let grantedScopes: string[] = [...META_SIGN_IN_SCOPES];

/** Meta as the sign-in and the adapter see it: the code exchange, the permission check, the Pages. */
function metaRoute(request: RecordedCall): Reply {
  const key = `${request.method} ${request.path}`;
  if (key === 'POST oauth/access_token') {
    if (request.params.code === CODE) return { body: { access_token: SHORT_USER_TOKEN } };
    if (request.params.fb_exchange_token === SHORT_USER_TOKEN) return { body: { access_token: LONG_USER_TOKEN } };
    return graphError('This authorization code has been used.', 100);
  }
  if (key === 'GET me/permissions' && request.authorization === `Bearer ${LONG_USER_TOKEN}`) {
    return {
      body: {
        data: META_SIGN_IN_SCOPES.map((permission) => ({
          permission,
          status: grantedScopes.includes(permission) ? 'granted' : 'declined',
        })),
      },
    };
  }
  if (key === 'GET debug_token') return debugToken()[1](request);
  if (key === 'GET me/accounts') {
    return {
      body: {
        data: PAGES.map((p) => ({
          id: p.id,
          name: p.name,
          access_token: p.token,
          tasks: p.canPost ? ['ANALYZE', 'ADVERTISE', 'MODERATE', 'CREATE_CONTENT', 'MANAGE'] : ['ANALYZE'],
        })),
      },
    };
  }
  if (key === 'GET me') {
    const owner = PAGES.find((p) => request.authorization === `Bearer ${p.token}`);
    if (owner) return { body: { id: owner.id, name: owner.name, category: 'Shopping & retail' } };
  }
  return graphError(`no stub for ${key}`, 803, 404);
}

const graph = mockGraph([[/.*/, metaRoute]]);
registerProvider(createFacebookProvider({ fetch: graph.fetch }));
const metaSignIn = { app: APP, graph: createMetaSignInGraph({ fetch: graph.fetch }) };
const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH, metaSignIn });
const otherSiteApp = createApp({
  operatorAuth: TEST_OPERATOR_AUTH,
  metaSignIn,
  loadPlatform: async () => ({ ...(await loadPlatform(SITE)), id: OTHER_SITE }),
});
const unconfiguredApp = createApp({ operatorAuth: TEST_OPERATOR_AUTH, metaSignIn: { ...metaSignIn, app: { ...APP, appId: ' ', appSecret: '' } } });

const signIns: string[] = [];

after(async () => {
  if (reachable) {
    const connected = await q<{ token_ref: string }>(
      'DELETE FROM channel_connections WHERE provider = $1 AND external_account_id = ANY($2) RETURNING token_ref',
      [FACEBOOK_PROVIDER, PAGES.map((p) => p.id)],
    );
    for (const { token_ref } of connected) await removeCredential(SITE, token_ref);
    await q('DELETE FROM channel_sign_ins WHERE id = ANY($1)', [signIns]);
  }
  await pool.end();
});

interface StatusReply {
  meta_sign_in: { available: boolean; missing: string[]; redirectUri: string };
}
interface StartReply {
  sign_in: { id: string; authorizeUrl: string; expiresAt: string };
}
interface Candidate {
  id: string;
  provider: string;
  externalAccountId: string;
  displayName: string;
  canPost: boolean;
  channel: { id: string; status: string; tokenTier: string } | null;
}
interface ExchangeReply {
  sign_in: { id: string; expiresAt: string; candidates: Candidate[] };
}
interface ConnectReply {
  sign_in: {
    id: string;
    channels: Array<{ id: string; externalAccountId: string; status: string; tokenRef: string; credential: { source: string | null } }>;
    failures: Array<{ id: string; displayName: string; error: string }>;
  };
}
interface ErrorReply {
  error: string;
}

function assertNoSecret(text: string): void {
  for (const secret of SECRETS) assert.ok(!text.includes(secret), `a secret reached the output: ${text.slice(0, 200)}`);
}

async function start(): Promise<StartReply['sign_in']> {
  const res = await call<StartReply>(app, SITE, '/api/distribution/meta/sign-ins', { method: 'POST', body: { origin: ORIGIN } });
  assert.equal(res.status, 201);
  signIns.push(res.body.sign_in.id);
  return res.body.sign_in;
}

function stateOf(signIn: StartReply['sign_in']): string {
  return new URL(signIn.authorizeUrl).searchParams.get('state') ?? '';
}

function exchange(target: typeof app, state: string, code = CODE) {
  return call<ExchangeReply & ErrorReply>(target, SITE, '/api/distribution/meta/sign-ins/exchange', {
    method: 'POST',
    body: { code, state },
  });
}

function connect(signInId: string, candidateIds: string[]) {
  return call<ConnectReply & ErrorReply>(app, SITE, `/api/distribution/meta/sign-ins/${signInId}/connect`, {
    method: 'POST',
    body: { candidateIds },
  });
}

const candidateOf = (p: { id: string }): string => `${FACEBOOK_PROVIDER}:${p.id}`;

async function signInRow(id: string): Promise<{ candidates: unknown } | undefined> {
  const [row] = await q<{ candidates: unknown }>('SELECT candidates FROM channel_sign_ins WHERE id = $1', [id]);
  return row;
}

test('the database allows exactly the identity providers the agent knows', { skip }, async () => {
  assert.deepEqual(
    await checkConstraintValues('channel_sign_ins', 'channel_sign_ins_identity_provider_check'),
    [...SIGN_IN_IDENTITY_PROVIDERS],
  );
});

test('the status names the missing app settings and the redirect address, never the secret', { skip }, async () => {
  const missing = await call<StatusReply>(unconfiguredApp, SITE, `/api/distribution/meta?origin=${encodeURIComponent(ORIGIN)}`);
  assert.equal(missing.status, 200);
  assert.deepEqual(missing.body.meta_sign_in, {
    available: false,
    missing: ['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET'],
    redirectUri: `${ORIGIN}${META_CALLBACK_PATH}`,
  });

  // The admin reads its callback at this literal path (apps/admin/src/channels.ts pins the same).
  assert.equal(missing.body.meta_sign_in.redirectUri, 'https://admin.example.com/channels/meta-callback');

  const ready = await call<StatusReply>(app, SITE, `/api/distribution/meta?origin=${encodeURIComponent(ORIGIN)}`);
  assert.deepEqual(ready.body.meta_sign_in, { available: true, missing: [], redirectUri: `${ORIGIN}${META_CALLBACK_PATH}` });
  assertNoSecret(JSON.stringify(ready.body));

  const notAnOrigin = await call<ErrorReply>(app, SITE, `/api/distribution/meta?origin=${encodeURIComponent(`${ORIGIN}/path`)}`);
  assert.equal(notAnOrigin.status, 400);
  assert.match(notAnOrigin.body.error, /^origin: /);
});

test('a sign-in cannot start without the app settings, and says which are missing', { skip }, async () => {
  const res = await call<ErrorReply>(unconfiguredApp, SITE, '/api/distribution/meta/sign-ins', {
    method: 'POST',
    body: { origin: ORIGIN },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, metaAppMissingMessage(['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET']));
});

test('a started sign-in sends the operator to Meta and expires ten minutes later on the database clock', { skip }, async () => {
  const signIn = await start();
  const url = new URL(signIn.authorizeUrl);
  assert.equal(`${url.origin}${url.pathname}`, `https://www.facebook.com/${APP.graphVersion}/dialog/oauth`);
  assert.equal(url.searchParams.get('client_id'), APP.appId);
  assert.equal(url.searchParams.get('redirect_uri'), `${ORIGIN}${META_CALLBACK_PATH}`);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.deepEqual(url.searchParams.get('scope')?.split(','), [...META_SIGN_IN_SCOPES]);
  assert.ok(stateOf(signIn).length >= 32);
  assertNoSecret(signIn.authorizeUrl);

  const [row] = await q<{ platform_id: string; redirect_uri: string; lifetime_seconds: number }>(
    `SELECT platform_id, redirect_uri, extract(epoch FROM expires_at - created_at)::int AS lifetime_seconds
       FROM channel_sign_ins WHERE id = $1`,
    [signIn.id],
  );
  assert.deepEqual(row, { platform_id: SITE, redirect_uri: `${ORIGIN}${META_CALLBACK_PATH}`, lifetime_seconds: SIGN_IN_TTL_SECONDS });
});

test('a state is refused for another site, and still works for its own', { skip }, async () => {
  const signIn = await start();
  const elsewhere = await exchange(otherSiteApp, stateOf(signIn));
  assert.equal(elsewhere.status, 409);
  assert.equal(elsewhere.body.error, SIGN_IN_GONE_ERROR);

  const own = await exchange(app, stateOf(signIn));
  assert.equal(own.status, 200);
});

test('an expired state is refused, and the next sign-in purges it', { skip }, async () => {
  const signIn = await start();
  await q(
    `UPDATE channel_sign_ins SET created_at = now() - make_interval(secs => $2), expires_at = now() - make_interval(secs => 1)
      WHERE id = $1`,
    [signIn.id, SIGN_IN_TTL_SECONDS + 1],
  );
  const res = await exchange(app, stateOf(signIn));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, SIGN_IN_GONE_ERROR);

  await start();
  assert.equal(await signInRow(signIn.id), undefined);
});

test('an unknown state is refused', { skip }, async () => {
  const res = await exchange(app, 'not-a-state-anyone-issued');
  assert.equal(res.status, 409);
  assert.equal(res.body.error, SIGN_IN_GONE_ERROR);
});

test('the code becomes Page candidates kept on the agent, listed without a token, and the state works once', { skip }, async () => {
  const signIn = await start();
  const firstCall = graph.calls.length;
  const output = captureConsole(['log', 'warn', 'error']);
  let res: Awaited<ReturnType<typeof exchange>>;
  let replay: Awaited<ReturnType<typeof exchange>>;
  try {
    res = await exchange(app, stateOf(signIn));
    replay = await exchange(app, stateOf(signIn));
  } finally {
    output.restore();
  }
  assert.equal(res.status, 200);
  assert.equal(res.body.sign_in.id, signIn.id);
  assert.deepEqual(
    res.body.sign_in.candidates.map(({ id, externalAccountId, displayName, canPost, channel }) => ({
      id,
      externalAccountId,
      displayName,
      canPost,
      channel,
    })),
    PAGES.map((p) => ({ id: candidateOf(p), externalAccountId: p.id, displayName: p.name, canPost: p.canPost, channel: null })),
  );
  assertNoSecret(JSON.stringify(res.body));
  assertNoSecret(output.lines.join('\n'));

  // The code exchange is a POST and the user token a bearer header: neither
  // the code, the app secret nor the user token is ever part of a URL.
  for (const request of graph.calls.slice(firstCall)) assertNoSecret(request.url);

  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, SIGN_IN_GONE_ERROR);

  const stored = (await signInRow(signIn.id))?.candidates as Array<{ token: string }>;
  assert.deepEqual(
    stored.map((candidate) => candidate.token),
    PAGES.map((p) => p.token),
  );
});

test('a sign-in missing a permission says which one and connects nothing', { skip }, async () => {
  grantedScopes = META_SIGN_IN_SCOPES.filter((scope) => scope !== 'pages_manage_engagement');
  try {
    const signIn = await start();
    const res = await exchange(app, stateOf(signIn));
    assert.equal(res.status, 400);
    assert.equal(res.body.error, declinedScopesMessage(['pages_manage_engagement']));
    assert.equal(await signInRow(signIn.id), undefined);
  } finally {
    grantedScopes = [...META_SIGN_IN_SCOPES];
  }
  const [{ count }] = await q<{ count: number }>(
    'SELECT count(*)::int AS count FROM channel_connections WHERE external_account_id = ANY($1)',
    [PAGES.map((p) => p.id)],
  );
  assert.equal(count, 0);
});

test('a code Meta refuses is reported without the code or the app secret', { skip }, async () => {
  const signIn = await start();
  const res = await exchange(app, stateOf(signIn), `${CODE}-used`);
  assert.equal(res.status, 400);
  assert.match(res.body.error, /This authorization code has been used/);
  assertNoSecret(res.body.error);
});

test('ticked Pages connect with their Page token stored as a pasted one is, and the sign-in is gone', { skip }, async () => {
  const signIn = await start();
  assert.equal((await exchange(app, stateOf(signIn))).status, 200);

  const output = captureConsole(['log', 'warn', 'error']);
  let res: Awaited<ReturnType<typeof connect>>;
  try {
    res = await connect(signIn.id, [candidateOf(NEWS)]);
  } finally {
    output.restore();
  }
  assert.equal(res.status, 200);
  assert.equal(res.body.sign_in.id, signIn.id);
  assert.deepEqual(res.body.sign_in.failures, []);
  const [channel] = res.body.sign_in.channels;
  assert.equal(res.body.sign_in.channels.length, 1);
  assert.equal(channel.externalAccountId, NEWS.id);
  assert.equal(channel.status, 'active');
  assert.equal(channel.credential.source, 'panel');
  assert.equal(await resolveCredential(SITE, channel.tokenRef, FACEBOOK_PROVIDER), NEWS.token);
  assertNoSecret(JSON.stringify(res.body));
  assertNoSecret(output.lines.join('\n'));

  assert.equal(await signInRow(signIn.id), undefined);
  const again = await connect(signIn.id, [candidateOf(DEALS)]);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, SIGN_IN_GONE_ERROR);
});

test('a Page the person cannot post to, or one the sign-in did not list, is refused before anything connects', { skip }, async () => {
  const signIn = await start();
  assert.equal((await exchange(app, stateOf(signIn))).status, 200);

  for (const ids of [[candidateOf(VIEWER)], [candidateOf({ id: '123' })]]) {
    const res = await connect(signIn.id, ids);
    assert.equal(res.status, 400);
    assert.equal(res.body.error, SIGN_IN_CANDIDATE_ERROR);
  }
  assert.ok(await signInRow(signIn.id), 'a refused choice leaves the sign-in to choose again');
});

test('a channel Meta stopped accepting is reconnected through a sign-in, with its credential replaced', { skip }, async () => {
  const first = await start();
  assert.equal((await exchange(app, stateOf(first))).status, 200);
  const connected = await connect(first.id, [candidateOf(DEALS)]);
  const channelId = connected.body.sign_in.channels[0].id;
  const tokenRef = connected.body.sign_in.channels[0].tokenRef;
  await q(`UPDATE channel_connections SET status = 'needs_reauth' WHERE id = $1`, [channelId]);
  await q(
    `UPDATE settings SET value = value || jsonb_build_object($1::text, 'EAA-rejected-token')
      WHERE platform_id = $2 AND key = 'channel_credentials'`,
    [tokenRef, SITE],
  );

  const second = await start();
  const listed = await exchange(app, stateOf(second));
  assert.deepEqual(
    listed.body.sign_in.candidates.find((candidate) => candidate.id === candidateOf(DEALS))?.channel,
    { id: channelId, status: 'needs_reauth', tokenTier: 'ok' },
  );

  const reconnected = await connect(second.id, [candidateOf(DEALS)]);
  assert.equal(reconnected.status, 200);
  assert.equal(reconnected.body.sign_in.channels[0].id, channelId);
  assert.equal(reconnected.body.sign_in.channels[0].status, 'active');
  assert.equal(await resolveCredential(SITE, tokenRef, FACEBOOK_PROVIDER), DEALS.token);
});

test('a connected Page whose pasted token is running out takes the never-expiring token from a sign-in', { skip }, async () => {
  const first = await start();
  assert.equal((await exchange(app, stateOf(first))).status, 200);
  const channelId = (await connect(first.id, [candidateOf(NEWS)])).body.sign_in.channels[0].id;
  await q(`UPDATE channel_connections SET expires_at = now() + make_interval(days => 3) WHERE id = $1`, [channelId]);

  const second = await start();
  const listed = await exchange(app, stateOf(second));
  assert.deepEqual(
    listed.body.sign_in.candidates.find((candidate) => candidate.id === candidateOf(NEWS))?.channel,
    { id: channelId, status: 'active', tokenTier: 'warning' },
  );

  const replaced = await connect(second.id, [candidateOf(NEWS)]);
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.sign_in.channels[0].id, channelId);
  const [row] = await q<{ expires_at: string | null }>('SELECT expires_at FROM channel_connections WHERE id = $1', [channelId]);
  assert.equal(row?.expires_at, null);
});
