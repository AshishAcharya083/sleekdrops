/**
 * Which rows of the shared content tables belong to this site. The `posts`
 * and `affiliate_links` tables in Supabase hold every site's rows, keyed by
 * (platform_id, slug), so each Data API read in scripts/fetch-content.mjs
 * carries these filters.
 */

// Mirrors apps/agent/src/platform/sleekdrops/index.ts (SLEEKDROPS_PLATFORM_ID).
export const SLEEKDROPS_PLATFORM_ID = 'sleekdrops';

const PLATFORM_FILTER = `platform_id=eq.${SLEEKDROPS_PLATFORM_ID}`;

/** Data API filters for SleekDrops' published posts. */
export function postsFilter() {
  return `status=eq.published&${PLATFORM_FILTER}`;
}

/** Data API filters for SleekDrops' affiliate links. */
export function affiliateLinksFilter() {
  return PLATFORM_FILTER;
}
