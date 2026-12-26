// The standing pages every edition has beside its articles, its sports and its
// calculators, by the path segments their routes read.
import { TRUST_PAGES } from '../data/trust-pages.ts';
import { ADVERTISE_SEGMENT } from './advertise.ts';
import { BETTING_APPS_SEGMENT } from './betting-app-pages.ts';

/** Mirrors apps/agent/src/platform/peakodds/sitePages.ts (PEAKODDS_SITE_PAGES), which gives no article such an address. */
export const STANDING_PAGES: readonly string[] = [
  ADVERTISE_SEGMENT,
  BETTING_APPS_SEGMENT,
  ...TRUST_PAGES.map(({ id }) => id),
];
