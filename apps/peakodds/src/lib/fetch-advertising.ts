// Reads PunterGang's Advertising settings from the shared Supabase project
// every site reads. scripts/fetch-content.mjs runs it before every build and
// hands the settings to src/lib/offers.ts with the offers. The
// site_advertising table holds one row per platform, so the read keeps only
// PeakOdds' own through advertisingFilter().
import { advertisingFilter } from './content-source.ts';
import { selectAllRows, type ContentSource, type DataApiDeps } from './data-api.ts';
import { ADVERTISING_COLUMNS, parseAdvertising, type Advertising } from './offers.ts';

/** PeakOdds' Advertising settings, or no email and hidden open spaces when it has none. Fails on a malformed row. */
export async function fetchAdvertising(source: ContentSource, deps: DataApiDeps = {}): Promise<Advertising> {
  const rows = await selectAllRows(
    source,
    { table: 'site_advertising', columns: ADVERTISING_COLUMNS, filter: advertisingFilter(), orderBy: 'platform_id' },
    deps,
  );
  return parseAdvertising(rows);
}
