// The addresses of a site's own pages, which no article may take.
//
// PunterGang serves an article at /<edition>/<slug>, beside its sport pages,
// its calculators and its standing pages, and an article at the address of a
// sport or a calculator stops the whole site from building. SleekDrops serves
// its articles under /blog/, where nothing else is.
import { PEAKODDS_PLATFORM_ID, PEAKODDS_SPORTS } from '../platform/peakodds/index.js';
import { slugify } from './contract.js';

/** Mirrors apps/peakodds/src/pages/[edition]; that app's edition-pages.test.ts asserts the same literals. */
const PUNTERGANG_PAGES: ReadonlySet<string> = new Set([
  ...PEAKODDS_SPORTS.map(slugify),
  'advertise',
  'best-betting-apps',
  'cookies',
  'privacy',
  'responsible-gambling',
]);

/** Every calculator page's address ends like this. Mirrors apps/peakodds/src/data/calculators.ts (CALCULATOR_PAGES). */
const PUNTERGANG_CALCULATOR = '-calculator';

/** Whether `slug` is the address of one of the site's own pages. */
export function isSitePage(platformId: string, slug: string): boolean {
  return platformId === PEAKODDS_PLATFORM_ID && (PUNTERGANG_PAGES.has(slug) || slug.endsWith(PUNTERGANG_CALCULATOR));
}
