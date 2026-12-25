import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculatorBuildProblems, rawGraphicProblems, shareImageProblems, sitemapLocs, type BuiltSite } from './built-site-check.ts';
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
    sitemapUrls: new Set(
      [...PATHS.filter((path) => path !== unlisted), ...(stray ? [stray] : [])].map((path) => new URL(path, ORIGIN).href),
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
    '/au/dutching-calculator has hreflang [], expected [en-AU https://site.test/au/dutching-calculator, en-GB https://site.test/global/dutching-calculator]',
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

/** Post pages, each built with the og:image given, or none for null, beside the share images the build holds. */
function postSite(pages: Readonly<Record<string, string | null>>, files: readonly string[]): BuiltSite {
  return {
    page: (path) => {
      if (!Object.hasOwn(pages, path)) return null;
      const image = pages[path];
      const tag = image === null ? '' : `<meta property="og:image" content="${image}">`;
      return `<html><head><meta property="og:title" content="x">${tag}</head><body></body></html>`;
    },
    sitemapUrls: new Set(),
    hasFile: (path) => files.includes(path),
    pagePaths: Object.keys(pages),
  };
}

test('post pages pass when each names an og:image on the site that the build holds', () => {
  const site = postSite(
    { '/au/a-post': 'https://site.test/share/au/a-post.png', '/global/b-post': 'https://site.test/share/global/b-post.png' },
    ['/share/au/a-post.png', '/share/global/b-post.png'],
  );
  assert.deepEqual(shareImageProblems(site, ['/au/a-post', '/global/b-post'], ORIGIN), []);
});

test('a post page with no og:image, an image the build lacks or one on another host is named', () => {
  const site = postSite(
    {
      '/au/no-image': null,
      '/au/unrendered': 'https://site.test/share/au/unrendered.png',
      '/au/elsewhere': 'https://cdn.example/share/au/elsewhere.png',
      '/au/relative': '/share/au/relative.png',
    },
    ['/share/au/elsewhere.png', '/share/au/relative.png'],
  );
  assert.deepEqual(shareImageProblems(site, ['/au/no-image', '/au/unrendered', '/au/elsewhere', '/au/relative', '/au/unbuilt'], ORIGIN), [
    '/au/no-image has no og:image',
    '/au/unrendered has og:image /share/au/unrendered.png, which the build does not hold',
    "/au/elsewhere has og:image 'https://cdn.example/share/au/elsewhere.png', which is not on https://site.test",
    "/au/relative has og:image '/share/au/relative.png', which is not on https://site.test",
    '/au/unbuilt was not built',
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

/** Built pages with the given bodies, each in a page shell with an ld+json script. */
function bodySite(bodies: Readonly<Record<string, string>>): BuiltSite {
  return {
    page: (path) =>
      Object.hasOwn(bodies, path)
        ? `<html><head><script type="application/ld+json">{"@type":"Article","type":"steps"}</script></head><body>${bodies[path]}</body></html>`
        : null,
    sitemapUrls: new Set(),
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
