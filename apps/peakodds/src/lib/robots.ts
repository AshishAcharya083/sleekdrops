// What this build tells crawlers: the robots.txt it publishes and the robots
// meta tag on each page. A preview build (lib/site-env.ts) shuts crawlers out
// of every page and names no sitemap.

const SITEMAP_PATH = '/sitemap-index.xml';

/** The robots.txt body. A production build opens every page and names the sitemap on `site`. */
export function robotsTxt(indexable: boolean, site: URL | undefined): string {
  if (!indexable) return ['User-agent: *', 'Disallow: /', ''].join('\n');
  if (!site) throw new Error('PEAKODDS_SITE_URL is not set, so robots.txt cannot name the sitemap.');
  return ['User-agent: *', 'Allow: /', '', `Sitemap: ${new URL(SITEMAP_PATH, site).href}`, ''].join('\n');
}

/**
 * The content of a page's robots meta tag, or null for none. A preview build
 * noindexes every page whatever it asked for; on production only a page that
 * asks for it, such as the 404 page, is noindexed.
 */
export function robotsMeta(indexable: boolean, page: { noindex: boolean }): string | null {
  if (!indexable) return 'noindex, nofollow';
  return page.noindex ? 'noindex' : null;
}
