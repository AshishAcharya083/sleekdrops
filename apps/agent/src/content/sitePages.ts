// The addresses of a site's own pages, which no article may take.
import { PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';
import { PEAKODDS_SITE_PAGES, type SitePages } from '../platform/peakodds/sitePages.js';

/** By platform id. A site with no entry has nothing beside its articles: SleekDrops serves them under /blog/. */
const SITE_PAGES: Readonly<Record<string, SitePages>> = {
  [PEAKODDS_PLATFORM_ID]: PEAKODDS_SITE_PAGES,
};

/** Whether `slug` is the address of one of the site's own pages. */
export function isSitePage(platformId: string, slug: string): boolean {
  const pages = SITE_PAGES[platformId];
  if (!pages) return false;
  return pages.slugs.includes(slug) || slug.endsWith(pages.suffix);
}
