// The analytics client's life on the device ([peakodds.consent]): started
// only once the reader accepts, and on withdrawal everything it stored is
// deleted at once, without waiting on its final flush - which retries for a
// while when the ingest is unreachable, and may outlast the page. Each start
// labels the client with APP_SOURCE and sends this page's one page view.
import { clearStore, prefixedStore, type KeyValueStore } from './browser-store.ts';
import type { StopConsented } from './consent.ts';
import { APP_SOURCE, type EventClient, type EventQueue, type PageView } from './analytics-events.ts';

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
  shutdown(): Promise<void>;
}

/** Builds a client that keeps its state in `storage`. */
export type CreateClient = (storage: KeyValueStore) => AnalyticsClient;

/** What the page's event queue is told as the client starts and stops. */
export type EventDelivery = Pick<EventQueue, 'hold' | 'deliverTo' | 'drop'>;

/**
 * Starts the analytics client loaded by `loadClient` over `store`, holding
 * `events` until it runs and then sending them through it. The client is
 * labelled with APP_SOURCE before it sends anything, then sends `page()` as its
 * one page view, so an accept opens one session with one page view in it.
 * Returns how to stop it, drop the events and delete its data.
 */
export function startConsentedAnalytics(
  store: KeyValueStore,
  loadClient: () => Promise<CreateClient>,
  events: EventDelivery,
  page: () => PageView,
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
  events.hold();
  loadClient()
    .then((createClient) => {
      if (withdrawn) return;
      client = createClient(storage);
      client.setGlobalProperties({ app_source: APP_SOURCE });
      client.page(page());
      events.deliverTo(client);
    })
    .catch((error: unknown) => {
      // A withdrawn start's events were dropped when it stopped; the queue may
      // already be holding for the start that replaced it.
      if (!withdrawn) events.drop();
      console.error('[analytics] could not load the analytics client', error);
    });

  return () => {
    withdrawn = true;
    events.drop();
    clearAnalyticsData(store);
    client
      ?.shutdown()
      .catch((error: unknown) => console.error('[analytics] the analytics client did not shut down cleanly', error));
  };
}

/** Deletes whatever the analytics client stored, such as data left by a withdrawal the page did not outlive. */
export function clearAnalyticsData(store: KeyValueStore): void {
  clearStore(prefixedStore(store, ANALYTICS_STORAGE_PREFIX));
  for (const key of FEEDBACK_CONTROL_STORAGE_KEYS) store.removeItem(key);
}
