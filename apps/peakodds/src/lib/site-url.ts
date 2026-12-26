// The one way a PunterGang site path becomes an absolute URL ([peakodds.urls]):
// canonical, og:url, og:image, hreflang and JSON-LD addresses all fail the
// build the same way when the site's origin is not set.

/** `path` on the site's origin, such as 'https://puntergang.com/au/afl'. Throws when the build has no origin. */
export function siteUrl(path: string, site: URL | undefined): string {
  if (!site) throw new Error('PEAKODDS_SITE_URL is not set, so the page has no absolute URLs. Set it in apps/peakodds/.env.');
  return new URL(path, site).href;
}
