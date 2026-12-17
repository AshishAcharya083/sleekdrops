// The production Google-only tag is independent of the optional DevTeam SDK.
// Keep the preview and immutable Pages deployment URLs out of the property.
import { isIndexable } from './site-env.ts';
import type { ConsentedStart } from './consent.ts';

export function ga4Id(env: { PUBLIC_SITE_ENV?: string; PUBLIC_GA4_ID?: string }): string | null {
  const id = env.PUBLIC_GA4_ID?.trim() ?? '';
  if (!isIndexable(env) || !id) return null;
  if (!/^G-[A-Z0-9]+$/.test(id)) throw new Error('Expected a GA4 measurement ID in PUBLIC_GA4_ID');
  return id;
}

interface TagWindow {
  dataLayer?: IArguments[];
  [flag: `ga-disable-${string}`]: boolean | undefined;
}

declare global {
  interface Window extends TagWindow {}
}

const noAds = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };

function referrerOrigin(value: string): string {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.origin : '';
  } catch {
    return '';
  }
}

export function googleAnalytics(id: string, page: Document, client: TagWindow): ConsentedStart {
  const disabled = `ga-disable-${id}` as const;
  let started = false;
  function gtag(..._args: unknown[]): void {
    (client.dataLayer ??= []).push(arguments);
  }

  return () => {
    const { origin, pathname } = page.location;
    if (origin !== 'https://puntergang.com' && origin !== 'https://www.puntergang.com') return () => {};
    client[disabled] = false;
    gtag('consent', started ? 'update' : 'default', { ...noAds, analytics_storage: 'granted' });
    if (!started) {
      started = true;
      gtag('set', {
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
        page_location: origin + pathname,
        page_referrer: referrerOrigin(page.referrer),
      });
      gtag('js', new Date());
      const script = page.createElement('script');
      script.async = true;
      script.referrerPolicy = 'origin';
      script.src = 'https://www.googletagmanager.com/gtm.js?id=' + id;
      page.head.appendChild(script);
    }
    return () => {
      client[disabled] = true;
      gtag('consent', 'update', { ...noAds, analytics_storage: 'denied' });
      for (const key of ['_ga', '_ga_' + id.slice(2)]) {
        for (const domain of ['', '; Domain=puntergang.com']) {
          page.cookie = key + '=; Max-Age=0; Path=/' + domain;
        }
      }
    };
  };
}
