import { test } from 'node:test';
import assert from 'node:assert/strict';

import { labelWithSource, resetKeepingSource } from './app-source.ts';
import { analyticsIngestFake, ingestClient } from './service-fakes.ts';

const SOURCE = 'admin';

test('REGRESSION: clearing the admin token keeps app_source on everything sent after it', async () => {
  // The SDK's reset() empties its global properties, so a bare reset sent the
  // rest of the session - tab views, API logs, caught errors - unlabelled.
  const ingest = analyticsIngestFake();
  const client = ingestClient(ingest);
  labelWithSource(client, SOURCE);
  client.track('tab_viewed');

  resetKeepingSource(client, SOURCE);
  client.track('connection_setting_changed');
  client.log.info('api request');
  client.captureError(new Error('after the reset'));
  await client.flush();

  const afterReset = ingest.events.slice(ingest.events.findIndex((event) => event.name === 'tab_viewed') + 1);
  assert.ok(afterReset.some((event) => event.name === '$session_start'), 'the reset opens a new session');
  assert.ok(afterReset.some((event) => event.name === 'connection_setting_changed'));
  assert.ok(ingest.logs.some((line) => line.body === 'api request'));
  for (const event of ingest.events) assert.equal(event.properties?.app_source, SOURCE, event.name);
  for (const line of ingest.logs) assert.equal(line.attributes?.app_source, SOURCE, line.body);
});
