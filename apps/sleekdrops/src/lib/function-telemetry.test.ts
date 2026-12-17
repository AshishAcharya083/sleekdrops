/**
 * The wire format of the Pages Functions' telemetry sink,
 * functions/_lib/analytics.mjs, pinned to literal examples.
 *
 * [repo.mirrored-code]: apps/peakodds/src/lib/function-telemetry.test.ts pins
 * apps/peakodds/src/lib/function-telemetry.ts to these same examples, so a
 * change to the wire format of one copy fails until the other matches. Apps
 * never import each other, even in tests.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTelemetry } from '../../functions/_lib/analytics.mjs';
import { APP_SOURCE } from './analytics.ts';
import { analyticsIngestFake } from './service-fakes.ts';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const RELEASE_EXAMPLES: readonly [{ version?: string; commit?: string }, Record<string, string>][] = [
  [{ commit: COMMIT }, { app_version: 'sha-0123456789ab', commit_sha: COMMIT }],
  [{ version: 'v1.4.0', commit: COMMIT }, { app_version: 'v1.4.0', commit_sha: COMMIT }],
  [{ version: 'v1.4.0' }, { app_version: 'v1.4.0' }],
];
const LOG_RESOURCE_EXAMPLE = { service_name: 'example-web', app_version: 'sha-0123456789ab', commit_sha: COMMIT };
const SILENT_EXAMPLES: readonly { key: string; host: string }[] = [
  { key: '', host: 'https://ingest.test' },
  { key: 'dtp_test', host: '' },
];

function telemetryFor(config: { key: string; host: string; release?: { version?: string; commit?: string } }) {
  const ingest = analyticsIngestFake();
  const telemetry = createTelemetry(
    { ...config, appSource: APP_SOURCE },
    { serviceName: 'example-web', fetch: ingest.fetch, now: () => Date.parse('2026-12-17T09:30:00.000Z'), mintClickId: () => 'event-1' },
  );
  return { telemetry, ingest };
}

test('the release is the version, or the commit shortened as the SDK does', async () => {
  for (const [release, fields] of RELEASE_EXAMPLES) {
    const { telemetry, ingest } = telemetryFor({ key: 'dtp_test', host: 'https://ingest.test', release });
    telemetry.event('Affiliate Redirect Served', { slug: 'ninja-blast' }, 'session-1');
    telemetry.log('info', 'affiliate redirect served', {}, 'trace-1');
    await telemetry.deliver();

    assert.deepEqual(ingest.events[0].context, fields, JSON.stringify(release));
    assert.deepEqual(ingest.logBatches[0].resource, { service_name: 'example-web', ...fields }, JSON.stringify(release));
  }
});

test('a log batch names the Function and its release on the resource', async () => {
  const { telemetry, ingest } = telemetryFor({ key: 'dtp_test', host: 'https://ingest.test', release: { commit: COMMIT } });
  telemetry.log('info', 'affiliate redirect served', {}, 'trace-1');
  await telemetry.deliver();

  assert.equal(ingest.requests[0].url, 'https://ingest.test/v1/ingest/logs');
  assert.deepEqual(ingest.logBatches[0].resource, LOG_RESOURCE_EXAMPLE);
});

test('an empty key or host keeps the sink silent', async () => {
  for (const config of SILENT_EXAMPLES) {
    const { telemetry, ingest } = telemetryFor(config);
    telemetry.event('Affiliate Redirect Served', { slug: 'ninja-blast' }, 'session-1');
    telemetry.log('info', 'affiliate redirect served', {}, 'trace-1');
    await telemetry.deliver();
    assert.deepEqual(ingest.requests, [], JSON.stringify(config));
  }
});
