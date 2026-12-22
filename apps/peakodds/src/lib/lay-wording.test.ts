import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EDITIONS } from '../data/editions.ts';
import { calculatorPagesFor } from '../data/calculators.ts';
import { readSource } from './source-test.ts';
import { BANNED_LAY_PHRASES, layWordingBreaches } from './lay-wording.ts';

const LAY_COMPONENTS = 'components/lay/';

/** Every source file that writes lay calculator copy, by a path relative to src/. */
function laySourcePaths(): string[] {
  const components = readdirSync(fileURLToPath(new URL(`../${LAY_COMPONENTS}`, import.meta.url)))
    .filter((name) => name.endsWith('.astro'))
    .map((name) => `${LAY_COMPONENTS}${name}`);
  return ['pages/[edition]/lay-calculator.astro', 'scripts/lay-calculator.ts', 'lib/lay-calc.ts', 'lib/lay-view.ts', ...components];
}

test('the banned lay phrases are the promises of a safe or certain result', () => {
  assert.deepEqual(BANNED_LAY_PHRASES, ['risk-free', 'risk free', 'guaranteed', 'sure profit']);
});

test('a banned phrase or a betting brand is caught however it is cased', () => {
  assert.deepEqual(layWordingBreaches('A RISK-FREE way to a Guaranteed return'), ['risk-free', 'guaranteed']);
  assert.deepEqual(layWordingBreaches('Lock in a sure profit on betfair'), ['sure profit', 'Betfair']);
  assert.deepEqual(layWordingBreaches('Compare with the TAB or Paddy  Power'), ['Paddy Power', 'TAB']);
  assert.deepEqual(layWordingBreaches('Press tab to move on. Lay stake, liability and your result either way.'), []);
});

test('the lay calculator page copy on every edition makes no promise and names no exchange or bookmaker', () => {
  const layPages = EDITIONS.flatMap((edition) => calculatorPagesFor(edition.id).filter((page) => page.kind === 'lay'));
  assert.ok(layPages.length > 0, 'no edition shows a lay calculator page');
  for (const page of layPages) {
    const copy = [
      page.title,
      page.description,
      page.alsoSearchedAs,
      ...page.keywords,
      ...page.faq.flatMap((entry) => [entry.question, entry.answer]),
    ].join('\n');
    assert.deepEqual(layWordingBreaches(copy), [], `the ${page.editions.join('/')} ${page.slug} entry in data/calculators.ts`);
  }
});

test('the lay calculator page, components and script make no promise and name no exchange or bookmaker', () => {
  for (const path of laySourcePaths()) {
    assert.deepEqual(layWordingBreaches(readSource(`../${path}`)), [], path);
  }
});
