/**
 * The site middleware, driven the way Cloudflare drives it: a real `Request`, a
 * `context.env` holding the Pages `ASSETS` binding, a `next()` that stands in
 * for the rest of the platform (the asset server, and the /go Function), and a
 * `waitUntil` that keeps the background telemetry delivery alive.
 *
 * `functions/_middleware.js` is wiring only - it hands the generated analytics
 * config to `handleCanonicalRequest` - and that config is gitignored, so the
 * handler is driven here with configs shaped like the generator's output.
 *
 * What is actually being asserted here is the absence of a redirect. The site
 * used to serve a permanent 308 from /blog/<slug> to /blog/<slug>/ and now
 * serves the exact opposite one, so any client still holding the old direction
 * has a closed loop with no 200 in it - ERR_TOO_MANY_REDIRECTS, until Chrome
 * drops the poisoned entry. A redirect of any status on either leg keeps that
 * loop closed; only a 200 breaks it for a visitor who cannot be asked to clear
 * their cache. So the first assertion of almost every test below is `200`, and
 * the second is that nothing else on the site changed shape.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  CANONICAL_SERVICE_NAME,
  canonicalPathFor,
  handleCanonicalRequest,
} from '../../functions/_lib/canonical.mjs';
import { APP_SOURCE } from './analytics.ts';
import { functionAnalyticsConfig, type FunctionAnalyticsConfig } from './function-analytics-config.ts';
import { analyticsIngestFake, ingestAnswer, type IngestFake } from './service-fakes.ts';

const ORIGIN = 'https://sleekdrops.com';
const ARTICLE_HTML = '<!doctype html><title>Repro</title>';

const SECURITY_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000',
};

/** The Pages asset server: the files this build wrote, served as it serves them. */
function openAssets(files: Record<string, string> = { '/blog/repro': ARTICLE_HTML }) {
  const requests: Request[] = [];
  return {
    requests,
    get paths() {
      return requests.map((request) => new URL(request.url).pathname);
    },
    binding: {
      fetch(request: Request) {
        requests.push(request);
        const body = files[new URL(request.url).pathname];
        return Promise.resolve(
          body === undefined
            ? new Response('not found', { status: 404, headers: SECURITY_HEADERS })
            : new Response(body, { status: 200, headers: SECURITY_HEADERS }),
        );
      },
    },
  };
}

/** A context the way Pages builds one, with a `next()` that records being reached. */
function contextFor(url: string, init: RequestInit = {}) {
  const assets = openAssets();
  const passed: true[] = [];
  const background: Promise<unknown>[] = [];
  return {
    assets,
    background,
    get passedThrough() {
      return passed.length > 0;
    },
    context: {
      request: new Request(`${ORIGIN}${url}`, init),
      env: { ASSETS: assets.binding },
      next: () => {
        passed.push(true);
        return new Response('from the platform', { status: 200 });
      },
      waitUntil: (promise: Promise<unknown>) => {
        background.push(promise);
      },
    },
  };
}

type Probe = ReturnType<typeof contextFor>;

const COMMIT = '0123456789abcdef0123456789abcdef01234567';

/** The analytics config the develop build generates. */
const DEVELOP = functionAnalyticsConfig({
  PUBLIC_SITE_ENV: 'preview',
  PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: 'dtp_test',
  PUBLIC_DEVTEAM_ANALYTICS_HOST: 'https://ingest.test',
  PUBLIC_DEVTEAM_RELEASE_VERSION: 'v1.4.0',
  PUBLIC_DEVTEAM_COMMIT_SHA: COMMIT,
});

/** The analytics config the production build generates, whatever it is handed. */
const PRODUCTION = functionAnalyticsConfig({
  PUBLIC_SITE_ENV: 'production',
  PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: 'dtp_test',
  PUBLIC_DEVTEAM_ANALYTICS_HOST: 'https://ingest.test',
});

/** Run the canonical handler on one request, on the production config unless given another. */
function serve(
  context: Probe['context'],
  config: FunctionAnalyticsConfig = PRODUCTION,
  ingest: IngestFake = analyticsIngestFake(),
): Promise<Response> {
  return Promise.resolve(handleCanonicalRequest(context, config, { fetch: ingest.fetch }));
}

/** Serve one request on the develop config and wait for its telemetry. */
async function servedOnDevelop(probe: Probe, ingest = analyticsIngestFake()) {
  const response = await serve(probe.context, DEVELOP, ingest);
  await Promise.all(probe.background);
  return { response, ingest };
}

/** An ASSETS binding that answers every request with this status. */
function assetsAnswering(status: number) {
  return { fetch: () => Promise.resolve(new Response(null, { status, headers: { location: '/elsewhere' } })) };
}

const TRACE_ID_SHAPE = /^[0-9a-f]{32}$/;

test('a trailing-slash URL is served the canonical asset, not a redirect', async () => {
  const probe = contextFor('/blog/repro/');
  const response = await serve(probe.context);

  // The whole fix: no 3xx anywhere on this leg, so a client holding the old
  // permanent redirect to here finds a page instead of another hop.
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('location'), null);
  assert.equal(await response.text(), ARTICLE_HTML);
  assert.deepEqual(probe.assets.paths, ['/blog/repro'], 'the slash-less asset is what must be fetched');
  assert.equal(probe.passedThrough, false, 'the platform would have redirected this one');
});

test('the response carries the asset\'s own headers, _headers policy included', async () => {
  const probe = contextFor('/blog/repro/');
  const response = await serve(probe.context);

  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(response.headers.get(name), value, `${name} must survive the middleware`);
  }
});

test('a missing page keeps its 404 rather than becoming a 200', async () => {
  const probe = contextFor('/blog/gone/');
  const response = await serve(probe.context);

  assert.equal(response.status, 404);
});

test('a HEAD request is served the same way', async () => {
  const probe = contextFor('/blog/repro/', { method: 'HEAD' });
  const response = await serve(probe.context);

  assert.equal(response.status, 200);
  assert.deepEqual(probe.assets.paths, ['/blog/repro']);
  assert.equal(probe.assets.requests[0].method, 'HEAD', 'the asset is asked for the same way');
});

test('the query string rides along to the asset', async () => {
  const probe = contextFor('/blog/repro/?utm_source=news');
  await serve(probe.context);

  assert.equal(probe.assets.requests[0].url, `${ORIGIN}/blog/repro?utm_source=news`);
});

test('a canonical, slash-less URL is passed through untouched', async () => {
  const probe = contextFor('/blog/repro');
  const response = await serve(probe.context);

  assert.equal(probe.passedThrough, true);
  assert.equal(await response.text(), 'from the platform');
  assert.deepEqual(probe.assets.paths, [], 'the platform already serves this one directly');
});

test('/go/* is passed through untouched, in both URL forms', async () => {
  for (const path of ['/go/ninja-blast', '/go/ninja-blast/', '/go/']) {
    const probe = contextFor(path);
    await serve(probe.context);

    assert.equal(probe.passedThrough, true, `${path} belongs to the affiliate Function`);
    assert.deepEqual(probe.assets.paths, [], `${path} must not be answered from static assets`);
  }
});

test('the site root is passed through untouched', async () => {
  // The one trailing slash that is not a duplicate of anything.
  const probe = contextFor('/');
  await serve(probe.context);

  assert.equal(probe.passedThrough, true);
  assert.deepEqual(probe.assets.paths, []);
});

test('a non-GET request is passed through untouched', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const probe = contextFor('/blog/repro/', { method });
    await serve(probe.context);

    assert.equal(probe.passedThrough, true, `${method} is not an asset request`);
    assert.deepEqual(probe.assets.paths, [], `${method} must not be answered with a page`);
  }
});

test('a broken ASSETS binding degrades to the platform, not to a 500', async () => {
  // Middleware runs on every route, so the failure mode of this one file is the
  // whole site. The old redirect is bad; a 500 on every page is worse.
  const probe = contextFor('/blog/repro/');
  probe.context.env.ASSETS = {
    fetch: () => Promise.reject(new Error('binding unavailable')),
  };

  const response = await serve(probe.context);

  assert.equal(response.status, 200);
  assert.equal(probe.passedThrough, true);
});

test('a missing ASSETS binding does the same', async () => {
  const probe = contextFor('/blog/repro/');
  probe.context.env = {} as typeof probe.context.env;

  await serve(probe.context);

  assert.equal(probe.passedThrough, true);
});

test('a served slash form logs one info line with its path, method and status', async () => {
  const probe = contextFor('/blog/repro/?utm_source=news&email=a@b.test');
  const { response, ingest } = await servedOnDevelop(probe);

  assert.equal(response.status, 200);
  assert.equal(ingest.logs.length, 1);
  const [line] = ingest.logs;
  assert.equal(line.severity, 'info');
  assert.deepEqual(line.attributes, { path: '/blog/repro/', method: 'GET', status: 200, app_source: APP_SOURCE });
  assert.match(line.trace_id ?? '', TRACE_ID_SHAPE);
  assert.deepEqual(ingest.events, [], 'the middleware sends log lines only');
});

test('the line is filed under the middleware and names the release', async () => {
  const { ingest } = await servedOnDevelop(contextFor('/blog/repro/'));

  assert.equal(CANONICAL_SERVICE_NAME, 'sleekdrops-web-canonical');
  assert.deepEqual(ingest.logBatches[0].resource, {
    service_name: CANONICAL_SERVICE_NAME,
    app_version: 'v1.4.0',
    commit_sha: COMMIT,
  });
});

test('each request gets a trace id of its own', async () => {
  const first = await servedOnDevelop(contextFor('/blog/repro/'));
  const second = await servedOnDevelop(contextFor('/blog/repro/'));

  assert.notEqual(first.ingest.logs[0].trace_id, second.ingest.logs[0].trace_id);
});

test('a missing page logs a warning, a redirect from the asset server info, a 5xx an error', async () => {
  const cases: [number, string][] = [
    [404, 'warn'],
    [410, 'warn'],
    [301, 'info'],
    [308, 'info'],
    [204, 'info'],
    [500, 'error'],
    [503, 'error'],
  ];
  for (const [status, severity] of cases) {
    const probe = contextFor('/blog/repro/');
    probe.context.env.ASSETS = assetsAnswering(status);
    const { response, ingest } = await servedOnDevelop(probe);

    assert.equal(response.status, status, `${status} is passed on unchanged`);
    assert.equal(ingest.logs.length, 1);
    assert.equal(ingest.logs[0].severity, severity, `${status} logs at ${severity}`);
    assert.equal(ingest.logs[0].attributes?.status, status);
  }
});

test('a failed asset lookup falls back to the platform and logs an error', async () => {
  const probe = contextFor('/blog/repro/?q=secret');
  probe.context.env.ASSETS = {
    fetch: () => Promise.reject(new TypeError(`fetch failed for ${ORIGIN}/blog/repro?q=secret`)),
  };
  const { response, ingest } = await servedOnDevelop(probe);

  assert.equal(await response.text(), 'from the platform');
  assert.equal(ingest.logs.length, 1);
  assert.equal(ingest.logs[0].severity, 'error');
  assert.deepEqual(ingest.logs[0].attributes, { path: '/blog/repro/', method: 'GET', app_source: APP_SOURCE });
  assert.equal(JSON.stringify(ingest.logs).includes('secret'), false, 'the error message can quote the query string');
});

test('a missing asset binding falls back to the platform and logs an error', async () => {
  const probe = contextFor('/blog/repro/');
  probe.context.env = {} as typeof probe.context.env;
  const { response, ingest } = await servedOnDevelop(probe);

  assert.equal(probe.passedThrough, true);
  assert.equal(await response.text(), 'from the platform');
  assert.equal(ingest.logs.length, 1);
  assert.equal(ingest.logs[0].severity, 'error');
  assert.match(ingest.logs[0].trace_id ?? '', TRACE_ID_SHAPE);
});

test('requests passed straight to the platform log nothing', async () => {
  const passedThrough: [string, RequestInit?][] = [
    ['/blog/repro'],
    ['/'],
    ['/go/ninja-blast/'],
    ['/blog/repro/', { method: 'POST' }],
  ];
  for (const [path, init] of passedThrough) {
    const probe = contextFor(path, init);
    const { ingest } = await servedOnDevelop(probe);

    assert.equal(probe.passedThrough, true, `${path} is the platform's`);
    assert.deepEqual(probe.background, [], `${path} hands nothing to waitUntil`);
    assert.deepEqual(ingest.requests, [], `${path} sends nothing`);
  }
});

test('the line carries no visitor identity', async () => {
  const probe = contextFor('/blog/repro/?utm_source=news', {
    headers: { cookie: 'sd-consent=granted', 'user-agent': 'Mozilla/5.0 (a real browser)', 'cf-connecting-ip': '203.0.113.9' },
  });
  const { ingest } = await servedOnDevelop(probe);

  const wire = ingest.requests.map((request) => request.init?.body ?? '').join('\n');
  assert.ok(wire.includes('/blog/repro/'), 'the batch reached the ingest');
  ['sd-consent', 'Mozilla', '203.0.113.9', 'utm_source', ORIGIN].forEach((leak) => {
    assert.equal(wire.includes(leak), false, `${leak} must not reach the analytics platform`);
  });
});

test('a production build sends nothing and serves the page unchanged', async () => {
  const probe = contextFor('/blog/repro/');
  const ingest = analyticsIngestFake();
  const response = await serve(probe.context, PRODUCTION, ingest);
  await Promise.all(probe.background);

  assert.equal(response.status, 200);
  assert.equal(await response.text(), ARTICLE_HTML);
  assert.deepEqual(ingest.requests, []);
});

test('the page is returned before a slow ingest host answers, and unchanged by a failing one', async () => {
  const pending: ((answer: ReturnType<typeof ingestAnswer>) => void)[] = [];
  const slow = analyticsIngestFake({ respond: () => new Promise((resolve) => pending.push(resolve)) });
  const probe = contextFor('/blog/repro/');

  const response = await serve(probe.context, DEVELOP, slow);

  assert.equal(response.status, 200);
  assert.equal(await response.text(), ARTICLE_HTML);
  assert.equal(probe.background.length, 1, 'delivery is handed to waitUntil');
  assert.equal(pending.length, 1, 'the batch is still in flight');
  pending.forEach((answer) => answer(ingestAnswer(500)));
  await assert.doesNotReject(Promise.all(probe.background));

  const failing = contextFor('/blog/repro/');
  const unreachable = analyticsIngestFake({ respond: () => Promise.reject(new Error('ingest host unreachable')) });
  const served = await serve(failing.context, DEVELOP, unreachable);
  assert.equal(served.status, 200);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(served.headers.get(name), value);
  }
  await assert.doesNotReject(Promise.all(failing.background));
});

test('the middleware file is wiring only - the generated config into the handler', () => {
  // The generated analytics config is gitignored, so `functions/_middleware.js`
  // itself cannot be imported here. What it must not do is grow logic of its
  // own, which is the one thing about it these tests would not cover.
  const middleware = readFileSync(fileURLToPath(new URL('../../functions/_middleware.js', import.meta.url)), 'utf8');
  assert.match(middleware, /import \{ analyticsConfig \} from '\.\/_data\/analytics-config\.mjs';/);
  assert.match(middleware, /import \{ handleCanonicalRequest \} from '\.\/_lib\/canonical\.mjs';/);
  assert.match(
    middleware,
    /export function onRequest\(context\) \{\s*return handleCanonicalRequest\(context, analyticsConfig\);\s*\}/,
  );
});

test('_routes.json keeps every Function route on the middleware', () => {
  // The middleware runs on `/*`, so the asset-heavy paths are excluded to keep
  // the invocation count down. An exclude that reached a Function route would
  // take it offline silently - /go/* above all, which is the site's conversion.
  const routes = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../public/_routes.json', import.meta.url)), 'utf8'),
  );

  assert.deepEqual(routes.include, ['/*']);
  for (const rule of routes.exclude) {
    assert.match(
      rule,
      /^\/(_astro|fonts)\//,
      `${rule}: only the hashed asset directories may skip the middleware`,
    );
  }
});

test('canonicalPathFor strips every trailing slash, and answers null for the rest', () => {
  assert.equal(canonicalPathFor('/blog/repro/'), '/blog/repro');
  assert.equal(canonicalPathFor('/blog/repro//'), '/blog/repro');
  assert.equal(canonicalPathFor('/blog/'), '/blog');
  assert.equal(canonicalPathFor('/blog/repro'), null, 'already canonical');
  assert.equal(canonicalPathFor('/'), null, 'the root is not a duplicate URL');
  assert.equal(canonicalPathFor('//'), null, 'nothing to serve');
});
