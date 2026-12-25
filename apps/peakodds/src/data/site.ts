export const SITE_NAME = 'PunterGang';

// Mirrors apps/agent/src/platform/peakodds/index.ts (peakoddsSeed.platform.bylineName):
// every PunterGang piece publishes under the editorial team. A post's stored
// author is the agent's voice id, never a name to print. site.test.ts and the
// agent's peakodds.test.ts assert the same literal.
export const BYLINE_NAME = `${SITE_NAME} Editorial Team`;

export const SITE_DESCRIPTION =
  'Independent sports-betting previews and plain-English guides, with every price shown as the chance it implies. No bookmaker links, no promotions.';

// Mirrors apps/agent/src/platform/peakodds/index.ts (peakoddsSeed.platform.categories):
// a post's sport is one of the agent's categories, and every one gets a sport
// page and a place in the sports index, published or not. site.test.ts and the
// agent's peakodds.test.ts assert the same literals.
export const SITE_SPORTS: readonly string[] = [
  'AFL',
  'NRL',
  'Cricket',
  'Football',
  'Rugby Union',
  'Basketball',
  'Tennis',
  'Golf',
  'NFL',
  'Combat Sports',
];

/** The logo mark crawlers take for the site's Organization: the header's ticket. */
export const SITE_LOGO_PATH = '/brand/puntergang-logo.svg';

/**
 * The day the pages built from this code alone last changed in substance:
 * the calculators, the trust and Advertise pages, and a sport or edition page
 * with no posts yet. It is their sitemap lastmod, so move it on whenever their
 * copy changes, and never for a change that leaves what they say alone.
 */
export const FIXED_PAGES_UPDATED = '2026-12-25';
