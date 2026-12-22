// What a finished build must hold for the calculator pages: every page in
// data/calculators.ts built on each of its editions, listed in the
// @astrojs/sitemap output, and carrying the robots tag isIndexable decides
// (lib/robots.ts). scripts/check-built-site.mjs reads the build into a
// BuiltSite and fails the build on any problem this returns.
import { calculatorHref, calculatorRoutes } from './calculator-pages.ts';
import { robotsMeta } from './robots.ts';

export interface BuiltSite {
  /** The built HTML at a site path such as '/au/multi-calculator', or null when nothing was built there. */
  readonly page: (path: string) => string | null;
  /** Every <loc> in the sitemap index's sitemaps. */
  readonly sitemapUrls: ReadonlySet<string>;
}

const LOC = /<loc>([^<]+)<\/loc>/g;
const ROBOTS_META = /<meta\s+name="robots"\s+content="([^"]*)"/;

/** Every <loc> in a sitemap or sitemap index, as written. */
export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(LOC)].map((match) => match[1].trim());
}

/** Each way the built calculator pages fall short, one line per problem; empty when every page is right. */
export function calculatorBuildProblems(site: BuiltSite, origin: URL, indexable: boolean): string[] {
  const expectedRobots = robotsMeta(indexable, { noindex: false });
  return calculatorRoutes().flatMap(({ edition, page }) => {
    const path = calculatorHref(edition.id, page);
    const html = site.page(path);
    if (html === null) return [`${path} was not built`];
    const robots = ROBOTS_META.exec(html)?.[1] ?? null;
    return [
      ...(site.sitemapUrls.has(new URL(path, origin).href) ? [] : [`${path} is not in the sitemap`]),
      ...(robots === expectedRobots ? [] : [`${path} has robots '${robots ?? 'none'}', expected '${expectedRobots ?? 'none'}'`]),
    ];
  });
}
