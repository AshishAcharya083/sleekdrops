import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chanceBarFill } from './chance-bar.ts';
import { impliedChance } from './odds.ts';
import { readSource } from './source-test.ts';

test('a chance fills its own share of a fixed 0-100% track, with the same percentage as text', () => {
  assert.deepEqual(chanceBarFill(impliedChance(1.85)), { width: '54%', text: '54%', empty: false });
  assert.deepEqual(chanceBarFill(impliedChance(4.5)), { width: '22%', text: '22%', empty: false });
  assert.deepEqual(chanceBarFill(100), { width: '100%', text: '100%', empty: false });
  assert.deepEqual(chanceBarFill(0), { width: '0%', text: '0%', empty: true });
});

test('a chance that is not a whole percent from 0 to 100 is refused', () => {
  for (const chance of [-1, 101, 54.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => chanceBarFill(chance), RangeError, String(chance));
  }
});

test('the ChanceBar hides the bar from assistive tech and writes the percentage beside it', () => {
  const markup = readSource('../components/ui/ChanceBar.astro').split('---').at(2) ?? '';
  assert.match(markup, /<span class="bar" aria-hidden="true">\s*<span class="fill" style=\{`--chance: \$\{fill\.width\}`\}/);
  assert.match(markup, /<\/span>\s*<span class="value">\{fill\.text\}<\/span>/);
  assert.doesNotMatch(markup, /<span class="value"[^>]*aria-hidden/);
});
