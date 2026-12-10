// Reads PeakOdds' affiliate links from the shared Supabase project every site
// reads. scripts/fetch-content.mjs runs it before every build and hands the
// rows to functions/go/[slug].js. The affiliate_links table holds every
// platform's rows, so each read keeps only PeakOdds' own through
// affiliateLinksFilter().
import { affiliateLinksFilter } from './content-source.ts';
import { selectAllRows, type ContentSource, type DataApiDeps } from './data-api.ts';
import type { GoLinkRow } from './go-redirect.ts';
import { isRecord } from './posts.ts';

// Exactly the columns a GoLinkRow is built from; platform scoping comes from
// affiliateLinksFilter(), and no other column reaches the generated module.
const AFFILIATE_LINK_COLUMNS = 'slug,default_url,expires_at';

/** Every PeakOdds `affiliate_links` row the publishable key can read, ordered by slug. Fails on a malformed row. */
export async function fetchAffiliateLinks(source: ContentSource, deps: DataApiDeps = {}): Promise<GoLinkRow[]> {
  const rows = await selectAllRows(
    source,
    { table: 'affiliate_links', columns: AFFILIATE_LINK_COLUMNS, filter: affiliateLinksFilter() },
    deps,
  );
  return rows.map(parseAffiliateLinkRow);
}

function parseAffiliateLinkRow(row: unknown, index: number): GoLinkRow {
  if (!isRecord(row)) throw new Error(`PeakOdds affiliate_links row ${index} is not an object`);
  const { slug, default_url, expires_at } = row;
  if (typeof slug !== 'string' || slug === '') throw new Error(`PeakOdds affiliate_links row ${index} has no slug`);
  const invalid = (column: string, expected: string): Error =>
    new Error(`PeakOdds affiliate link '${slug}' has an invalid ${column}: expected ${expected}`);
  if (typeof default_url !== 'string') throw invalid('default_url', 'text');
  if (expires_at === null || expires_at === undefined) return { slug, default_url, expires_at: null };
  if (typeof expires_at !== 'string' || Number.isNaN(Date.parse(expires_at))) throw invalid('expires_at', 'a timestamp');
  return { slug, default_url, expires_at };
}
