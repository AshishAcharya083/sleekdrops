// The analytics client's life on the device ([peakodds.consent]): started
// only once the reader accepts, and on withdrawal everything it stored is
// deleted at once, without waiting on its final flush - which retries for a
// while when the ingest is unreachable, and may outlast the page. Each start
// labels the client with APP_SOURCE and sends this page's one page view, and
// reports uncaught errors only after scrubbedError has stripped them.
import { clearStore, prefixedStore, type KeyValueStore } from './browser-store.ts';
import type { StopConsented } from './consent.ts';
import { APP_SOURCE, scrubbedError, type EventClient, type EventQueue, type PageView } from './analytics-events.ts';

/** Everything the analytics client keeps in the storage it is handed sits under this prefix. */
export const ANALYTICS_STORAGE_PREFIX = 'peakodds_analytics.';

/**
 * The keys the SDK's feedback control writes straight to localStorage rather
 * than to the storage it is handed: where the reader dragged the feedback
 * button, and that the shake-to-report hint was shown.
 */
export const FEEDBACK_CONTROL_STORAGE_KEYS = ['devteam_analytics.feedback_button', 'devteam_analytics.shake_hint_shown'] as const;

export interface AnalyticsClient extends EventClient {
  /** Adds properties to every later event and log line, automatic ones included. */
  setGlobalProperties(properties: Record<string, unknown>): void;
  /** Sends a page view. */
  page(properties: PageView): void;
  /** Sends an error as an event and an error log line, message and stack as given. */
  captureError(error: unknown, attributes?: Record<string, unknown>): void;
  shutdown(): Promise<void>;
}

/** Builds a client that keeps its state in `storage`. */
export type CreateClient = (storage: KeyValueStore) => AnalyticsClient;

/** Where uncaught errors ('error') and unhandled rejections ('unhandledrejection') are heard: the window. */
export type ErrorSource = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

/** What the page's event queue is told as the client starts and stops. */
export type EventDelivery = Pick<EventQueue, 'hold' | 'deliverTo' | 'drop'>;

/**
 * Starts the analytics client loaded by `loadClient` over `store`, holding
 * `events` until it runs and then sending them through it. The client is
 * labelled with APP_SOURCE before it sends anything, then sends `page()` as its
 * one page view, so an accept opens one session with one page view in it.
 * From then until the stop, every error and rejection `errors` reports is sent
 * through scrubbedError, so no query string or email leaves with it.
 * Returns how to stop it, drop the events and delete its data.
 */
export function startConsentedAnalytics(
  store: KeyValueStore,
  loadClient: () => Promise<CreateClient>,
  events: EventDelivery,
  page: () => PageView,
  errors: ErrorSource,
): StopConsented {
  const stored = prefixedStore(store, ANALYTICS_STORAGE_PREFIX);
  let withdrawn = false;
  // Writes are dropped once consent is withdrawn, so a client still shutting
  // down cannot put back what was just deleted.
  const storage: KeyValueStore = {
    ...stored,
    setItem: (key, value) => {
      if (!withdrawn) stored.setItem(key, value);
    },
  };
  let client: AnalyticsClient | undefined;
  const onError = (event: Event): void => {
    client?.captureError(scrubbedError(thrownBy(event)), { source: 'window.onerror' });
  };
  const onRejection = (event: Event): void => {
    client?.captureError(scrubbedError('reason' in event ? event.reason : undefined), { source: 'unhandledrejection' });
  };
  events.hold();
  loadClient()
    .then((createClient) => {
      if (withdrawn) return;
      client = createClient(storage);
      client.setGlobalProperties({ app_source: APP_SOURCE });
      client.page(page());
      events.deliverTo(client);
      errors.addEventListener('error', onError);
      errors.addEventListener('unhandledrejection', onRejection);
    })
    .catch((error: unknown) => {
      // A withdrawn start's events were dropped when it stopped; the queue may
      // already be holding for the start that replaced it.
      if (!withdrawn) events.drop();
      console.error('[analytics] could not load the analytics client', error);
    });

  return () => {
    withdrawn = true;
    errors.removeEventListener('error', onError);
    errors.removeEventListener('unhandledrejection', onRejection);
    events.drop();
    clearAnalyticsData(store);
    client
      ?.shutdown()
      .catch((error: unknown) => console.error('[analytics] the analytics client did not shut down cleanly', error));
  };
}

/** What an 'error' event reports: the thrown value, or only its message when the browser withholds it (a cross-origin script). */
function thrownBy(event: Event): unknown {
  if ('error' in event && event.error !== null && event.error !== undefined) return event.error;
  return 'message' in event ? event.message : undefined;
}

/** Deletes whatever the analytics client stored, such as data left by a withdrawal the page did not outlive. */
export function clearAnalyticsData(store: KeyValueStore): void {
  clearStore(prefixedStore(store, ANALYTICS_STORAGE_PREFIX));
  for (const key of FEEDBACK_CONTROL_STORAGE_KEYS) store.removeItem(key);
}
