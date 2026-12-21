import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney, formatPercent } from '../lib/format.ts';
import { oddsInAllFormats } from '../lib/odds-input.ts';
import { converterView } from './odds-converter.ts';

test('a price in any format shows every format, its implied chance and the return per 1 staked', () => {
  const formats = oddsInAllFormats(2.5);
  for (const typed of ['2.50', '6/4', '+150']) {
    const view = converterView(typed, 'au');
    assert.deepEqual(view.figures, {
      decimal: formats.decimal,
      fractional: formats.fractional,
      american: formats.american,
      chance: formatPercent(formats.impliedChance),
      return: formatMoney(2.5, 'au'),
    });
    assert.equal(view.chance, formats.impliedChance);
    assert.deepEqual(view.state, { odds: typed });
  }
});

test('an empty or unreadable price shows no figures and no chance', () => {
  for (const typed of ['', 'abc']) {
    const view = converterView(typed, 'global');
    assert.deepEqual(Object.values(view.figures), [null, null, null, null, null]);
    assert.equal(view.chance, null);
  }
});
