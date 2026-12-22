import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALCULATOR_PAGES, calculatorPage } from '../data/calculators.ts';
import {
  assertNoCalculatorSlugClash,
  calculatorAlternates,
  calculatorLinks,
  calculatorName,
  calculatorRoutes,
  calculatorStructuredData,
  calculatorSwitchHref,
} from './calculator-pages.ts';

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
  assert.equal(presets.filter((preset) => preset.endsWith('each way')).length, 2, 'only the each way pages start each way');
  assert.ok(calculatorRoutes('bet').every(({ page }) => page.kind === 'bet'));
});

test('a page is named in links by its title before the dash', () => {
  assert.equal(calculatorName(calculatorPage('global', 'lucky-15-calculator')), 'Lucky 15 Calculator');
  assert.equal(calculatorName(calculatorPage('au', 'same-game-multi-calculator')), 'Same Game Multi Calculator');
});

test('the main bet calculator links every calculator on its edition as calculators by bet type', () => {
  const au = calculatorLinks('au', 'bet-calculator');
  assert.equal(au.heading, 'Calculators by bet type');
  assert.deepEqual(au.links, [
    { label: 'Bet Calculator', href: '/au/bet-calculator', current: true },
    { label: 'Multi Calculator', href: '/au/multi-calculator', current: false },
    { label: 'Same Game Multi Calculator', href: '/au/same-game-multi-calculator', current: false },
    { label: 'Each Way Calculator', href: '/au/each-way-calculator', current: false },
    { label: 'Odds Calculator', href: '/au/odds-calculator', current: false },
    { label: 'Lay Calculator', href: '/au/lay-calculator', current: false },
    { label: 'Flexi Calculator', href: '/au/flexi-calculator', current: false },
  ]);
  const global = calculatorLinks('global', 'bet-calculator').links.map((link) => link.href);
  assert.equal(global.length, calculatorRoutes().filter(({ edition }) => edition.id === 'global').length);
  assert.ok(!global.includes('/global/flexi-calculator'));
});

test('a landing page lists the other calculators and marks itself', () => {
  const { heading, links } = calculatorLinks('global', 'lucky-15-calculator');
  assert.equal(heading, 'Other calculators');
  assert.deepEqual(links.filter((link) => link.current).map((link) => link.href), ['/global/lucky-15-calculator']);
});

test('a page on both editions names both copies for hreflang, and a page on one edition names none', () => {
  for (const slug of ['bet-calculator', 'each-way-calculator', 'odds-calculator', 'lay-calculator']) {
    assert.deepEqual(calculatorAlternates(slug), [
      { hreflang: 'en-AU', href: `/au/${slug}` },
      { hreflang: 'en-GB', href: `/global/${slug}` },
    ]);
  }
  for (const slug of ['lucky-15-calculator', 'multi-calculator', 'same-game-multi-calculator', 'flexi-calculator']) {
    assert.deepEqual(calculatorAlternates(slug), [], slug);
  }
});

test('the edition switch keeps to the same calculator where the other edition has it', () => {
  assert.equal(calculatorSwitchHref('au', 'global', '/au/each-way-calculator'), '/global/each-way-calculator');
  assert.equal(calculatorSwitchHref('global', 'au', '/global/bet-calculator'), '/au/bet-calculator');
  assert.equal(calculatorSwitchHref('global', 'global', '/global/lay-calculator'), '/global/lay-calculator');
  assert.equal(calculatorSwitchHref('global', 'au', '/global/lucky-15-calculator'), null);
  assert.equal(calculatorSwitchHref('au', 'global', '/au/flexi-calculator'), null);
  assert.equal(calculatorSwitchHref('au', 'global', '/au/privacy'), null);
});

test('the structured data is a WebApplication and a FAQPage of the page\'s own questions', () => {
  const page = calculatorPage('global', 'lucky-15-calculator');
  const data = calculatorStructuredData(page, 'global', 'https://site.test/global/lucky-15-calculator');
  const [app, faq] = data['@graph'] as Record<string, unknown>[];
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
});

test('a post whose slug is a calculator page\'s fails the build, naming both', () => {
  assert.throws(() => assertNoCalculatorSlugClash('global', [{ slug: 'ashes-preview' }, { slug: 'lucky-15-calculator' }]), {
    message: "The PunterGang calculator page and the post 'lucky-15-calculator' would both be /global/lucky-15-calculator. Rename the post's slug.",
  });
  assert.doesNotThrow(() => assertNoCalculatorSlugClash('au', [{ slug: 'lucky-15-calculator' }]));
});
