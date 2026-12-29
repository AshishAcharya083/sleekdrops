// The admin portal's page as the agent serves it: the deploy values the panel
// reads are written into it at request time, escaped, never cached, and
// nothing secret rides along.
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { call, TEST_OPERATOR_AUTH } from './testClient.js';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';

process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_service-role-key-never-in-the-page';
process.env.DEVTEAM_ANALYTICS_SERVER_KEY = 'dts_server-key-never-in-the-page';
process.env.DEVTEAM_FEEDBACK_IDENTITY_SECRET = 'feedback-secret-never-in-the-page';
process.env.DEVTEAM_ANALYTICS_INGEST_KEY = 'dtp_browser-ingest-key';
process.env.DEVTEAM_ANALYTICS_HOST = 'https://ingest.example.test/';
process.env.DEVTEAM_RELEASE_VERSION = 'v1.4.0';
process.env.DEVTEAM_COMMIT_SHA = COMMIT;
process.env.DEVTEAM_FLAGS_HOST = 'https://flags.example.test/';
process.env.SUPABASE_URL = 'https://project.supabase.example.test/';
process.env.SUPABASE_PUBLISHABLE_KEY = ' sb_publishable_browser-key ';

const { config } = await import('../config.js');
const { createApp, UNKNOWN_API_ROUTE_ERROR } = await import('./server.js');
const { fixturePlatform } = await import('../platform/testPlatform.js');
const { SIGN_IN_REQUIRED_ERROR } = await import('../lib/operatorAccess.js');
const { injectPanelEnv } = await import('./panelHtml.js');
type PanelEnv = import('./panelHtml.js').PanelEnv;

/** The head of a Vite-built index.html: its module script loads after parsing. */
const BUILT_INDEX = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Hulaki</title>
    <script type="module" crossorigin src="/assets/index-abc123.js"></script>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

const adminDist = mkdtempSync(join(tmpdir(), 'admin-dist-'));
writeFileSync(join(adminDist, 'index.html'), BUILT_INDEX);
const app = createApp({
  adminDist,
  operatorAuth: TEST_OPERATOR_AUTH,
  loadPlatform: async (id) => fixturePlatform(id),
});

/** What a browser running the page's inline scripts would find on window.__DEVTEAM_ENV__. */
function envSeenByBrowser(html: string): unknown {
  const window: { __DEVTEAM_ENV__?: unknown } = {};
  for (const [, body] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) runInNewContext(body, { window });
  // Copied out of the script's realm, whose Object prototype is its own.
  return JSON.parse(JSON.stringify(window.__DEVTEAM_ENV__ ?? null));
}

test('the panel page carries the environment the panel reads, and is never cached', async () => {
  for (const path of ['/', '/pipeline/some-run']) {
    const res = await app.fetch(new Request(`http://localhost${path}`));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.match(res.headers.get('Content-Type') ?? '', /^text\/html/);
    const html = await res.text();
    assert.deepEqual(envSeenByBrowser(html), {
      DEVTEAM_ANALYTICS_INGEST_KEY: 'dtp_browser-ingest-key',
      DEVTEAM_ANALYTICS_HOST: 'https://ingest.example.test',
      DEVTEAM_RELEASE_VERSION: 'v1.4.0',
      DEVTEAM_COMMIT_SHA: COMMIT,
      DEVTEAM_FLAGS_HOST: 'https://flags.example.test',
      SUPABASE_URL: 'https://project.supabase.example.test',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_browser-key',
    });
    // Set before the panel's own script.
    assert.ok(html.indexOf('__DEVTEAM_ENV__') < html.indexOf('/assets/index-abc123.js'));
  }
});

// A panel tab loaded from an earlier release can call a route a deploy has
// since renamed or removed; it needs a JSON refusal it can show, not this page.
test('an API path no route answers is a JSON 404, whatever the method, never the panel page', async () => {
  for (const method of ['GET', 'POST', 'DELETE']) {
    const reply = await call(app, 'sleekdrops', '/api/no-such-route', { method });
    assert.equal(reply.status, 404, method);
    assert.deepEqual(reply.body, { error: UNKNOWN_API_ROUTE_ERROR }, method);
  }
});

test('an API path no route answers still asks a caller with no session to sign in', async () => {
  const res = await app.fetch(new Request('http://localhost/api/no-such-route', { headers: { 'X-Platform': 'sleekdrops' } }));
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: SIGN_IN_REQUIRED_ERROR });
});

test('the panel page never carries the server key, the feedback identity secret or the Supabase service-role key', async () => {
  const html = await (await app.fetch(new Request('http://localhost/'))).text();
  for (const secret of [config.telemetry.serverKey, config.adminPortal.feedbackIdentitySecret, config.supabase.serviceRoleKey]) {
    assert.notEqual(secret, '');
    assert.ok(!html.includes(secret), 'a secret reached the panel page');
  }
});

test('a value cannot break out of the script it is written into', () => {
  const hostile: PanelEnv = {
    DEVTEAM_ANALYTICS_INGEST_KEY: '</script><script>alert(1)</script>',
    DEVTEAM_ANALYTICS_HOST: '<!-- <script>',
    DEVTEAM_RELEASE_VERSION: 'v1 & "quoted" \u2028\u2029',
    DEVTEAM_COMMIT_SHA: '',
    DEVTEAM_FLAGS_HOST: '',
    SUPABASE_URL: '',
    SUPABASE_PUBLISHABLE_KEY: '',
  };
  const html = injectPanelEnv(BUILT_INDEX, hostile);
  const injected = /<script>window\.__DEVTEAM_ENV__=([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  assert.doesNotMatch(injected, /<|>|&|\u2028|\u2029/);
  assert.deepEqual(envSeenByBrowser(html), hostile);
});

test('unset values reach the panel as empty strings', () => {
  const empty: PanelEnv = {
    DEVTEAM_ANALYTICS_INGEST_KEY: '',
    DEVTEAM_ANALYTICS_HOST: '',
    DEVTEAM_RELEASE_VERSION: '',
    DEVTEAM_COMMIT_SHA: '',
    DEVTEAM_FLAGS_HOST: '',
    SUPABASE_URL: '',
    SUPABASE_PUBLISHABLE_KEY: '',
  };
  assert.deepEqual(envSeenByBrowser(injectPanelEnv(BUILT_INDEX, empty)), empty);
});
