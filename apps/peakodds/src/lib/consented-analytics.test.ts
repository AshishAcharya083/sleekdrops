import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage } from './browser-fakes.ts';
import { guardedStore, type KeyValueStore } from './browser-store.ts';
import { CONSENT_KEY } from './consent.ts';
import { clearAnalyticsData, startConsentedAnalytics, type CreateClient } from './consented-analytics.ts';

/** A client whose final flush never settles, as when the ingest cannot be reached, and that then re-stores its queue. */
function unreachableIngestClient(): { createClient: CreateClient; shutdowns: number } {
  const fake = {
    shutdowns: 0,
    createClient: (storage: KeyValueStore) => {
      storage.setItem('distinct_id', 'anon_reader');
      storage.setItem('queue', '{"events":[{"event":"$pageview"}]}');
      return {
        shutdown: () => {
          fake.shutdowns += 1;
          queueMicrotask(() => storage.setItem('queue', '{"events":[{"event":"$pageview"}]}'));
          return new Promise<void>(() => {});
        },
      };
    },
  };
  return fake;
}

function sharedStore(): KeyValueStore {
  const storage = memoryStorage();
  const store = guardedStore(() => storage);
  store.setItem(CONSENT_KEY, '{"analytics":"granted"}');
  return store;
}

test('withdrawing consent deletes the analytics data at once, without waiting for the client to stop', async () => {
  const store = sharedStore();
  const client = unreachableIngestClient();
  const stop = startConsentedAnalytics(store, async () => client.createClient);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(store.getItem('peakodds_analytics.distinct_id'), 'anon_reader');

  stop();

  assert.equal(client.shutdowns, 1);
  assert.deepEqual(store.keys(), [CONSENT_KEY]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(store.keys(), [CONSENT_KEY], 'a write while shutting down must not bring the data back');
});

test('withdrawing consent before the client has loaded never starts it', async () => {
  const store = sharedStore();
  let created = 0;
  const stop = startConsentedAnalytics(store, async () => () => {
    created += 1;
    return { shutdown: async () => {} };
  });

  stop();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(created, 0);
  assert.deepEqual(store.keys(), [CONSENT_KEY]);
});

test('clearing analytics data removes every analytics key left on the device and nothing else', () => {
  const store = sharedStore();
  store.setItem('peakodds_analytics.distinct_id', 'anon_reader');
  store.setItem('peakodds_analytics.queue', '{"events":[]}');

  clearAnalyticsData(store);

  assert.deepEqual(store.keys(), [CONSENT_KEY]);
});
