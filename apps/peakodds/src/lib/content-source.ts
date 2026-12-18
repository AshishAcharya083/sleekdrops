/**
 * Which rows of the shared content tables belong to PeakOdds. The `posts`,
 * `affiliate_links` and `site_advertising` tables in the shared Supabase
 * project hold every site's rows, keyed by platform_id, so every Data API read
 * the PeakOdds build makes of them carries these filters.
 *
 * Mirrors the role of apps/sleekdrops/src/lib/content-source.mjs, with
 * PeakOdds' platform id, and imports nothing from that app.
 */

// Mirrors apps/agent/src/platform/peakodds/index.ts (PEAKODDS_PLATFORM_ID).
export const PEAKODDS_PLATFORM_ID = 'peakodds';

const PLATFORM_FILTER = `platform_id=eq.${PEAKODDS_PLATFORM_ID}`;

/** Data API filters for PeakOdds' published posts. */
export function postsFilter(): string {
  return `${PLATFORM_FILTER}&status=eq.published`;
}

/** Data API filters for PeakOdds' affiliate links. */
export function affiliateLinksFilter(): string {
  return PLATFORM_FILTER;
}

/** Data API filters for PeakOdds' Advertising settings, its one site_advertising row. */
export function advertisingFilter(): string {
  return PLATFORM_FILTER;
}
