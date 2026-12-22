/**
 * The best-betting-apps pages' layout. The site has no layout harness (the
 * pages were measured in Chromium at 1280, 834 and 390px), so these guard the
 * section order, the column counts at each width, the rail's place beside the
 * list, words kept whole and a picker that marks the current page without
 * relying on colour.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentStyles, cssRule, mediaBlock, readSource, withoutMotionBlocks } from '../../lib/source-test.ts';

const allPage = readSource('../components/betting-apps/AllCountriesPage.astro');
const countryPage = readSource('../components/betting-apps/CountryPage.astro');
const grid = componentStyles(readSource('../components/betting-apps/AllCountries.astro'));
const card = componentStyles(readSource('../components/betting-apps/CountryCard.astro'));
const apps = componentStyles(readSource('../components/betting-apps/AppRankList.astro'));
const rules = componentStyles(readSource('../components/betting-apps/CountryRules.astro'));
const method = componentStyles(readSource('../components/betting-apps/HowWeChose.astro'));
const faq = componentStyles(readSource('../components/betting-apps/CountryFaq.astro'));
const picker = componentStyles(readSource('../components/betting-apps/CountryPicker.astro'));
const all = [grid, card, apps, rules, method, faq, picker].join('\n');

function inOrder(source: string, markers: readonly string[]): void {
  const positions = markers.map((marker) => source.indexOf(marker));
  assert.ok(positions.every((position) => position >= 0), `every section is on the page: ${markers.join(', ')}`);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
}

test('the All page runs masthead, picker, every country, then how the lists are made', () => {
  inOrder(allPage, ['<Masthead', '<CountryPicker', '<AllCountries', '<HowWeChose']);
});

test("a country page runs masthead, picker, its apps beside its rules, how the list was made, then its questions", () => {
  inOrder(countryPage, ['<Masthead', '<CountryPicker', '<ListingColumns railFirstOnTablet', '<AppRankList', '<CountryRules slot="rail"', '<HowWeChose', '<CountryFaq']);
});

test('the country cards run three across, two on tablets and one on phones', () => {
  assert.match(cssRule(grid, '.countries'), /grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(mediaBlock(grid, 1020, '.countries'), /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(mediaBlock(grid, 640, '.countries'), /grid-template-columns:\s*minmax\(0, 1fr\)/);
});

test('how-we-chose cards run three across and stack below 1021px, and the questions stack on phones', () => {
  assert.match(cssRule(method, '.method'), /grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(mediaBlock(method, 1020, '.method'), /grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(cssRule(faq, '.faq'), /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(mediaBlock(faq, 640, '.faq'), /grid-template-columns:\s*minmax\(0, 1fr\)/);
});

test('the rules rail sticks beside the list on wide screens, splits in two above it on tablets and clears the list on phones', () => {
  assert.match(rules, /@media \(min-width: 1021px\)\s*\{\s*\.rail\s*\{\s*position:\s*sticky;/);
  assert.match(rules, /@media \(min-width: 641px\) and \(max-width: 1020px\)\s*\{\s*\.rail\s*\{\s*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(mediaBlock(rules, 640, '.rail'), /margin-top:\s*var\(--space-8\)/);
});

test('an app card keeps its rank stub beside the name at every width', () => {
  assert.match(cssRule(apps, '.app'), /grid-template-columns:\s*76px minmax\(0, 1fr\)/);
  assert.match(mediaBlock(apps, 640, '.app'), /grid-template-columns:\s*56px minmax\(0, 1fr\)/);
});

test('country names, app names and headings never break inside a word', () => {
  for (const [css, selector] of [
    [card, 'h3'],
    [apps, 'h3'],
    [rules, 'h2'],
    [method, 'h3'],
    [faq, 'dt'],
  ] as const) {
    assert.match(cssRule(css, selector), /overflow-wrap:\s*normal/, `${selector} may break a word`);
  }
  assert.match(cssRule(picker, '.pick'), /white-space:\s*nowrap/);
  assert.doesNotMatch(all, /overflow-wrap:\s*(?:anywhere|break-word)|word-break:\s*break-all/);
});

test('the picker marks the current page with a dot as well as its fill', () => {
  assert.match(cssRule(picker, '.pick[aria-current]::before'), /content:\s*''/);
});

test('nothing on the pages moves except under prefers-reduced-motion: no-preference', () => {
  assert.doesNotMatch(withoutMotionBlocks(all), /(?<![\w-])(?:transition|animation|transform)\s*:/);
});
