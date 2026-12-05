/**
 * Which rows of the shared content tables belong to this site. The `posts`
 * and `affiliate_links` tables in Supabase hold every site's rows, keyed by
 * (platform_id, slug), so each Data API read in scripts/fetch-content.mjs
 * carries these filters.
 */

// Mirrors apps/agent/src/platform/sleekdrops/index.ts (SLEEKDROPS_PLATFORM_ID).
export const SLEEKDROPS_PLATFORM_ID = 'sleekdrops';

const PLATFORM_FILTER = `platform_id=eq.${SLEEKDROPS_PLATFORM_ID}`;
const UNDEFINED_COLUMN = '42703';

/** Data API filters for SleekDrops' published posts. */
export function postsFilter() {
  return `status=eq.published&${PLATFORM_FILTER}`;
}

/** Data API filters for SleekDrops' affiliate links. */
export function affiliateLinksFilter() {
  return PLATFORM_FILTER;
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
