// Page-view analytics, loaded only through onConsent ([peakodds.consent]):
// before the reader accepts, not even the analytics code is downloaded.
import { analyticsConfig } from '../lib/analytics-config.ts';
import { clearAnalyticsData, startConsentedAnalytics } from '../lib/consented-analytics.ts';
import { consentChoice, localStore, onConsent } from './consent.ts';

if (consentChoice() !== 'granted') clearAnalyticsData(localStore);

const config = analyticsConfig(import.meta.env);
if (config) {
  onConsent(() =>
    startConsentedAnalytics(localStore, async () => {
      const { createAnalytics } = await import('@getdevteam/analytics-web');
      return (storage) => createAnalytics({ key: config.key, host: config.host, storage, trackPageviews: true });
    }),
  );
}
