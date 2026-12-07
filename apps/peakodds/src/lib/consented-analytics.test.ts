import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage } from './browser-fakes.ts';
import { guardedStore, type KeyValueStore } from './browser-store.ts';
import { CONSENT_KEY } from './consent.ts';
import { EVENTS, createEventQueue, type EventQueue } from './analytics-events.ts';
import {
  FEEDBACK_CONTROL_STORAGE_KEYS,
  clearAnalyticsData,
  startConsentedAnalytics,
  type AnalyticsClient,
  type CreateClient,
} from './consented-analytics.ts';

/** A client whose final flush never settles, as when the ingest cannot be reached, and that then re-stores its queue. */
function unreachableIngestClient(): { createClient: CreateClient; shutdowns: number } {
  const fake = {
    shutdowns: 0,
    createClient: (storage: KeyValueStore) => {
      storage.setItem('distinct_id', 'anon_reader');
      storage.setItem('queue', '{"events":[{"event":"$pageview"}]}');
      return {
        track: () => {},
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
  const stop = startConsentedAnalytics(store, async () => client.createClient, createEventQueue());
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
  const stop = startConsentedAnalytics(
    store,
    async () => () => {
      created += 1;
      return { track: () => {}, shutdown: async () => {} };
    },
    createEventQueue(),
  );

  stop();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(created, 0);
  assert.deepEqual(store.keys(), [CONSENT_KEY]);
});

test('clearing analytics data removes every analytics key left on the device and nothing else', () => {
  const store = sharedStore();
  store.setItem('peakodds_analytics.distinct_id', 'anon_reader');
  store.setItem('peakodds_analytics.queue', '{"events":[]}');
  store.setItem('devteam_analytics.feedback_button', '{"edge":"right","offset":0.4}');
  store.setItem('devteam_analytics.shake_hint_shown', '1');

  clearAnalyticsData(store);

  assert.deepEqual(store.keys(), [CONSENT_KEY]);
});

/** A client that records the events sent through it, created only once `load` resolves. */
function recordingClient(): { sent: [string, Record<string, unknown>][]; load: () => void; loadClient: () => Promise<CreateClient> } {
  let resolve: (createClient: CreateClient) => void = () => {};
  const fake = {
    sent: [] as [string, Record<string, unknown>][],
    load: () =>
      resolve(() => ({
        track: (name, properties) => void fake.sent.push([name, properties]),
        shutdown: async () => {},
      }) satisfies AnalyticsClient),
    loadClient: () => new Promise<CreateClient>((settle) => (resolve = settle)),
  };
  return fake;
}

async function settled(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

test('events tracked while the client loads are sent once it is running, then sent at once', async () => {
  const events: EventQueue = createEventQueue();
  const client = recordingClient();
  startConsentedAnalytics(sharedStore(), client.loadClient, events);

  events.track(EVENTS.analyticsEnabled, { source: 'banner' });
  assert.deepEqual(client.sent, []);
  client.load();
  await settled();
  events.track(EVENTS.editionChosen, { edition: 'global' });

  assert.deepEqual(client.sent, [
    ['analytics_enabled', { source: 'banner' }],
    ['edition_chosen', { edition: 'global' }],
  ]);
});

test('events held while the client loads are dropped when consent is withdrawn before it starts', async () => {
  const events: EventQueue = createEventQueue();
  const client = recordingClient();
  const stop = startConsentedAnalytics(sharedStore(), client.loadClient, events);
  events.track(EVENTS.analyticsEnabled, { source: 'preferences' });

  stop();
  client.load();
  await settled();
  events.track(EVENTS.editionChosen, { edition: 'au' });

  assert.deepEqual(client.sent, []);
});

test('no event is sent once consent is withdrawn from a running client', async () => {
  const events: EventQueue = createEventQueue();
  const client = recordingClient();
  const stop = startConsentedAnalytics(sharedStore(), client.loadClient, events);
  client.load();
  await settled();

  stop();
  events.track(EVENTS.editionChosen, { edition: 'au' });

  assert.deepEqual(client.sent, []);
});

test('withdrawing consent deletes what the feedback control kept outside the analytics storage', async () => {
  const store = sharedStore();
  const client = recordingClient();
  const stop = startConsentedAnalytics(store, client.loadClient, createEventQueue());
  client.load();
  await settled();
  for (const key of FEEDBACK_CONTROL_STORAGE_KEYS) store.setItem(key, '1');

  stop();

  assert.deepEqual(store.keys(), [CONSENT_KEY]);
});

test('a client that fails to load after consent was withdrawn and given again does not drop the new events', async () => {
  const events: EventQueue = createEventQueue();
  const store = sharedStore();
  let failFirstLoad: (error: Error) => void = () => {};
  const stopFirst = startConsentedAnalytics(store, () => new Promise<CreateClient>((_, reject) => (failFirstLoad = reject)), events);
  stopFirst();
  const client = recordingClient();
  startConsentedAnalytics(store, client.loadClient, events);
  events.track(EVENTS.analyticsEnabled, { source: 'preferences' });

  failFirstLoad(new Error('network'));
  await settled();
  client.load();
  await settled();

  assert.deepEqual(client.sent, [['analytics_enabled', { source: 'preferences' }]]);
});
