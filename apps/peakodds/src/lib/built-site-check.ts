// What a finished build must hold. For the calculator pages: every page in
// data/calculators.ts built on each of its editions and on no other, listed
// in the @astrojs/sitemap output only where it exists, carrying the robots tag
// isIndexable decides (lib/robots.ts), the hreflang links and Sections nav
// state lib/calculator-pages.ts gives it, and a link to every calculator its
// hub table and related links name. For every page in the sitemap: a lastmod,
// and what search and link previews read - its edition's language, a title,
// description and canonical URL, Open Graph and X card tags with a share image
// the build holds, valid JSON-LD with its breadcrumbs (or, on an edition home,
// its WebSite and Organization), and hreflang links to its copy on every
// edition that has one. For every built post page: an og:image that is its own
// share image on the site's origin, never the image store its art came from.
// For every built page: no graphic block printed as raw JSON text instead of
// drawn. For a production build: an origin off pages.dev.
// scripts/check-built-site.mjs reads the build into a BuiltSite and fails the
// build on any problem these return.
import { MAIN_CALCULATOR_SLUG } from '../data/calculators.ts';
import { EDITIONS, editionHref, getEdition, isEditionId, type Edition } from '../data/editions.ts';
import {
  calculatorAlternates,
  calculatorHref,
  calculatorReference,
  calculatorRoutes,
  calculatorSectionCurrent,
  relatedCalculators,
  type CalculatorRoute,
} from './calculator-pages.ts';
import { isGraphicType } from './graphic-spec.ts';
import { editionAlternates, openGraphLocale } from './page-head.ts';
import { isRecord } from './posts.ts';
import { robotsMeta } from './robots.ts';
import { shareImageHref } from './share-image.ts';

export interface BuiltSite {
  /** The built HTML at a site path such as '/au/multi-calculator', or null when nothing was built there. */
  readonly page: (path: string) => string | null;
  /** Every <loc> in the sitemap index's sitemaps, with its <lastmod> or null for none. */
  readonly sitemap: ReadonlyMap<string, string | null>;
  /** Whether the build holds a file at a site path such as '/share/au/a-post.png'. */
  readonly hasFile: (path: string) => boolean;
  /** The site path of every built HTML page, such as '/au' or '/au/a-post'. */
  readonly pagePaths: readonly string[];
}

const LOC = /<loc>([^<]+)<\/loc>/g;
const URL_ENTRY = /<url>([\s\S]*?)<\/url>/g;
const LASTMOD = /<lastmod>([^<]+)<\/lastmod>/;
const W3C_DATE = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))?$/;
const HTML_LANG = /<html\b[^>]*\slang="([^"]*)"/;
const TITLE = /<title>([^<]*)<\/title>/;
const JSON_LD = /<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
const SHARE_TAGS = ['og:title', 'og:description', 'og:type', 'og:site_name', 'og:image:width', 'og:image:height', 'og:image:alt'];
const ROBOTS_META = /<meta\s+name="robots"\s+content="([^"]*)"/;
const LINK_TAG = /<link\b[^>]*>/g;
const ANCHOR_TAG = /<a\b[^>]*>/g;
const META_TAG = /<meta\b[^>]*>/g;
/** Markup whose content a reader never sees as text: scripts (ld+json included), styles, templates and comments. */
const UNSEEN_MARKUP = /<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;
const TAG = /<[^>]*>/g;
const CHARACTER_REFERENCE = /&(?:#(\d+)|#x([0-9a-f]+)|(quot|amp|lt|gt|apos|nbsp|ldquo|rdquo));/gi;
const NAMED_CHARACTERS: Readonly<Record<string, string>> = {
  quot: '"',
  amp: '&',
  lt: '<',
  gt: '>',
  apos: "'",
  nbsp: '\u00a0',
  ldquo: '\u201c',
  rdquo: '\u201d',
};
/**
 * The start of a JSON object up to its "type" value, with no nested object
 * before it. Quotes may be curly, as smartypants prints a block left in a
 * paragraph.
 */
const JSON_TYPE = /\{[^{}]*?["\u201c\u201d]type["\u201c\u201d]\s*:\s*["\u201c\u201d]([^"\u201c\u201d]+)["\u201c\u201d]/g;

/** Every <loc> in a sitemap or sitemap index, as written. */
export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(LOC)].map((match) => match[1].trim());
}

/** Every <url> of a sitemap: its <loc>, and its <lastmod> or null when it has none. */
export function sitemapEntries(xml: string): { readonly loc: string; readonly lastmod: string | null }[] {
  return [...xml.matchAll(URL_ENTRY)].flatMap((match) => {
    const loc = sitemapLocs(match[1])[0];
    return loc === undefined ? [] : [{ loc, lastmod: LASTMOD.exec(match[1])?.[1].trim() ?? null }];
  });
}

/**
 * A production build's origin must not be a pages.dev host: public/_headers
 * noindexes every pages.dev host, so a live site served there would de-list
 * itself. Empty for a preview build, which is meant to be noindexed.
 */
export function productionOriginProblems(origin: URL, indexable: boolean): string[] {
  if (!indexable) return [];
  const host = origin.hostname;
  if (host !== 'pages.dev' && !host.endsWith('.pages.dev')) return [];
  return [
    `PEAKODDS_SITE_URL is ${origin.origin}, a pages.dev address: the pages.dev noindex rule in public/_headers would de-list this production build. Serve production from its custom domain.`,
  ];
}

/** Each way the built calculator pages fall short, one line per problem; empty when every page is right. */
export function calculatorBuildProblems(site: BuiltSite, origin: URL, indexable: boolean): string[] {
  return [
    ...calculatorRoutes().flatMap((route) => builtPageProblems(site, origin, indexable, route)),
    ...strayPageProblems(site, origin),
  ];
}

/**
 * Each way a page in the sitemap falls short of what search and link previews
 * read, one line per problem; empty when every page is right. A page's
 * hreflang links are expected wherever another edition's sitemap lists the
 * same path under it.
 */
export function searchPageProblems(site: BuiltSite, origin: URL): string[] {
  return [...site.sitemap].flatMap(([url, lastmod]) => {
    const path = URL.parse(url)?.pathname ?? url;
    const edition = pathEdition(path);
    if (edition === null) return [`${path} is in the sitemap but under no edition`];
    const html = site.page(path);
    return [
      ...(lastmod !== null && W3C_DATE.test(lastmod) ? [] : [`${path} is in the sitemap with lastmod '${lastmod ?? 'none'}'`]),
      ...(html === null ? [`${path} is in the sitemap but was not built`] : builtSearchProblems(site, origin, path, edition, html)),
    ];
  });
}

/**
 * Each built post page (og:type article) whose og:image is not its own share
 * image, /share/<edition>/<slug>.png on the site's origin, or is one the build
 * does not hold. A social network reads that image from the site, so one on
 * another host would show readers a picture the site never vetted.
 */
export function postShareImageProblems(site: BuiltSite, origin: URL): string[] {
  return site.pagePaths.flatMap((path) => {
    const html = site.page(path);
    const [, editionId = '', slug = '', ...rest] = path.split('/');
    if (html === null || metaContent(html, 'property', 'og:type') !== 'article') return [];
    if (!isEditionId(editionId) || slug === '' || rest.length > 0) return [`${path} is a post page under no edition`];
    const expected = new URL(shareImageHref({ editionId, slug }), origin).href;
    const ogImage = metaContent(html, 'property', 'og:image');
    if (ogImage !== expected) return [`${path} has og:image '${ogImage ?? 'none'}', expected its own share image ${expected}`];
    return site.hasFile(new URL(expected).pathname) ? [] : [`${path} has og:image ${new URL(expected).pathname}, which the build does not hold`];
  });
}

/**
 * Each built page whose visible text holds a graphic block as raw JSON (an
 * object whose "type" is one of GRAPHIC_TYPES), as an article does when the
 * site has no renderer for the block or the fence lost its graphic tag.
 */
export function rawGraphicProblems(site: BuiltSite): string[] {
  return site.pagePaths.flatMap((path) => {
    const html = site.page(path);
    if (html === null) return [`${path} was not built`];
    const types = new Set(
      [...visibleText(html).matchAll(JSON_TYPE)].map((match) => match[1]).filter((type) => isGraphicType(type)),
    );
    return [...types].map((type) => `${path} shows a raw ${type} graphic block instead of drawing it`);
  });
}

function builtSearchProblems(site: BuiltSite, origin: URL, path: string, edition: Edition, html: string): string[] {
  const url = new URL(path, origin).href;
  const lang = HTML_LANG.exec(html)?.[1];
  const title = TITLE.exec(html)?.[1].trim();
  const description = metaContent(html, 'name', 'description');
  const canonical = links(html).find((tag) => attribute(tag, 'rel') === 'canonical');
  const canonicalHref = canonical === undefined ? undefined : attribute(canonical, 'href');
  const ogUrl = metaContent(html, 'property', 'og:url');
  const ogLocale = metaContent(html, 'property', 'og:locale');
  const twitterCard = metaContent(html, 'name', 'twitter:card');
  return [
    ...(lang === edition.locale ? [] : [`${path} has <html lang> '${lang ?? 'none'}', expected '${edition.locale}'`]),
    ...(title ? [] : [`${path} has no title`]),
    ...(description ? [] : [`${path} has no meta description`]),
    ...(canonicalHref === url ? [] : [`${path} has canonical URL '${canonicalHref ?? 'none'}', expected '${url}'`]),
    ...(ogUrl === url ? [] : [`${path} has og:url '${ogUrl ?? 'none'}', expected '${url}'`]),
    ...(ogLocale === openGraphLocale(edition) ? [] : [`${path} has og:locale '${ogLocale ?? 'none'}', expected '${openGraphLocale(edition)}'`]),
    ...SHARE_TAGS.filter((property) => !metaContent(html, 'property', property)).map((property) => `${path} has no ${property}`),
    ...(twitterCard === 'summary_large_image' ? [] : [`${path} has twitter:card '${twitterCard ?? 'none'}', expected 'summary_large_image'`]),
    ...shareImageProblems(site, origin, path, metaContent(html, 'property', 'og:image')),
    ...structuredDataProblems(path, edition, html),
    ...alternateProblems(site, origin, path, html),
  ];
}

/** The og:image must be an image on the site's origin that the build holds. */
function shareImageProblems(site: BuiltSite, origin: URL, path: string, content: string | undefined): string[] {
  if (!content) return [`${path} has no og:image`];
  const url = URL.parse(content);
  if (url === null || url.origin !== origin.origin) return [`${path} has og:image '${content}', which is not on ${origin.origin}`];
  return site.hasFile(url.pathname) ? [] : [`${path} has og:image ${url.pathname}, which the build does not hold`];
}

/** Every ld+json block must parse; an edition home names its WebSite and Organization, and every other page its BreadcrumbList. */
function structuredDataProblems(path: string, edition: Edition, html: string): string[] {
  const blocks = [...html.matchAll(JSON_LD)].map((match) => parseJson(match[1]));
  if (blocks.length === 0) return [`${path} has no ld+json`];
  if (blocks.some((block) => block === undefined)) return [`${path} has an ld+json block that is not valid JSON`];
  const types = new Set(blocks.flatMap(schemaTypes));
  const expected = path === editionHref(edition.id) ? ['WebSite', 'Organization'] : ['BreadcrumbList'];
  return expected.filter((type) => !types.has(type)).map((type) => `${path} has no ${type} ld+json`);
}

/** The page's hreflang links must name its copy on every edition the sitemap lists it under, with x-default, when there is more than one. */
function alternateProblems(site: BuiltSite, origin: URL, path: string, html: string): string[] {
  const segments = path.split('/').slice(2);
  const editions = EDITIONS.map((edition) => edition.id).filter((id) => site.sitemap.has(new URL(editionHref(id, ...segments), origin).href));
  const expected = editionAlternates(editions, ...segments).map(({ hreflang, href }) => `${hreflang} ${new URL(href, origin).href}`);
  const actual = hreflangLinks(html);
  return sameMembers(actual, expected) ? [] : [`${path} has hreflang [${actual.join(', ')}], expected [${expected.join(', ')}]`];
}

/** The edition a site path such as '/au/afl' sits under; null for a path under none. */
function pathEdition(path: string): Edition | null {
  const id = path.split('/')[1] ?? '';
  return isEditionId(id) ? getEdition(id) : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The @type of a JSON-LD block and of every node in its @graph. */
function schemaTypes(block: unknown): string[] {
  if (!isRecord(block)) return [];
  const type = block['@type'];
  const graph = block['@graph'];
  return [...(typeof type === 'string' ? [type] : []), ...(Array.isArray(graph) ? graph.flatMap(schemaTypes) : [])];
}

function metaContent(html: string, key: 'name' | 'property', value: string): string | undefined {
  const tag = [...html.matchAll(META_TAG)].map((match) => match[0]).find((candidate) => attribute(candidate, key) === value);
  return tag === undefined ? undefined : attribute(tag, 'content');
}

function links(html: string): string[] {
  return [...html.matchAll(LINK_TAG)].map((match) => match[0]);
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
    ...(site.sitemap.has(new URL(path, origin).href) ? [] : [`${path} is not in the sitemap`]),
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
        ...(site.sitemap.has(new URL(path, origin).href) ? [`${path} is in the sitemap, but the ${edition.id} edition has no such calculator`] : []),
      ]),
  );
}

/** The page's hreflang alternates as 'en-AU https://…' lines. */
function hreflangLinks(html: string): string[] {
  return links(html)
    .filter((tag) => attribute(tag, 'rel') === 'alternate' && attribute(tag, 'hreflang') !== undefined)
    .map((tag) => `${attribute(tag, 'hreflang')} ${attribute(tag, 'href')}`);
}

/** The page's text as a reader sees it: tags and unseen markup dropped, character references decoded. */
function visibleText(html: string): string {
  return html
    .replace(UNSEEN_MARKUP, '')
    .replace(TAG, '')
    .replace(CHARACTER_REFERENCE, (reference, decimal?: string, hex?: string, name?: string) => {
      if (name !== undefined) return NAMED_CHARACTERS[name.toLowerCase()] ?? reference;
      const codePoint = decimal !== undefined ? Number(decimal) : Number.parseInt(hex ?? '', 16);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : reference;
    });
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
