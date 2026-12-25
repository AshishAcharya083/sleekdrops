/**
 * Each site's mark in the admin panel, by the site id GET /api/platforms
 * sends. Resolved with `new URL(..., import.meta.url)` so Vite bundles the
 * file as an asset and this module stays plain TypeScript.
 */
const SITE_MARKS: ReadonlyMap<string, string> = new Map([
  ['sleekdrops', new URL('./brand/sleekdrops-mark.svg', import.meta.url).href],
  ['peakodds', new URL('./brand/puntergang-logo.svg', import.meta.url).href],
]);

/** The URL of the site's mark image, or null for a site with no mark of its own. */
export const siteMark = (id: string): string | null => SITE_MARKS.get(id) ?? null;
