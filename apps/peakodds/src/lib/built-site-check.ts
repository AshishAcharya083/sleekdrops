// What a finished build must hold for the calculator pages: every page in
// data/calculators.ts built on each of its editions and on no other, listed
// in the @astrojs/sitemap output only where it exists, carrying the robots tag
// isIndexable decides (lib/robots.ts), the hreflang links and Sections nav
// state lib/calculator-pages.ts gives it, and a link to every calculator its
// hub table and related links name. scripts/check-built-site.mjs reads the
// build into a BuiltSite and fails the build on any problem this returns.
import { MAIN_CALCULATOR_SLUG } from '../data/calculators.ts';
import { EDITIONS } from '../data/editions.ts';
import {
  calculatorAlternates,
  calculatorHref,
  calculatorReference,
  calculatorRoutes,
  calculatorSectionCurrent,
  relatedCalculators,
  type CalculatorRoute,
} from './calculator-pages.ts';
import { robotsMeta } from './robots.ts';

export interface BuiltSite {
  /** The built HTML at a site path such as '/au/multi-calculator', or null when nothing was built there. */
  readonly page: (path: string) => string | null;
  /** Every <loc> in the sitemap index's sitemaps. */
  readonly sitemapUrls: ReadonlySet<string>;
}

const LOC = /<loc>([^<]+)<\/loc>/g;
const ROBOTS_META = /<meta\s+name="robots"\s+content="([^"]*)"/;
const LINK_TAG = /<link\b[^>]*>/g;
const ANCHOR_TAG = /<a\b[^>]*>/g;

/** Every <loc> in a sitemap or sitemap index, as written. */
export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(LOC)].map((match) => match[1].trim());
}

/** Each way the built calculator pages fall short, one line per problem; empty when every page is right. */
export function calculatorBuildProblems(site: BuiltSite, origin: URL, indexable: boolean): string[] {
  return [
    ...calculatorRoutes().flatMap((route) => builtPageProblems(site, origin, indexable, route)),
    ...strayPageProblems(site, origin),
  ];
}

function builtPageProblems(site: BuiltSite, origin: URL, indexable: boolean, { edition, page }: CalculatorRoute): string[] {
  const path = calculatorHref(edition.id, page);
  const html = site.page(path);
  if (html === null) return [`${path} was not built`];

  const expectedRobots = robotsMeta(indexable, { noindex: false });
  const robots = ROBOTS_META.exec(html)?.[1] ?? null;
  const hreflang = hreflangLinks(html);
  const expectedHreflang = calculatorAlternates(page.slug).map(({ hreflang: lang, href }) => `${lang} ${new URL(href, origin).href}`);
  const navCurrent = calculatorSectionCurrent(edition.id, path);
  const hubHref = calculatorHref(edition.id, { slug: MAIN_CALCULATOR_SLUG });
  const linked = new Set(anchors(html).map((tag) => attribute(tag, 'href')));
  const shouldLink = [
    ...(page.layout === 'hub' ? calculatorReference(edition.id) : []),
    ...relatedCalculators(edition.id, page),
  ].map((link) => link.href);

  return [
    ...(site.sitemapUrls.has(new URL(path, origin).href) ? [] : [`${path} is not in the sitemap`]),
    ...(robots === expectedRobots ? [] : [`${path} has robots '${robots ?? 'none'}', expected '${expectedRobots ?? 'none'}'`]),
    ...(sameMembers(hreflang, expectedHreflang)
      ? []
      : [`${path} has hreflang [${hreflang.join(', ')}], expected [${expectedHreflang.join(', ')}]`]),
    ...(anchors(html).some((tag) => attribute(tag, 'href') === hubHref && attribute(tag, 'aria-current') === navCurrent)
      ? []
      : [`${path} does not mark the Sections nav's Bet calculator link aria-current="${navCurrent}"`]),
    ...[...new Set(shouldLink)].filter((href) => !linked.has(href)).map((href) => `${path} does not link ${href}`),
  ];
}

/** A calculator page built, or listed in the sitemap, on an edition data/calculators.ts does not give it. */
function strayPageProblems(site: BuiltSite, origin: URL): string[] {
  const routes = calculatorRoutes();
  const listed = new Set(routes.map(({ edition, page }) => calculatorHref(edition.id, page)));
  const slugs = [...new Set(routes.map(({ page }) => page.slug))];
  return EDITIONS.flatMap((edition) =>
    slugs
      .map((slug) => calculatorHref(edition.id, { slug }))
      .filter((path) => !listed.has(path))
      .flatMap((path) => [
        ...(site.page(path) === null ? [] : [`${path} was built, but the ${edition.id} edition has no such calculator`]),
        ...(site.sitemapUrls.has(new URL(path, origin).href) ? [`${path} is in the sitemap, but the ${edition.id} edition has no such calculator`] : []),
      ]),
  );
}

/** The page's hreflang alternates as 'en-AU https://…' lines. */
function hreflangLinks(html: string): string[] {
  return [...html.matchAll(LINK_TAG)]
    .map((match) => match[0])
    .filter((tag) => attribute(tag, 'rel') === 'alternate' && attribute(tag, 'hreflang') !== undefined)
    .map((tag) => `${attribute(tag, 'hreflang')} ${attribute(tag, 'href')}`);
}

function anchors(html: string): string[] {
  return [...html.matchAll(ANCHOR_TAG)].map((match) => match[0]);
}

function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
}

function sameMembers(actual: readonly string[], expected: readonly string[]): boolean {
  return [...actual].sort().join('\n') === [...expected].sort().join('\n');
}
