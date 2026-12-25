import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALCULATOR_PAGES, calculatorPage } from '../data/calculators.ts';
import {
  assertNoCalculatorSlugClash,
  calculatorAlternates,
  calculatorCrumbs,
  calculatorName,
  calculatorReference,
  calculatorRoutes,
  calculatorStructuredData,
  calculatorSwitchHref,
  relatedCalculators,
} from './calculator-pages.ts';

/** The bet-type pages only the Global edition has, each opening on its own bet. */
const GLOBAL_ONLY_BET_PAGES = [
  'trixie-calculator',
  'patent-calculator',
  'yankee-calculator',
  'lucky-31-calculator',
  'lucky-63-calculator',
  'single-calculator',
];

test('there is one route for every calculator page on every edition it lists', () => {
  const routes = calculatorRoutes().map(({ edition, page }) => `${edition.id} ${page.slug}`);
  const expected = CALCULATOR_PAGES.flatMap((page) => page.editions.map((edition) => `${edition} ${page.slug}`));
  assert.deepEqual([...routes].sort(), [...expected].sort());
  assert.equal(new Set(routes).size, routes.length);
  for (const { edition, page } of calculatorRoutes()) assert.ok(page.editions.includes(edition.id), `${edition.id} ${page.slug}`);
});

test('the bet routes open each landing page on its own preset bet type', () => {
  const presets = calculatorRoutes('bet').map(
    ({ edition, page }) => `${edition.id} ${page.slug} ${page.preset?.type}${page.preset?.eachWay ? ' each way' : ''}`,
  );
  assert.ok(presets.includes('global lucky-15-calculator lucky-15'));
  assert.ok(presets.includes('au same-game-multi-calculator same-game-multi'));
  assert.ok(presets.includes('au multi-calculator multi'));
  assert.ok(presets.includes('au each-way-calculator single each way'));
  assert.ok(presets.includes('global each-way-calculator single each way'));
  for (const type of ['trixie', 'patent', 'yankee', 'lucky-31', 'lucky-63', 'single']) {
    assert.ok(presets.includes(`global ${type}-calculator ${type}`), type);
  }
  assert.equal(presets.filter((preset) => preset.endsWith('each way')).length, 2, 'only the each way pages start each way');
  assert.ok(calculatorRoutes('bet').every(({ page }) => page.kind === 'bet'));
});

test('a page is named in links by its title before the dash', () => {
  assert.equal(calculatorName(calculatorPage('global', 'lucky-15-calculator')), 'Lucky 15 Calculator');
  assert.equal(calculatorName(calculatorPage('au', 'same-game-multi-calculator')), 'Same Game Multi Calculator');
});

test('the hub table lists every other calculator on its edition, in order, with its counts and link', () => {
  const au = calculatorReference('au');
  assert.deepEqual(
    au.map((row) => [row.name, row.href]),
    [
      ['Multi Calculator', '/au/multi-calculator'],
      ['Same Game Multi Calculator', '/au/same-game-multi-calculator'],
      ['Each Way Calculator', '/au/each-way-calculator'],
      ['Odds Calculator', '/au/odds-calculator'],
      ['Lay Calculator', '/au/lay-calculator'],
      ['Flexi Calculator', '/au/flexi-calculator'],
      ['Dutching Calculator', '/au/dutching-calculator'],
    ],
  );
  const lucky15 = calculatorReference('global').find((row) => row.href === '/global/lucky-15-calculator');
  assert.deepEqual(
    lucky15 && { selections: lucky15.selections, bets: lucky15.bets },
    { selections: '4', bets: '15' },
  );
  const global = calculatorReference('global').map((row) => row.href);
  assert.equal(global.length, calculatorRoutes().filter(({ edition }) => edition.id === 'global').length - 1);
  assert.ok(!global.includes('/global/bet-calculator') && !global.includes('/global/flexi-calculator'));
  for (const slug of [...GLOBAL_ONLY_BET_PAGES, 'dutching-calculator']) assert.ok(global.includes(`/global/${slug}`), slug);
});

test('each hub links every page in its edition\'s table: the six Global-only pages and dutching on Global, dutching on AU', () => {
  const linked = (edition: 'au' | 'global'): string[] =>
    relatedCalculators(edition, calculatorPage(edition, 'bet-calculator')).map((link) => link.href);
  for (const edition of ['au', 'global'] as const) {
    assert.deepEqual(
      [...linked(edition)].sort(),
      calculatorReference(edition).map((row) => row.href).sort(),
      edition,
    );
  }
  for (const slug of [...GLOBAL_ONLY_BET_PAGES, 'dutching-calculator']) assert.ok(linked('global').includes(`/global/${slug}`), slug);
  assert.ok(linked('au').includes('/au/dutching-calculator'));
});

test('a page\'s related calculators come in its own order, each with its name, link and summary', () => {
  const page = calculatorPage('global', 'lucky-15-calculator');
  const related = relatedCalculators('global', page);
  assert.deepEqual(
    related.map((link) => link.href),
    page.related.map((slug) => `/global/${slug}`),
  );
  const yankee = calculatorPage('global', 'yankee-calculator');
  assert.deepEqual(related[0], {
    name: 'Yankee Calculator',
    href: '/global/yankee-calculator',
    summary: yankee.layout === 'bet-type' ? yankee.summary : '',
  });
});

test('a related calculator the edition does not have fails the build, naming both pages', () => {
  assert.throws(() => relatedCalculators('au', { slug: 'multi-calculator', related: ['lucky-15-calculator'] }), {
    message: "The au multi-calculator page links 'lucky-15-calculator', which is no bet-type calculator on that edition",
  });
  assert.throws(() => relatedCalculators('global', { slug: 'lay-calculator', related: ['bet-calculator'] }), /'bet-calculator'/);
});

test('a page on both editions names both copies and the Global one as x-default for hreflang, and a page on one edition names none', () => {
  for (const slug of ['bet-calculator', 'each-way-calculator', 'odds-calculator', 'lay-calculator']) {
    assert.deepEqual(calculatorAlternates(slug), [
      { hreflang: 'en-AU', href: `/au/${slug}` },
      { hreflang: 'en-GB', href: `/global/${slug}` },
      { hreflang: 'x-default', href: `/global/${slug}` },
    ]);
  }
  for (const slug of ['lucky-15-calculator', 'multi-calculator', 'same-game-multi-calculator', 'flexi-calculator', ...GLOBAL_ONLY_BET_PAGES]) {
    assert.deepEqual(calculatorAlternates(slug), [], slug);
  }
});

test('the edition switch keeps to the same calculator where the other edition has it', () => {
  assert.equal(calculatorSwitchHref('au', 'global', '/au/each-way-calculator'), '/global/each-way-calculator');
  assert.equal(calculatorSwitchHref('global', 'au', '/global/bet-calculator'), '/au/bet-calculator');
  assert.equal(calculatorSwitchHref('global', 'global', '/global/lay-calculator'), '/global/lay-calculator');
  assert.equal(calculatorSwitchHref('global', 'au', '/global/lucky-15-calculator'), null);
  assert.equal(calculatorSwitchHref('global', 'au', '/global/single-calculator'), null);
  assert.equal(calculatorSwitchHref('au', 'global', '/au/flexi-calculator'), null);
  assert.equal(calculatorSwitchHref('au', 'global', '/au/privacy'), null);
});

test('the structured data is a WebApplication and a FAQPage of the page\'s own questions, and its trail under the hub', () => {
  const page = calculatorPage('global', 'lucky-15-calculator');
  const data = calculatorStructuredData(page, 'global', new URL('https://site.test'));
  const [app, faq, crumbs] = data['@graph'] as Record<string, unknown>[];
  assert.equal(data['@context'], 'https://schema.org');
  assert.deepEqual(
    { type: app['@type'], name: app.name, description: app.description, url: app.url, inLanguage: app.inLanguage, free: app.isAccessibleForFree },
    {
      type: 'WebApplication',
      name: page.title,
      description: page.description,
      url: 'https://site.test/global/lucky-15-calculator',
      inLanguage: 'en-GB',
      free: true,
    },
  );
  assert.equal(app.keywords, page.keywords.join(', '));
  assert.equal(faq['@type'], 'FAQPage');
  assert.deepEqual(
    faq.mainEntity,
    page.faq.map(({ question, answer }) => ({ '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer } })),
  );
  assert.deepEqual(crumbs, {
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'PunterGang Global', item: 'https://site.test/global' },
      { '@type': 'ListItem', position: 2, name: 'Bet Calculator', item: 'https://site.test/global/bet-calculator' },
      { '@type': 'ListItem', position: 3, name: 'Lucky 15 Calculator', item: 'https://site.test/global/lucky-15-calculator' },
    ],
  });
});

test('the hub\'s trail is its edition home, then the hub itself', () => {
  const hub = calculatorPage('au', 'bet-calculator');
  assert.deepEqual(calculatorCrumbs({ id: 'au', name: 'Australia' }, hub), [
    { name: 'PunterGang Australia', path: '/au' },
    { name: 'Bet Calculator', path: '/au/bet-calculator' },
  ]);
});

test('a post whose slug is any calculator page\'s, on either edition, fails the build, naming it', () => {
  assert.throws(() => assertNoCalculatorSlugClash('global', [{ slug: 'ashes-preview' }, { slug: 'lucky-15-calculator' }]), {
    message: "The post /global/lucky-15-calculator takes the slug of a PunterGang calculator page. Rename the post's slug.",
  });
  assert.throws(() => assertNoCalculatorSlugClash('au', [{ slug: 'single-calculator' }]), /\/au\/single-calculator/);
  assert.throws(() => assertNoCalculatorSlugClash('global', [{ slug: 'multi-calculator' }]), /\/global\/multi-calculator/);
  assert.doesNotThrow(() => assertNoCalculatorSlugClash('au', [{ slug: 'ashes-preview' }]));
});
