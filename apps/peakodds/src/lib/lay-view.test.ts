import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney } from './format.ts';
import { layView, type LayFields } from './lay-view.ts';

const FIELDS: LayFields = { backStake: '20', backOdds: '3/1', layOdds: '3.60', commission: '2' };

test('a full lay bet shows lay stake, liability, the result either way and how each was worked out', () => {
  const view = layView(FIELDS, 'au');
  assert.deepEqual(view.figures, {
    layStake: formatMoney(22.35, 'au'),
    liability: formatMoney(58.11, 'au'),
    ifBackWins: `+${formatMoney(1.89, 'au')}`,
    ifBackLoses: `+${formatMoney(1.9, 'au')}`,
  });
  assert.equal(view.working.layStake, `${formatMoney(20, 'au')} × 4.00 ÷ (3.60 − 0.02 for 2% commission)`);
  assert.equal(view.working.liability, `${formatMoney(22.35, 'au')} × (3.60 − 1)`);
  assert.deepEqual(view.state, { backStake: 20, backOdds: '3/1', layOdds: '3.60', commissionPercent: 2 });
});

test('a losing result either way carries a minus sign', () => {
  const view = layView({ backStake: '10', backOdds: '3.00', layOdds: '3.00', commission: '5' }, 'global');
  assert.equal(view.figures.ifBackWins, formatMoney(-0.34, 'global'));
  assert.equal(view.figures.ifBackLoses, formatMoney(-0.34, 'global'));
});

test('an empty commission field works the bet out with no commission and keeps nothing in the address', () => {
  const view = layView({ ...FIELDS, backStake: '10', backOdds: '3', layOdds: '2.5', commission: '' }, 'au');
  assert.equal(view.figures.layStake, formatMoney(12, 'au'));
  assert.equal(view.working.layStake, `${formatMoney(10, 'au')} × 3.00 ÷ 2.50`);
  assert.equal(view.state.commissionPercent, null);
});

test('the back stake reads as the bet calculator reads a stake, with a currency sign or thousands commas', () => {
  assert.equal(layView({ ...FIELDS, backStake: '$20' }, 'au').figures.layStake, formatMoney(22.35, 'au'));
  assert.equal(layView({ ...FIELDS, backStake: '1,000' }, 'global').state.backStake, 1000);
});

test('until every field reads there are no figures, and only a stake or commission that cannot be read says why', () => {
  const partial = layView({ ...FIELDS, layOdds: '' }, 'au');
  assert.deepEqual(Object.values(partial.figures), [null, null, null, null]);
  assert.deepEqual(Object.values(partial.working), [null, null, null, null]);
  assert.deepEqual(partial.refusals, { backStake: null, commission: null });

  const broken = layView({ ...FIELDS, backStake: 'ten', commission: '120' }, 'au');
  assert.deepEqual(Object.values(broken.figures), [null, null, null, null]);
  assert.deepEqual(broken.refusals, {
    backStake: 'Enter an amount like 10 or 2.50',
    commission: 'Enter a commission from 0 to 99%',
  });
  assert.deepEqual(broken.state, { backStake: null, backOdds: '3/1', layOdds: '3.60', commissionPercent: null });
  assert.equal(layView({ ...FIELDS, backStake: '12.555' }, 'au').refusals.backStake, 'Enter an amount like 10 or 2.50');
});
