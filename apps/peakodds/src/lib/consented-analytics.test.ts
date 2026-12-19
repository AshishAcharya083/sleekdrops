import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage } from './browser-fakes.ts';
import { guardedStore, type KeyValueStore } from './browser-store.ts';
import { CONSENT_KEY, CONSENT_VERSION } from './consent.ts';
import { APP_SOURCE, EVENTS, createEventQueue, type EventQueue, type PageView } from './analytics-events.ts';
import {
  FEEDBACK_CONTROL_STORAGE_KEYS,
  clearAnalyticsData,
  startConsentedAnalytics,
  type AnalyticsClient,
  type CreateClient,
} from './consented-analytics.ts';

/** The page a start reports as viewed. */
const PAGE: PageView = { url: '/au/cookies', title: 'Cookies - PunterGang' };
const page = () => PAGE;

/** The parts of a client these tests do not look at. */
const quietClient = { setGlobalProperties: () => {}, page: () => {}, captureError: () => {} };

/** A window that never reports an error, for the tests that do not look at error capture. */
const noErrors = new EventTarget();

/** A client whose final flush never settles, as when the ingest cannot be reached, and that then re-stores its queue. */
function unreachableIngestClient(): { createClient: CreateClient; shutdowns: number } {
  const fake = {
    shutdowns: 0,
    createClient: (storage: KeyValueStore) => {
      storage.setItem('distinct_id', 'anon_reader');
      storage.setItem('queue', '{"events":[{"event":"$pageview"}]}');
      return {
        ...quietClient,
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
  store.setItem(CONSENT_KEY, JSON.stringify({ v: CONSENT_VERSION, analytics: 'granted', decidedAt: '2026-12-01T01:30:00.000Z' }));
  return store;
}

test('withdrawing consent deletes the analytics data at once, without waiting for the client to stop', async () => {
  const store = sharedStore();
  const client = unreachableIngestClient();
  const stop = startConsentedAnalytics(store, async () => client.createClient, createEventQueue(), page, noErrors);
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
      return { ...quietClient, track: () => {}, shutdown: async () => {} };
    },
    createEventQueue(),
    page,
    noErrors,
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
        ...quietClient,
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
  startConsentedAnalytics(sharedStore(), client.loadClient, events, page, noErrors);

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
  const stop = startConsentedAnalytics(sharedStore(), client.loadClient, events, page, noErrors);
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
  const stop = startConsentedAnalytics(sharedStore(), client.loadClient, events, page, noErrors);
  client.load();
  await settled();

  stop();
  events.track(EVENTS.editionChosen, { edition: 'au' });

  assert.deepEqual(client.sent, []);
});

test('withdrawing consent deletes what the feedback control kept outside the analytics storage', async () => {
  const store = sharedStore();
  const client = recordingClient();
  const stop = startConsentedAnalytics(store, client.loadClient, createEventQueue(), page, noErrors);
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
  const stopFirst = startConsentedAnalytics(store, () => new Promise<CreateClient>((_, reject) => (failFirstLoad = reject)), events, page, noErrors);
  stopFirst();
  const client = recordingClient();
  startConsentedAnalytics(store, client.loadClient, events, page, noErrors);
  events.track(EVENTS.analyticsEnabled, { source: 'preferences' });

  failFirstLoad(new Error('network'));
  await settled();
  client.load();
  await settled();

  assert.deepEqual(client.sent, [['analytics_enabled', { source: 'preferences' }]]);
});

/** A client that applies global properties the way the SDK does - to every event sent after they are set - and records what it sends. */
function sdkLikeClient(): { sent: [string, Record<string, unknown>][]; createClient: CreateClient } {
  const fake = {
    sent: [] as [string, Record<string, unknown>][],
    createClient: () => {
      let globals: Record<string, unknown> = {};
      const send = (name: string, properties: Record<string, unknown>) => {
        if (fake.sent.length === 0) fake.sent.push(['$session_start', { ...globals }]);
        fake.sent.push([name, { ...globals, ...properties }]);
      };
      return {
        setGlobalProperties: (properties) => void (globals = { ...globals, ...properties }),
        page: (properties) => send('$pageview', { ...properties }),
        captureError: () => {},
        track: send,
        shutdown: async () => {},
      } satisfies AnalyticsClient;
    },
  };
  return fake;
}

test('an accept sends one page view, of the page alone, before the events it held', async () => {
  const events = createEventQueue();
  const client = sdkLikeClient();
  startConsentedAnalytics(sharedStore(), async () => client.createClient, events, page, noErrors);
  events.track(EVENTS.analyticsEnabled, { source: 'banner' });
  await settled();

  assert.deepEqual(
    client.sent.map(([name]) => name),
    ['$session_start', '$pageview', 'analytics_enabled'],
  );
  assert.deepEqual(client.sent[1], ['$pageview', { app_source: APP_SOURCE, url: '/au/cookies', title: 'Cookies - PunterGang' }]);
});

test('each start sends its own one page view, and a withdrawn start sends none', async () => {
  const store = sharedStore();
  const events = createEventQueue();
  let pageViews = 0;
  const countingClient: CreateClient = () => ({
    ...quietClient,
    page: () => void (pageViews += 1),
    track: () => {},
    shutdown: async () => {},
  });

  const stopFirst = startConsentedAnalytics(store, async () => countingClient, events, page, noErrors);
  await settled();
  assert.equal(pageViews, 1, 'the first accept');
  stopFirst();

  startConsentedAnalytics(store, async () => countingClient, events, page, noErrors)();
  await settled();
  assert.equal(pageViews, 1, 'a start withdrawn before its client loaded');

  startConsentedAnalytics(store, async () => countingClient, events, page, noErrors);
  await settled();
  assert.equal(pageViews, 2, 'accepting again');
});

test('[repo.analytics-app-source] the client is labelled with APP_SOURCE before it sends anything', async () => {
  const events = createEventQueue();
  const client = sdkLikeClient();
  startConsentedAnalytics(sharedStore(), async () => client.createClient, events, page, noErrors);
  events.track(EVENTS.analyticsEnabled, { source: 'banner' });
  await settled();
  events.track(EVENTS.editionChosen, { edition: 'global' });

  assert.equal(APP_SOURCE, 'puntergang');
  assert.equal(client.sent.length, 4);
  for (const [name, properties] of client.sent) assert.equal(properties.app_source, APP_SOURCE, `${name} names its app`);
});

/** A client that records the errors reported through it. */
function errorRecordingClient(): { captured: [Error, Record<string, unknown> | undefined][]; createClient: CreateClient } {
  const fake = {
    captured: [] as [Error, Record<string, unknown> | undefined][],
    createClient: () =>
      ({
        ...quietClient,
        captureError: (error, attributes) => {
          assert.ok(error instanceof Error, 'the client is handed an Error');
          fake.captured.push([error, attributes]);
        },
        track: () => {},
        shutdown: async () => {},
      }) satisfies AnalyticsClient,
  };
  return fake;
}

const uncaught = (error: unknown): Event => Object.assign(new Event('error'), { error, message: 'Uncaught error' });
const rejected = (reason: unknown): Event => Object.assign(new Event('unhandledrejection'), { reason });

test('an uncaught error or rejection is reported with no query string, fragment or email in it', async () => {
  const window = new EventTarget();
  const client = errorRecordingClient();
  startConsentedAnalytics(sharedStore(), async () => client.createClient, createEventQueue(), page, window);
  await settled();

  const thrown = new TypeError('fetch https://puntergang.com/au/odds?email=reader@example.com#top failed for reader@example.com');
  thrown.stack = 'TypeError: failed\n    at https://puntergang.com/_astro/odds.js?v=3:1:20';
  window.dispatchEvent(uncaught(thrown));
  window.dispatchEvent(rejected('no odds for https://puntergang.com/au?token=abc'));
  window.dispatchEvent(rejected({ email: 'reader@example.com' }));

  assert.deepEqual(
    client.captured.map(([error, attributes]) => [error.name, error.message, attributes?.source]),
    [
      ['TypeError', 'fetch https://puntergang.com/au/odds failed for [redacted]', 'window.onerror'],
      ['Error', 'no odds for https://puntergang.com/au', 'unhandledrejection'],
      ['Error', 'Non-Error value thrown (object)', 'unhandledrejection'],
    ],
  );
  assert.equal(client.captured[0]?.[0].stack, 'TypeError: failed\n    at https://puntergang.com/_astro/odds.js');
  assert.equal(client.captured[1]?.[0].stack, undefined);
});

test('an error whose value the browser withholds is reported by its message', async () => {
  const window = new EventTarget();
  const client = errorRecordingClient();
  startConsentedAnalytics(sharedStore(), async () => client.createClient, createEventQueue(), page, window);
  await settled();

  window.dispatchEvent(Object.assign(new Event('error'), { error: null, message: 'Script error.' }));

  assert.deepEqual(client.captured.map(([error]) => error.message), ['Script error.']);
});

test('no error is reported before the client runs or after consent is withdrawn', async () => {
  const window = new EventTarget();
  const client = errorRecordingClient();
  const stop = startConsentedAnalytics(sharedStore(), async () => client.createClient, createEventQueue(), page, window);
  window.dispatchEvent(uncaught(new Error('before the client loaded')));
  await settled();
  stop();
  window.dispatchEvent(uncaught(new Error('after withdrawal')));
  window.dispatchEvent(rejected(new Error('after withdrawal')));

  assert.deepEqual(client.captured, []);
});
