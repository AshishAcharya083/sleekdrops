import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BET_TYPES } from '../lib/bet-calc.ts';
import { CALCULATOR_PAGES, UnknownCalculatorPageError, calculatorPage, calculatorPagesFor } from './calculators.ts';
import { EDITIONS } from './editions.ts';

const RESERVED_SLUGS = ['odds-calculator', 'lay-calculator', 'flexi-calculator'];
const UK_SYSTEM_BETS = new Set([
  'round-robin',
  'trixie',
  'patent',
  'yankee',
  'lucky-15',
  'super-yankee',
  'lucky-31',
  'heinz',
  'lucky-63',
  'super-heinz',
  'goliath',
]);

test('every slug is unique on its edition', () => {
  for (const edition of EDITIONS) {
    const slugs = calculatorPagesFor(edition.id).map((page) => page.slug);
    assert.equal(new Set(slugs).size, slugs.length, edition.id);
  }
});

test('every page has a title, a description that fits a meta description, a FAQ and keywords', () => {
  for (const page of CALCULATOR_PAGES) {
    const at = `${page.slug} (${page.editions.join(', ')})`;
    assert.ok(page.editions.length > 0, at);
    assert.ok(page.title.length > 0 && page.title.length <= 60, `${at} title: ${page.title.length} characters`);
    assert.ok(page.description.length > 0 && page.description.length <= 160, `${at} description: ${page.description.length} characters`);
    assert.ok(page.faq.length >= 2, at);
    for (const { question, answer } of page.faq) assert.ok(question.endsWith('?') && answer.length > 0, at);
    assert.ok(page.keywords.length > 0, at);
    assert.equal(page.alsoSearchedAs, page.keywords.join(' · '), at);
  }
});

test('the main bet calculator carries each edition\'s own title', () => {
  assert.equal(calculatorPage('au', 'bet-calculator').title, 'Bet Calculator - Multi, Each Way & Same Game Multi');
  assert.equal(
    calculatorPage('global', 'bet-calculator').title,
    'Bet Calculator - Each Way, Lucky 15, Accumulator & Odds',
  );
});

test('Lucky 15 is the lead Global landing page after the main calculator', () => {
  assert.deepEqual(
    calculatorPagesFor('global').slice(0, 2).map((page) => page.slug),
    ['bet-calculator', 'lucky-15-calculator'],
  );
});

test('bet pages preset a bet type and every other kind presets none', () => {
  for (const page of CALCULATOR_PAGES) {
    if (page.kind === 'bet') assert.ok(page.presetBetType && BET_TYPES.includes(page.presetBetType), page.slug);
    else assert.equal(page.presetBetType, null, page.slug);
  }
});

test('the odds, lay and flexi calculators have their reserved slugs, kinds and editions', () => {
  assert.deepEqual(
    CALCULATOR_PAGES.filter((page) => page.kind !== 'bet').map(({ slug, kind, editions }) => ({ slug, kind, editions })),
    [
      { slug: 'odds-calculator', kind: 'odds-converter', editions: ['au', 'global'] },
      { slug: 'lay-calculator', kind: 'lay', editions: ['au', 'global'] },
      { slug: 'flexi-calculator', kind: 'exotics', editions: ['au'] },
    ],
  );
  for (const page of CALCULATOR_PAGES.filter((candidate) => candidate.kind === 'bet')) {
    assert.ok(!RESERVED_SLUGS.includes(page.slug), page.slug);
  }
});

test('the AU edition has no pages for UK system bets', () => {
  for (const page of calculatorPagesFor('au')) {
    assert.ok(!(page.presetBetType && UK_SYSTEM_BETS.has(page.presetBetType)), page.slug);
  }
});

test('the lay calculator never promises a result and names no exchange or bookmaker', () => {
  const lay = calculatorPage('au', 'lay-calculator');
  const copy = [lay.title, lay.description, ...lay.faq.flatMap((faq) => [faq.question, faq.answer]), ...lay.keywords, lay.alsoSearchedAs]
    .join(' ')
    .toLowerCase();
  for (const phrase of ['risk-free', 'risk free', 'guaranteed', 'sure profit', 'betfair', 'smarkets', 'matchbook', 'betdaq']) {
    assert.ok(!copy.includes(phrase), phrase);
  }
});

test('the flexi calculator calls its return an estimate', () => {
  const flexi = calculatorPage('au', 'flexi-calculator');
  assert.match(flexi.description, /estimated return/);
  for (const bet of ['trifecta', 'first four', 'quaddie']) assert.match(flexi.title.toLowerCase(), new RegExp(bet));
});

test('asking for a page an edition does not have throws', () => {
  assert.throws(() => calculatorPage('au', 'flexi-calculator-x'), {
    name: 'UnknownCalculatorPageError',
    message: "PunterGang has no 'flexi-calculator-x' calculator on the au edition",
  });
  assert.throws(() => calculatorPage('global', 'flexi-calculator'), (error) => {
    assert.ok(error instanceof UnknownCalculatorPageError);
    assert.equal(error.edition, 'global');
    assert.equal(error.slug, 'flexi-calculator');
    return true;
  });
  assert.equal(calculatorPage('global', 'lay-calculator').kind, 'lay');
});
