/**
 * Each site's accent in the admin panel, by the site id GET /api/platforms
 * sends. The shell sets it as data-site-accent on its root, and styles.css
 * turns it into --accent, --accent-soft and --on-accent for every tab.
 */
export type SiteAccent = 'cherry' | 'flare' | 'ink';

const SITE_ACCENTS: ReadonlyMap<string, SiteAccent> = new Map([
  ['sleekdrops', 'cherry'],
  ['peakodds', 'flare'],
]);

/** A site with no accent of its own, or no site yet, falls back to ink. */
export const siteAccent = (id: string | null | undefined): SiteAccent =>
  SITE_ACCENTS.get(id ?? '') ?? 'ink';
