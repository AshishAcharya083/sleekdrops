// Page-view analytics, loaded only through onConsent ([peakodds.consent]):
// before the reader accepts, not even the analytics code is downloaded.
// Withdrawing consent shuts the client down and clears what it stored.
import type { WebAnalyticsClient } from '@getdevteam/analytics-web';
import { analyticsConfig, type AnalyticsConfig } from '../lib/analytics-config.ts';
import { clearStore, prefixedStore } from '../lib/browser-store.ts';
import type { StopConsented } from '../lib/consent.ts';
import { localStore, onConsent } from './consent.ts';

/** Everything the analytics client keeps on the device sits under this prefix. */
const ANALYTICS_STORAGE_PREFIX = 'peakodds_analytics.';

const config = analyticsConfig(import.meta.env);
if (config) onConsent(() => startAnalytics(config));

function startAnalytics({ key, host }: AnalyticsConfig): StopConsented {
  const storage = prefixedStore(localStore, ANALYTICS_STORAGE_PREFIX);
  let client: WebAnalyticsClient | undefined;
  let stopped = false;
  import('@getdevteam/analytics-web')
    .then(({ createAnalytics }) => {
      if (!stopped) client = createAnalytics({ key, host, storage, trackPageviews: true });
    })
    .catch((error: unknown) => console.error('[analytics] could not load the analytics client', error));
  return () => {
    stopped = true;
    // Cleared once the client has stopped, so a write it makes while
    // shutting down cannot outlive the withdrawal.
    void (client?.shutdown() ?? Promise.resolve()).finally(() => clearStore(storage));
  };
}
