import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createAnalytics } from '@getdevteam/analytics-web';

import { labelWithSource, resetKeepingSource } from './app-source.ts';

const SOURCE = 'admin';

interface SentRow {
  name?: string;
  body?: string;
  properties?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
}

/** A real SDK client whose ingest requests are recorded instead of sent. */
function recordingClient() {
  const rows: SentRow[] = [];
  const client = createAnalytics({
    key: 'dtp_test',
    host: 'https://ingest.test',
    trackPageviews: false,
    autoCaptureErrors: false,
    fetch: async (_url: string | URL | Request, init?: RequestInit) => {
      const batch = JSON.parse(String(init?.body)) as { events?: SentRow[]; logs?: SentRow[] };
      rows.push(...(batch.events ?? []), ...(batch.logs ?? []));
      return new Response('{}', { status: 200 });
    },
  });
  return { client, rows };
}

const sourceOf = (row: SentRow): unknown => (row.properties ?? row.attributes)?.app_source;

test('REGRESSION: clearing the admin token keeps app_source on everything sent after it', async () => {
  // The SDK's reset() empties its global properties, so a bare reset sent the
  // rest of the session - tab views, API logs, caught errors - unlabelled.
  const { client, rows } = recordingClient();
  labelWithSource(client, SOURCE);
  client.track('tab_viewed');

  resetKeepingSource(client, SOURCE);
  client.track('connection_setting_changed');
  client.log.info('api request');
  client.captureError(new Error('after the reset'));
  await client.flush();

  const afterReset = rows.slice(rows.findIndex((row) => row.name === 'tab_viewed') + 1);
  assert.ok(afterReset.some((row) => row.name === '$session_start'), 'the reset opens a new session');
  assert.ok(afterReset.some((row) => row.name === 'connection_setting_changed'));
  assert.ok(afterReset.some((row) => row.body === 'api request'));
  for (const row of rows) assert.equal(sourceOf(row), SOURCE, row.name ?? row.body);
});
