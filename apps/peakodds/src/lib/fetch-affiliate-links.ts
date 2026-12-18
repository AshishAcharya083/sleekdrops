// Reads PeakOdds' affiliate links from the shared Supabase project every site
// reads. scripts/fetch-content.mjs runs it before every build and hands the
// rows to functions/go/[slug].js and, with their offers, to src/lib/offers.ts.
// The affiliate_links table holds every platform's rows, so each read keeps
// only PeakOdds' own through affiliateLinksFilter().
import { affiliateLinksFilter } from './content-source.ts';
import { selectAllRows, type ContentSource, type DataApiDeps } from './data-api.ts';
import { OFFER_LINK_COLUMNS, parseOfferLinkRow, type OfferLinkRow } from './offers.ts';

/**
 * Every PeakOdds `affiliate_links` row the publishable key can read, ordered
 * by slug. Fails on a malformed row, naming its slug and the column.
 */
export async function fetchAffiliateLinks(source: ContentSource, deps: DataApiDeps = {}): Promise<OfferLinkRow[]> {
  const rows = await selectAllRows(
    source,
    { table: 'affiliate_links', columns: OFFER_LINK_COLUMNS, filter: affiliateLinksFilter() },
    deps,
  );
  return rows.map(parseOfferLinkRow);
}
