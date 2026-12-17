// Analytics - one page view per start, uncaught errors, the feedback control and the
// site's events - loaded only through onConsent ([peakodds.consent]): before
// the reader accepts, not even the analytics code is downloaded. The one
// module that imports the SDK ([peakodds.analytics-events]).
import { ga4Id, googleAnalytics } from '../lib/google-analytics.ts';
import { analyticsConfig } from '../lib/analytics-config.ts';
import { pageEvents, pagePath } from '../lib/analytics-events.ts';
import { clearAnalyticsData, startConsentedAnalytics } from '../lib/consented-analytics.ts';
import { consentChoice, localStore, onConsent } from './consent.ts';

if (consentChoice() !== 'granted') clearAnalyticsData(localStore);

const id = ga4Id(import.meta.env);
if (id) onConsent(googleAnalytics(id, document, window));

const config = analyticsConfig(import.meta.env);
if (config) {
  onConsent(() =>
    startConsentedAnalytics(
      localStore,
      async () => {
        const { createAnalytics } = await import('@getdevteam/analytics-web');
        return (storage) =>
          createAnalytics({
            key: config.key,
            host: config.host,
            release: config.release,
            feedbackControl: config.feedbackControl,
            storage,
            // The start sends the page view itself, once it has set app_source,
            // so it is labelled like every other event.
            trackPageviews: false,
            pageUrl: pagePath,
            // The start reports uncaught errors itself, scrubbed first: the
            // SDK's own capture sends messages and stacks verbatim.
            autoCaptureErrors: false,
          });
      },
      pageEvents,
      () => ({ url: pagePath(window.location.href), title: document.title }),
      window,
    ),
  );
}
