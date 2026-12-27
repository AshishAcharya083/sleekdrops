/**
 * Which rows of the shared content tables belong to this site. The `posts`,
 * `affiliate_links` and `deals` tables in Supabase hold every site's rows,
 * keyed by (platform_id, slug), so each Data API read in
 * scripts/fetch-content.mjs carries these filters.
 */

// Mirrors apps/agent/src/platform/sleekdrops/index.ts (SLEEKDROPS_PLATFORM_ID).
export const SLEEKDROPS_PLATFORM_ID = 'sleekdrops';

const PLATFORM_FILTER = `platform_id=eq.${SLEEKDROPS_PLATFORM_ID}`;
const UNDEFINED_COLUMN = '42703';
/** PostgREST's code for a table missing from its schema cache, and Postgres' own for one that does not exist. */
const MISSING_TABLE_CODES = new Set(['PGRST205', '42P01']);

/** Data API filters for SleekDrops' published posts. */
export function postsFilter() {
  return `status=eq.published&${PLATFORM_FILTER}`;
}

/** Data API filters for SleekDrops' affiliate links. */
export function affiliateLinksFilter() {
  return PLATFORM_FILTER;
}

/** Data API filters for SleekDrops' live deals; the build decides expiry and staleness itself (data/deals.ts). */
export function dealsFilter() {
  return `status=eq.live&${PLATFORM_FILTER}`;
}

/**
 * Splits the fetched deals into those the site can list and those whose /go/
 * link has no affiliate_links row. A deal's buy button goes through its /go/
 * link, so an unlinked deal is left out rather than shown with a dead button.
 */
export function listableDeals(deals, linkSlugs) {
  const listed = [];
  const unlinked = [];
  for (const deal of deals) (linkSlugs.has(deal.go_slug) ? listed : unlinked).push(deal);
  return { listed, unlinked };
}

/**
 * Whether the Data API answered a read of `table` with "no such table". Until
 * the agent's deals migration (apps/agent/src/db/migrations/036_deals.sql) has
 * run on the Supabase project the deals table does not exist, and the site has
 * no deals to list. Remove once that migration has run there.
 */
export function isTableNotCreatedYet(table, status, body) {
  if (status !== 404) return false;
  let error;
  try {
    error = JSON.parse(body);
  } catch {
    return false;
  }
  return (
    MISSING_TABLE_CODES.has(error?.code) &&
    typeof error.message === 'string' &&
    new RegExp(`\\b${table}\\b`).test(error.message)
  );
}

/**
 * The filters to read a table with when the Data API rejected `filters`
 * because the table has no platform_id column yet, or null for any other
 * failure. Until the agent's shared-content migration
 * (apps/agent/src/db/migrations/022_shared_content_store.sql) has run on the
 * Supabase project, the tables are keyed by slug alone and hold only
 * SleekDrops rows, so dropping the site filter reads exactly SleekDrops' rows.
 * Remove once that migration has run there.
 */
export function filtersBeforeSharedTables(status, body, filters) {
  const parts = filters.split('&');
  if (status !== 400 || !parts.includes(PLATFORM_FILTER)) return null;
  if (!reportsMissingPlatformColumn(body)) return null;
  return parts.filter((part) => part !== PLATFORM_FILTER).join('&');
}

function reportsMissingPlatformColumn(body) {
  let error;
  try {
    error = JSON.parse(body);
  } catch {
    return false;
  }
  return (
    error?.code === UNDEFINED_COLUMN &&
    typeof error.message === 'string' &&
    /\bplatform_id\b/.test(error.message)
  );
}
