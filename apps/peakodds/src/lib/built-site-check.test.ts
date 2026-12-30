import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editionHref } from '../data/editions.ts';
import {
  calculatorBuildProblems,
  postShareImageProblems,
  productionOriginProblems,
  rawGraphicProblems,
  searchPageProblems,
  sitemapEntries,
  sitemapLocs,
  type BuiltSite,
} from './built-site-check.ts';
import {
  calculatorAlternates,
  calculatorHref,
  calculatorReference,
  calculatorRoutes,
  calculatorSectionCurrent,
  relatedCalculators,
  type CalculatorRoute,
} from './calculator-pages.ts';

const ORIGIN = new URL('https://site.test');
const ROUTES = new Map(calculatorRoutes().map((route) => [calculatorHref(route.edition.id, route.page), route]));
const PATHS = [...ROUTES.keys()];

interface PageFaults {
  readonly robots?: string | null;
  readonly hreflang?: readonly { readonly hreflang: string; readonly href: string }[];
  readonly navCurrent?: string | null;
  readonly unlinked?: string;
}

/** A calculator page as the build writes it: robots tag, hreflang links, the Sections nav link and its table and related links. */
function page({ edition, page }: CalculatorRoute, faults: PageFaults = {}): string {
  const path = calculatorHref(edition.id, page);
  const robots = faults.robots === undefined ? null : faults.robots;
  const alternates = faults.hreflang ?? calculatorAlternates(page.slug).map((alternate) => ({ ...alternate, href: new URL(alternate.href, ORIGIN).href }));
  const navCurrent = faults.navCurrent === undefined ? calculatorSectionCurrent(edition.id, path) : faults.navCurrent;
  const links = [...(page.layout === 'hub' ? calculatorReference(edition.id) : []), ...relatedCalculators(edition.id, page)]
    .map((link) => link.href)
    .filter((href) => href !== faults.unlinked);
  return [
    '<html><head><title>x</title>',
    robots === null ? '' : `<meta name="robots" content="${robots}">`,
    ...alternates.map((alternate) => `<link rel="alternate" hreflang="${alternate.hreflang}" href="${alternate.href}">`),
    '</head><body><nav>',
    `<a class="sec-link" href="/${edition.id}/bet-calculator"${navCurrent === null ? '' : ` aria-current="${navCurrent}"`} data-astro-cid-x>Bet calculator</a>`,
    '</nav>',
    ...links.map((href) => `<a href="${href}">calculator</a>`),
    '</body></html>',
  ].join('');
}

interface Changes {
  /** The robots tag every page carries, or null for none. */
  readonly robots?: string | null;
  /** One page built with these faults. */
  readonly odd?: { readonly path: string } & PageFaults;
  readonly missing?: string;
  readonly unlisted?: string;
  /** A page built and listed in the sitemap, though its edition has no such calculator. */
  readonly stray?: string;
}

function builtSite({ robots = null, odd, missing, unlisted, stray }: Changes = {}): BuiltSite {
  const strayRoute = calculatorRoutes()[0];
  return {
    page: (path) => {
      if (path === stray) return page(strayRoute);
      const route = ROUTES.get(path);
      if (!route || path === missing) return null;
      return page(route, path === odd?.path ? { robots, ...odd } : { robots });
    },
    sitemap: new Map(
      [...PATHS.filter((path) => path !== unlisted), ...(stray ? [stray] : [])].map((path) => [new URL(path, ORIGIN).href, '2026-12-01']),
    ),
    hasFile: () => false,
    pagePaths: PATHS,
  };
}

test('a production build passes with every calculator page built, in the sitemap and indexable', () => {
  assert.deepEqual(calculatorBuildProblems(builtSite(), ORIGIN, true), []);
});

test('a preview build passes only when every calculator page is noindexed', () => {
  assert.deepEqual(calculatorBuildProblems(builtSite({ robots: 'noindex, nofollow' }), ORIGIN, false), []);
  const flexiIndexable = { path: '/au/flexi-calculator', robots: null };
  assert.deepEqual(calculatorBuildProblems(builtSite({ robots: 'noindex, nofollow', odd: flexiIndexable }), ORIGIN, false), [
    "/au/flexi-calculator has robots 'none', expected 'noindex, nofollow'",
  ]);
});

test('a calculator page left unbuilt, out of the sitemap or noindexed on production is named', () => {
  assert.deepEqual(calculatorBuildProblems(builtSite({ missing: '/global/lucky-15-calculator' }), ORIGIN, true), [
    '/global/lucky-15-calculator was not built',
  ]);
  assert.deepEqual(calculatorBuildProblems(builtSite({ unlisted: '/au/same-game-multi-calculator' }), ORIGIN, true), [
    '/au/same-game-multi-calculator is not in the sitemap',
  ]);
  assert.deepEqual(calculatorBuildProblems(builtSite({ odd: { path: '/global/each-way-calculator', robots: 'noindex' } }), ORIGIN, true), [
    "/global/each-way-calculator has robots 'noindex', expected 'none'",
  ]);
});

test('a Global-only calculator built or listed in the sitemap on the AU edition is named', () => {
  assert.deepEqual(calculatorBuildProblems(builtSite({ stray: '/au/single-calculator' }), ORIGIN, true), [
    '/au/single-calculator was built, but the au edition has no such calculator',
    '/au/single-calculator is in the sitemap, but the au edition has no such calculator',
  ]);
});

test('hreflang links that disagree with the editions a page is on are named', () => {
  const toAu = [{ hreflang: 'en-AU', href: 'https://site.test/au/yankee-calculator' }];
  assert.deepEqual(calculatorBuildProblems(builtSite({ odd: { path: '/global/yankee-calculator', hreflang: toAu } }), ORIGIN, true), [
    '/global/yankee-calculator has hreflang [en-AU https://site.test/au/yankee-calculator], expected []',
  ]);
  assert.deepEqual(calculatorBuildProblems(builtSite({ odd: { path: '/au/dutching-calculator', hreflang: [] } }), ORIGIN, true), [
    '/au/dutching-calculator has hreflang [], expected [en-AU https://site.test/au/dutching-calculator, en-GB https://site.test/global/dutching-calculator, x-default https://site.test/global/dutching-calculator]',
  ]);
});

test('a page whose Sections nav does not mark the Bet calculator link current is named', () => {
  assert.deepEqual(calculatorBuildProblems(builtSite({ odd: { path: '/global/single-calculator', navCurrent: null } }), ORIGIN, true), [
    '/global/single-calculator does not mark the Sections nav\'s Bet calculator link aria-current="true"',
  ]);
  assert.deepEqual(calculatorBuildProblems(builtSite({ odd: { path: '/au/bet-calculator', navCurrent: 'true' } }), ORIGIN, true), [
    '/au/bet-calculator does not mark the Sections nav\'s Bet calculator link aria-current="page"',
  ]);
});

test('a hub or page missing a link its table or related calculators name is named', () => {
  assert.deepEqual(
    calculatorBuildProblems(builtSite({ odd: { path: '/global/bet-calculator', unlinked: '/global/trixie-calculator' } }), ORIGIN, true),
    ['/global/bet-calculator does not link /global/trixie-calculator'],
  );
  assert.deepEqual(
    calculatorBuildProblems(builtSite({ odd: { path: '/au/bet-calculator', unlinked: '/au/dutching-calculator' } }), ORIGIN, true),
    ['/au/bet-calculator does not link /au/dutching-calculator'],
  );
});

test('every calculator page on each of its editions is checked', () => {
  for (const path of ['/au/flexi-calculator', '/au/dutching-calculator', '/global/dutching-calculator', '/global/goliath-calculator', '/global/single-calculator']) {
    assert.ok(PATHS.includes(path), path);
  }
  assert.ok(!PATHS.includes('/global/flexi-calculator') && !PATHS.includes('/au/trixie-calculator'));
});

const SHARE_IMAGE = 'https://site.test/share/puntergang.png';

/** What one page of the search fake is built with, each part replaceable by a fault; null leaves the part out. */
interface SearchParts {
  readonly lang: string;
  readonly title: string | null;
  readonly description: string | null;
  readonly canonical: string | null;
  readonly ogLocale: string;
  readonly ogImage: string | null;
  readonly twitterCard: string;
  readonly jsonLd: readonly string[];
  readonly hreflang: readonly (readonly [string, string])[];
}

const BREADCRUMBS = JSON.stringify({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [] });
const HOME_GRAPH = JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'Organization' }, { '@type': 'WebSite' }] });

/** A page as the build writes it, with every tag the search check reads. */
function searchHtml(path: string, faults: Partial<SearchParts>): string {
  const url = new URL(path, ORIGIN).href;
  const au = path.startsWith('/au');
  const home = path === '/au' || path === '/global';
  const segments = path.split('/').slice(2);
  const dual = SEARCH_PATHS.includes(`/au${segments.map((segment) => `/${segment}`).join('')}`) && SEARCH_PATHS.includes(editionHref('global', ...segments));
  const parts: SearchParts = {
    lang: au ? 'en-AU' : 'en-GB',
    title: 'AFL betting previews and tips | PunterGang Australia',
    description: 'AFL previews and tips.',
    canonical: url,
    ogLocale: au ? 'en_AU' : 'en_GB',
    ogImage: SHARE_IMAGE,
    twitterCard: 'summary_large_image',
    jsonLd: [home ? HOME_GRAPH : BREADCRUMBS],
    hreflang: dual
      ? [
          ['en-AU', new URL(editionHref('au', ...segments), ORIGIN).href],
          ['en-GB', new URL(editionHref('global', ...segments), ORIGIN).href],
          ['x-default', new URL(editionHref('global', ...segments), ORIGIN).href],
        ]
      : [],
    ...faults,
  };
  const meta = (key: string, value: string, content: string | null): string => (content === null ? '' : `<meta ${key}="${value}" content="${content}">`);
  return [
    `<!doctype html><html lang="${parts.lang}" data-backdrop="plain"><head>`,
    parts.title === null ? '' : `<title>${parts.title}</title>`,
    meta('name', 'description', parts.description),
    parts.canonical === null ? '' : `<link rel="canonical" href="${parts.canonical}">`,
    ...parts.hreflang.map(([lang, href]) => `<link rel="alternate" hreflang="${lang}" href="${href}">`),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:title', parts.title),
    meta('property', 'og:description', parts.description),
    meta('property', 'og:url', parts.canonical),
    meta('property', 'og:site_name', 'PunterGang'),
    meta('property', 'og:locale', parts.ogLocale),
    meta('property', 'og:image', parts.ogImage),
    meta('property', 'og:image:width', '1200'),
    meta('property', 'og:image:height', '630'),
    meta('property', 'og:image:alt', 'The PunterGang ticket logo'),
    meta('name', 'twitter:card', parts.twitterCard),
    ...parts.jsonLd.map((json) => `<script type="application/ld+json">${json}</script>`),
    '</head><body></body></html>',
  ].join('');
}

/** Both edition homes, a sport page on both editions and a post on AU only. */
const SEARCH_PATHS = ['/au', '/global', '/au/afl', '/global/afl', '/au/a-post'];

interface SearchChanges {
  /** Pages built with these faults, by path. */
  readonly faults?: Readonly<Record<string, Partial<SearchParts>>>;
  /** Sitemap lastmods that differ from a valid day, by path. */
  readonly lastmods?: Readonly<Record<string, string | null>>;
  /** Paths listed in the sitemap but never built. */
  readonly unbuilt?: readonly string[];
  /** Paths listed in the sitemap beside SEARCH_PATHS. */
  readonly listed?: readonly string[];
  readonly files?: readonly string[];
}

function searchSite({ faults = {}, lastmods = {}, unbuilt = [], listed = [], files = ['/share/puntergang.png'] }: SearchChanges = {}): BuiltSite {
  const paths = [...SEARCH_PATHS, ...listed];
  return {
    page: (path) => (paths.includes(path) && !unbuilt.includes(path) ? searchHtml(path, faults[path] ?? {}) : null),
    sitemap: new Map(paths.map((path) => [new URL(path, ORIGIN).href, Object.hasOwn(lastmods, path) ? lastmods[path] : '2026-12-20'])),
    hasFile: (path) => files.includes(path),
    pagePaths: paths.filter((path) => !unbuilt.includes(path)),
  };
}

test('a build passes when every sitemap page carries its lastmod, language, meta, share tags, image, JSON-LD and hreflang', () => {
  assert.deepEqual(searchPageProblems(searchSite(), ORIGIN), []);
});

test('a sitemap page with no lastmod, or one that is no date, is named', () => {
  assert.deepEqual(searchPageProblems(searchSite({ lastmods: { '/au/afl': null, '/au/a-post': 'yesterday' } }), ORIGIN), [
    "/au/afl is in the sitemap with lastmod 'none'",
    "/au/a-post is in the sitemap with lastmod 'yesterday'",
  ]);
});

test('a sitemap page that was not built, or sits under no edition, is named', () => {
  assert.deepEqual(searchPageProblems(searchSite({ unbuilt: ['/au/a-post'], listed: ['/about'] }), ORIGIN), [
    '/au/a-post is in the sitemap but was not built',
    '/about is in the sitemap but under no edition',
  ]);
});

test('a page missing its title, description or canonical URL, or in the wrong language, is named', () => {
  const faults = {
    '/au/a-post': { title: null, description: null },
    '/global/afl': { canonical: 'https://site.test/au/afl', lang: 'en-GB' },
    '/au': { lang: 'en-GB', ogLocale: 'en_GB' },
  };
  assert.deepEqual(searchPageProblems(searchSite({ faults }), ORIGIN), [
    "/au has <html lang> 'en-GB', expected 'en-AU'",
    "/au has og:locale 'en_GB', expected 'en_AU'",
    "/global/afl has canonical URL 'https://site.test/au/afl', expected 'https://site.test/global/afl'",
    "/global/afl has og:url 'https://site.test/au/afl', expected 'https://site.test/global/afl'",
    '/au/a-post has no title',
    '/au/a-post has no meta description',
    '/au/a-post has no og:title',
    '/au/a-post has no og:description',
  ]);
});

test('a page with no og:image, an image the build lacks or one on another host, or no large X card, is named', () => {
  const faults = {
    '/au': { ogImage: null },
    '/global': { ogImage: 'https://site.test/share/global/missing.png' },
    '/au/afl': { ogImage: 'https://cdn.example/share/puntergang.png' },
    '/au/a-post': { twitterCard: 'summary' },
  };
  assert.deepEqual(searchPageProblems(searchSite({ faults }), ORIGIN), [
    '/au has no og:image',
    '/global has og:image /share/global/missing.png, which the build does not hold',
    "/au/afl has og:image 'https://cdn.example/share/puntergang.png', which is not on https://site.test",
    "/au/a-post has twitter:card 'summary', expected 'summary_large_image'",
  ]);
});

test('a page with no ld+json, a block that is not JSON, or without its breadcrumbs or site details, is named', () => {
  const faults = {
    '/au': { jsonLd: [BREADCRUMBS] },
    '/global': { jsonLd: [] },
    '/au/afl': { jsonLd: [BREADCRUMBS, '{"@type": "WebSite",'] },
    '/au/a-post': { jsonLd: [JSON.stringify({ '@context': 'https://schema.org', '@type': 'Article' })] },
  };
  assert.deepEqual(searchPageProblems(searchSite({ faults }), ORIGIN), [
    '/au has no WebSite ld+json',
    '/au has no Organization ld+json',
    '/global has no ld+json',
    '/au/afl has an ld+json block that is not valid JSON',
    '/au/a-post has no BreadcrumbList ld+json',
  ]);
});

test('a page on both editions without hreflang links to both and x-default, or a one-edition page with some, is named', () => {
  const toGlobal = [['en-GB', 'https://site.test/global/a-post'] as const];
  const faults = { '/global/afl': { hreflang: [] }, '/au/a-post': { hreflang: toGlobal } };
  assert.deepEqual(searchPageProblems(searchSite({ faults }), ORIGIN), [
    '/global/afl has hreflang [], expected [en-AU https://site.test/au/afl, en-GB https://site.test/global/afl, x-default https://site.test/global/afl]',
    '/au/a-post has hreflang [en-GB https://site.test/global/a-post], expected []',
  ]);
});

test('sitemap locations are read from a sitemap index and a sitemap as written', () => {
  assert.deepEqual(
    sitemapLocs(
      '<?xml version="1.0"?><sitemapindex><sitemap><loc>https://site.test/sitemap-0.xml</loc></sitemap><sitemap><loc> https://site.test/sitemap-1.xml </loc></sitemap></sitemapindex>',
    ),
    ['https://site.test/sitemap-0.xml', 'https://site.test/sitemap-1.xml'],
  );
  assert.deepEqual(sitemapLocs('<urlset><url><loc>https://site.test/au</loc></url></urlset>'), ['https://site.test/au']);
});

test('sitemap entries are read with their lastmod, or null where a URL has none', () => {
  assert.deepEqual(
    sitemapEntries(
      '<urlset><url><loc>https://site.test/au</loc><lastmod>2026-12-20</lastmod></url><url><loc>https://site.test/au/cookies</loc></url></urlset>',
    ),
    [
      { loc: 'https://site.test/au', lastmod: '2026-12-20' },
      { loc: 'https://site.test/au/cookies', lastmod: null },
    ],
  );
});

/** Built pages with the given bodies, each in a page shell with an ld+json script. */
function bodySite(bodies: Readonly<Record<string, string>>): BuiltSite {
  return {
    page: (path) =>
      Object.hasOwn(bodies, path)
        ? `<html><head><script type="application/ld+json">{"@type":"Article","type":"steps"}</script></head><body>${bodies[path]}</body></html>`
        : null,
    sitemap: new Map(),
    hasFile: () => false,
    pagePaths: Object.keys(bodies),
  };
}

test('pages whose graphics are drawn, or whose markup only names a graphic type, pass', () => {
  const site = bodySite({
    '/au/drawn': '<figure class="graphic" data-graphic="key-takeaways"><figcaption>Key takeaways</figcaption></figure>',
    '/au/prose': '<p>Read the "type" of bet first: {a, b} are your legs.</p>',
    '/au/unknown-type': '<pre><code>{"type":"pie-chart","title":"x"}</code></pre>',
  });
  assert.deepEqual(rawGraphicProblems(site), []);
});

test('a page printing a known graphic block as raw text is named, however its markup splits or escapes the JSON', () => {
  const site = bodySite({
    '/global/code-block': '<pre><code class="language-graphic">{"type":"key-takeaways","title":"Key takeaways","alt":"Five points"}</code></pre>',
    '/au/escaped': '<p>{&quot;type&quot;: &#34;stat-tiles&#x22;, "title": "Form"}</p>',
    '/au/highlighted': '<pre><span>{</span><span>"type"</span><span>:</span> <span>"steps"</span>}<span>{"title":"x","type":"steps"}</span></pre>',
    '/global/paragraph': '<p>{\u201ctype\u201d:\u201cstat-tiles\u201d,\u201ctitle\u201d:\u201cForm\u201d}</p>',
    '/au/paragraph-entities': '<p>{&ldquo;type&rdquo;: &#8220;key-takeaways&#8221;}</p>',
  });
  assert.deepEqual(rawGraphicProblems(site), [
    '/global/code-block shows a raw key-takeaways graphic block instead of drawing it',
    '/au/escaped shows a raw stat-tiles graphic block instead of drawing it',
    '/au/highlighted shows a raw steps graphic block instead of drawing it',
    '/global/paragraph shows a raw stat-tiles graphic block instead of drawing it',
    '/au/paragraph-entities shows a raw key-takeaways graphic block instead of drawing it',
  ]);
});

/** Built pages with these og:type and og:image tags, and the share images the build holds. */
function shareImageSite(pages: Readonly<Record<string, readonly [type: string, image: string | null]>>, files: readonly string[]): BuiltSite {
  return {
    page: (path) => {
      if (!Object.hasOwn(pages, path)) return null;
      const [type, image] = pages[path];
      const imageTag = image === null ? '' : `<meta property="og:image" content="${image}">`;
      return `<html><head><meta property="og:type" content="${type}">${imageTag}</head><body></body></html>`;
    },
    sitemap: new Map(),
    hasFile: (path) => files.includes(path),
    pagePaths: Object.keys(pages),
  };
}

test("every post page shares its own share image on the site's origin, and other pages are left to the search check", () => {
  const site = shareImageSite(
    {
      '/au/a-post': ['article', 'https://site.test/share/au/a-post.png'],
      '/global/a-post': ['article', 'https://site.test/share/global/a-post.png'],
      '/au': ['website', 'https://site.test/share/puntergang.png'],
    },
    ['/share/au/a-post.png', '/share/global/a-post.png'],
  );
  assert.deepEqual(postShareImageProblems(site, ORIGIN), []);
});

test("a post page sharing the image store's art, another page's image, none, or one the build lacks is named", () => {
  const site = shareImageSite(
    {
      '/au/store': ['article', 'https://store.example/storage/v1/object/public/images/peakodds/store.png'],
      '/au/borrowed': ['article', 'https://site.test/share/au/other-post.png'],
      '/au/bare': ['article', null],
      '/global/unrendered': ['article', 'https://site.test/share/global/unrendered.png'],
    },
    ['/share/au/other-post.png'],
  );
  assert.deepEqual(postShareImageProblems(site, ORIGIN), [
    "/au/store has og:image 'https://store.example/storage/v1/object/public/images/peakodds/store.png', expected its own share image https://site.test/share/au/store.png",
    "/au/borrowed has og:image 'https://site.test/share/au/other-post.png', expected its own share image https://site.test/share/au/borrowed.png",
    "/au/bare has og:image 'none', expected its own share image https://site.test/share/au/bare.png",
    '/global/unrendered has og:image /share/global/unrendered.png, which the build does not hold',
  ]);
});

test('a production build on a pages.dev address is named, since the pages.dev noindex rule would de-list it', () => {
  for (const origin of ['https://puntergang.pages.dev', 'https://develop.puntergang.pages.dev']) {
    assert.deepEqual(productionOriginProblems(new URL(origin), true), [
      `PEAKODDS_SITE_URL is ${origin}, a pages.dev address: the pages.dev noindex rule in public/_headers would de-list this production build. Serve production from its custom domain.`,
    ]);
  }
});

test('a production build on its custom domain, or a preview build on pages.dev, passes the origin check', () => {
  assert.deepEqual(productionOriginProblems(new URL('https://puntergang.com'), true), []);
  assert.deepEqual(productionOriginProblems(new URL('https://notpages.dev'), true), []);
  assert.deepEqual(productionOriginProblems(new URL('https://develop.puntergang.pages.dev'), false), []);
});
