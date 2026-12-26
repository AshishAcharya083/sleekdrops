// The addresses PunterGang keeps for its own pages. It serves an article at
// /<edition>/<slug>, beside its sport pages, its calculators and its standing
// pages, and an article at the address of a sport or a calculator stops the
// whole site from building. content/sitePages.ts keeps articles off them.
import { slugify } from '../../content/contract.js';
import { PEAKODDS_SPORTS } from './index.js';

/** The addresses of a site's own pages, beside its articles. */
export interface SitePages {
  slugs: readonly string[];
  /** How the address of every page not listed in `slugs` ends. */
  suffix: string;
}

/**
 * Mirrors apps/peakodds/src/lib/edition-pages.ts (STANDING_PAGES) and, for the
 * ending, apps/peakodds/src/data/calculators.ts (CALCULATOR_PAGES). That app's
 * edition-pages.test.ts asserts the same literals.
 */
export const PEAKODDS_SITE_PAGES: SitePages = {
  slugs: [
    ...PEAKODDS_SPORTS.map(slugify),
    'advertise',
    'best-betting-apps',
    'cookies',
    'privacy',
    'responsible-gambling',
  ],
  suffix: '-calculator',
};
