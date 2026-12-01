// The analytics client's life on the device ([peakodds.consent]): started
// only once the reader accepts, and on withdrawal everything it stored is
// deleted at once, without waiting on its final flush - which retries for a
// while when the ingest is unreachable, and may outlast the page.
import { clearStore, prefixedStore, type KeyValueStore } from './browser-store.ts';
import type { StopConsented } from './consent.ts';

/** Everything the analytics client keeps on the device sits under this prefix. */
export const ANALYTICS_STORAGE_PREFIX = 'peakodds_analytics.';

export interface StoppableClient {
  shutdown(): Promise<void>;
}

/** Builds a client that keeps its state in `storage`. */
export type CreateClient = (storage: KeyValueStore) => StoppableClient;

/** Starts the analytics client loaded by `loadClient` over `store`, returning how to stop it and delete its data. */
export function startConsentedAnalytics(store: KeyValueStore, loadClient: () => Promise<CreateClient>): StopConsented {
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
  let client: StoppableClient | undefined;
  loadClient()
    .then((createClient) => {
      if (!withdrawn) client = createClient(storage);
    })
    .catch((error: unknown) => console.error('[analytics] could not load the analytics client', error));

  return () => {
    withdrawn = true;
    clearStore(stored);
    client
      ?.shutdown()
      .catch((error: unknown) => console.error('[analytics] the analytics client did not shut down cleanly', error));
  };
}

/** Deletes whatever the analytics client stored, such as data left by a withdrawal the page did not outlive. */
export function clearAnalyticsData(store: KeyValueStore): void {
  clearStore(prefixedStore(store, ANALYTICS_STORAGE_PREFIX));
}
