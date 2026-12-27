import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dealSourcesFor } from '../dealSources.js';
import { SLEEKDROPS_CATEGORY_SLUGS, SLEEKDROPS_DEAL_SOURCES } from './deals.js';

test('the category slugs are the ones the site lists', () => {
  // The same literal list is pinned in apps/sleekdrops/src/data/categories.test.ts.
  assert.deepEqual(SLEEKDROPS_CATEGORY_SLUGS, ['tech', 'home', 'fashion', 'health', 'finance', 'travel']);
  assert.deepEqual(SLEEKDROPS_DEAL_SOURCES.categorySlugs, SLEEKDROPS_CATEGORY_SLUGS);
});

test('SleekDrops takes deals from its six allowed retailers and never from Amazon, Harvey Norman or The Good Guys', () => {
  assert.deepEqual(
    SLEEKDROPS_DEAL_SOURCES.retailers.map(({ id, name, domains }) => ({ id, name, domains })),
    [
      { id: 'jb-hi-fi', name: 'JB Hi-Fi', domains: ['jbhifi.com.au'] },
      { id: 'bing-lee', name: 'Bing Lee', domains: ['binglee.com.au'] },
      { id: 'officeworks', name: 'Officeworks', domains: ['officeworks.com.au'] },
      { id: 'kogan', name: 'Kogan', domains: ['kogan.com'] },
      { id: 'myer', name: 'Myer', domains: ['myer.com.au'] },
      { id: 'david-jones', name: 'David Jones', domains: ['davidjones.com'] },
    ],
  );
  assert.deepEqual(
    SLEEKDROPS_DEAL_SOURCES.refused.map(({ name }) => name),
    ['Amazon', 'Harvey Norman', 'The Good Guys'],
  );
  const refusedDomains = new Set(SLEEKDROPS_DEAL_SOURCES.refused.flatMap(({ domains }) => domains));
  for (const retailer of SLEEKDROPS_DEAL_SOURCES.retailers) {
    assert.match(retailer.id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    for (const domain of retailer.domains) assert.ok(!refusedDomains.has(domain), domain);
  }
});

test("each retailer's product page pattern takes its product pages and not its other pages", () => {
  const productPath = (id: string) => SLEEKDROPS_DEAL_SOURCES.retailers.find((retailer) => retailer.id === id)!.productPath;
  const cases: Array<[string, string, boolean]> = [
    ['jb-hi-fi', '/products/dyson-v12-detect-slim', true],
    ['jb-hi-fi', '/collections/vacuums', false],
    ['bing-lee', '/products/fixture-fridge/', true],
    ['officeworks', '/shop/officeworks/p/fixture-chair-ofc123', true],
    ['officeworks', '/shop/officeworks/c/furniture', false],
    ['kogan', '/au/buy/fixture-tv-55/', true],
    ['kogan', '/au/shop/televisions/', false],
    ['myer', '/p/fixture-kettle', true],
    ['myer', '/c/kitchen', false],
    ['david-jones', '/home-and-food/fixture-toaster-123456', true],
    ['david-jones', '/home-and-food', false],
  ];
  for (const [id, path, isProduct] of cases) assert.equal(productPath(id).test(path), isProduct, `${id} ${path}`);
});

test('only SleekDrops has deal sources', () => {
  assert.equal(dealSourcesFor('sleekdrops'), SLEEKDROPS_DEAL_SOURCES);
  assert.equal(dealSourcesFor('peakodds'), null);
});
