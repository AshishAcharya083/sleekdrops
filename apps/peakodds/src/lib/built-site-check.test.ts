import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculatorBuildProblems, sitemapLocs, type BuiltSite } from './built-site-check.ts';
import { calculatorHref, calculatorRoutes } from './calculator-pages.ts';

const ORIGIN = new URL('https://site.test');
const PATHS = calculatorRoutes().map(({ edition, page }) => calculatorHref(edition.id, page));

function page(robots: string | null): string {
  return `<html><head><title>x</title>${robots === null ? '' : `<meta name="robots" content="${robots}">`}</head></html>`;
}

interface Changes {
  /** The robots tag every page carries, or null for none. */
  readonly robots?: string | null;
  /** One page with another robots tag. */
  readonly odd?: { readonly path: string; readonly robots: string | null };
  readonly missing?: string;
  readonly unlisted?: string;
}

function builtSite({ robots = null, odd, missing, unlisted }: Changes = {}): BuiltSite {
  return {
    page: (path) => {
      if (!PATHS.includes(path) || path === missing) return null;
      return page(path === odd?.path ? odd.robots : robots);
    },
    sitemapUrls: new Set(PATHS.filter((path) => path !== unlisted).map((path) => new URL(path, ORIGIN).href)),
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

test('every calculator page on each of its editions is checked', () => {
  assert.ok(PATHS.includes('/au/flexi-calculator') && PATHS.includes('/global/goliath-calculator'));
  assert.ok(!PATHS.includes('/global/flexi-calculator'));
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
