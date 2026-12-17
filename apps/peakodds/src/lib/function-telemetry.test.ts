import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP_SOURCE } from './analytics-events.ts';
import {
  createFunctionTelemetry,
  INGEST_TIMEOUT_MS,
  SERVER_DISTINCT_ID,
  type FunctionAnalyticsSettings,
} from './function-telemetry.ts';
import { fakeIngest } from './service-fakes.ts';

const NOW_MS = Date.parse('2026-12-17T09:30:00.000Z');
const SESSION_ID = '3f6b1c22-9b1a-4f0e-8c2a-2b4f7d1e5a90';

function telemetryFor(config: FunctionAnalyticsSettings, ingest = fakeIngest(), failures: string[] = []) {
  const ids = [SESSION_ID, 'event-1', 'event-2'];
  const telemetry = createFunctionTelemetry(
    config,
    { serviceName: 'example-web' },
    { fetch: ingest.fetch, now: () => NOW_MS, mintId: () => ids.shift() ?? 'event-n', reportFailure: (message) => failures.push(message) },
  );
  return { telemetry, ingest, failures };
}

// [repo.mirrored-code]: apps/sleekdrops/src/lib/function-telemetry.test.ts pins
// apps/sleekdrops/functions/_lib/analytics.mjs to these same literal examples,
// so a change to the wire format of one copy fails until the other matches.
// Apps never import each other, even in tests.
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const RELEASE_EXAMPLES: readonly [FunctionAnalyticsSettings['release'], Record<string, string>][] = [
  [{ commit: COMMIT }, { app_version: 'sha-0123456789ab', commit_sha: COMMIT }],
  [{ version: 'v1.4.0', commit: COMMIT }, { app_version: 'v1.4.0', commit_sha: COMMIT }],
  [{ version: 'v1.4.0' }, { app_version: 'v1.4.0' }],
];
const LOG_RESOURCE_EXAMPLE = { service_name: 'example-web', app_version: 'sha-0123456789ab', commit_sha: COMMIT };
const SILENT_EXAMPLES: readonly FunctionAnalyticsSettings[] = [
  { key: '', host: 'https://ingest.test' },
  { key: 'dtp_test', host: '' },
];

test('an event reaches the events endpoint in the ingest wire format, labelled with the app source', async () => {
  const { telemetry, ingest } = telemetryFor({ key: 'dtp_test', host: 'https://ingest.test/', release: { commit: COMMIT } });

  const callersOwnSource = 'somewhere-else';
  telemetry.event('go_link_followed', { slug: 'sportsbet-au', app_source: callersOwnSource });
  await telemetry.deliver();

  assert.equal(ingest.requests.length, 1);
  const [request] = ingest.requests;
  assert.equal(request.url, 'https://ingest.test/v1/ingest/events');
  assert.equal(request.headers['x-devteam-key'], 'dtp_test');
  assert.equal(request.headers['content-type'], 'application/json');
  assert.deepEqual(request.body, {
    sent_at: '2026-12-17T09:30:00.000Z',
    events: [
      {
        event_id: 'event-1',
        name: 'go_link_followed',
        distinct_id: SERVER_DISTINCT_ID,
        session_id: SESSION_ID,
        timestamp: '2026-12-17T09:30:00.000Z',
        context: { app_version: 'sha-0123456789ab', commit_sha: COMMIT },
        properties: { slug: 'sportsbet-au', app_source: APP_SOURCE },
      },
    ],
  });
  assert.equal(APP_SOURCE, 'puntergang');
});

test('a log line reaches the logs endpoint under the Function’s service name and the request’s trace id', async () => {
  const { telemetry, ingest } = telemetryFor({ key: 'dtp_test', host: 'https://ingest.test', release: { commit: COMMIT } });

  telemetry.log('warn', 'go redirect answered 405', { operation: 'go_redirect', status: 405, reason: undefined });
  await telemetry.deliver();

  assert.equal(ingest.requests.length, 1);
  assert.equal(ingest.requests[0].url, 'https://ingest.test/v1/ingest/logs');
  assert.deepEqual(ingest.requests[0].body, {
    resource: LOG_RESOURCE_EXAMPLE,
    logs: [
      {
        timestamp: '2026-12-17T09:30:00.000Z',
        severity: 'warn',
        body: 'go redirect answered 405',
        trace_id: SESSION_ID.replace(/-/g, ''),
        attributes: { operation: 'go_redirect', status: 405, app_source: APP_SOURCE },
      },
    ],
  });
});

test('the release is the version, or the commit shortened as the SDK does', async () => {
  for (const [release, fields] of RELEASE_EXAMPLES) {
    const { telemetry, ingest } = telemetryFor({ key: 'dtp_test', host: 'https://ingest.test', release });
    telemetry.event('go_link_followed', { slug: 'tab-au' });
    telemetry.log('info', 'go redirect answered 302', {});
    await telemetry.deliver();

    const [events, logs] = ingest.requests.map((request) => request.body as { events?: { context: unknown }[]; resource?: unknown });
    assert.deepEqual(events.events?.[0].context, fields, JSON.stringify(release));
    assert.deepEqual(logs.resource, { service_name: 'example-web', ...fields }, JSON.stringify(release));
  }
});

test('an empty key or host keeps the sink silent', async () => {
  for (const config of SILENT_EXAMPLES) {
    const { telemetry, ingest } = telemetryFor(config);
    telemetry.event('go_link_followed', { slug: 'tab-au' });
    telemetry.log('info', 'go redirect answered 302', {});
    await telemetry.deliver();
    assert.deepEqual(ingest.requests, [], JSON.stringify(config));
  }
});

test('a request with nothing to report sends nothing', async () => {
  const { telemetry, ingest } = telemetryFor({ key: 'dtp_test', host: 'https://ingest.test' });
  await telemetry.deliver();
  assert.deepEqual(ingest.requests, []);
});

test('every ingest call is bounded, and a timeout is reported naming the ingest and the limit', async () => {
  const timeout = new DOMException('The operation timed out.', 'TimeoutError');
  const { telemetry, ingest, failures } = telemetryFor(
    { key: 'dtp_test', host: 'https://ingest.test' },
    fakeIngest(() => Promise.reject(timeout)),
  );

  telemetry.log('info', 'go redirect answered 302', {});
  await telemetry.deliver();

  assert.ok(ingest.requests[0].signal instanceof AbortSignal);
  assert.deepEqual(failures, [`Error: Hera Analytics ingest did not answer POST /v1/ingest/logs within ${INGEST_TIMEOUT_MS} ms`]);
});

test('a refused batch is reported with its status and never rejects delivery', async () => {
  const { telemetry, failures } = telemetryFor(
    { key: 'dtp_test', host: 'https://ingest.test' },
    fakeIngest(async () => new Response('{"error":"invalid key"}', { status: 401 })),
  );

  telemetry.event('go_link_followed', { slug: 'tab-au' });
  telemetry.log('info', 'go redirect answered 302', {});
  await telemetry.deliver();

  assert.deepEqual(failures, [
    'Error: Hera Analytics ingest POST /v1/ingest/events failed (HTTP 401): {"error":"invalid key"}',
    'Error: Hera Analytics ingest POST /v1/ingest/logs failed (HTTP 401): {"error":"invalid key"}',
  ]);
});

test('an unreachable ingest is reported and never rejects delivery', async () => {
  const { telemetry, failures } = telemetryFor(
    { key: 'dtp_test', host: 'https://ingest.test' },
    fakeIngest(() => Promise.reject(new TypeError('fetch failed'))),
  );

  telemetry.log('info', 'go redirect answered 302', {});
  await telemetry.deliver();

  assert.deepEqual(failures, ['Error: Hera Analytics ingest POST /v1/ingest/logs could not be reached']);
});
