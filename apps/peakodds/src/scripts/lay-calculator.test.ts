import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney } from '../lib/format.ts';
import { layView, type LayFields } from './lay-calculator.ts';

const FIELDS: LayFields = { backStake: '20', backOdds: '3/1', layOdds: '3.60', commission: '2' };

test('a full lay bet shows lay stake, liability, the result either way and how each was worked out', () => {
  const view = layView(FIELDS, 'au');
  assert.deepEqual(view.figures, {
    layStake: formatMoney(22.35, 'au'),
    liability: formatMoney(58.11, 'au'),
    ifBackWins: `+${formatMoney(1.89, 'au')}`,
    ifBackLoses: `+${formatMoney(1.9, 'au')}`,
  });
  assert.match(view.working.layStake ?? '', /× 4\.00 ÷ \(3\.60 less 2% commission\)$/);
  assert.equal(view.working.liability, `${formatMoney(22.35, 'au')} × (3.60 − 1)`);
  assert.deepEqual(view.state, { backStake: 20, backOdds: '3/1', layOdds: '3.60', commissionPercent: 2 });
});

test('a losing result either way carries a minus sign', () => {
  const view = layView({ backStake: '10', backOdds: '3.00', layOdds: '3.00', commission: '5' }, 'global');
  assert.equal(view.figures.ifBackWins, `-${formatMoney(0.34, 'global')}`);
  assert.equal(view.figures.ifBackLoses, `-${formatMoney(0.34, 'global')}`);
});

test('an empty commission field works the bet out with no commission and keeps nothing in the address', () => {
  const view = layView({ ...FIELDS, backStake: '10', backOdds: '3', layOdds: '2.5', commission: '' }, 'au');
  assert.equal(view.figures.layStake, formatMoney(12, 'au'));
  assert.equal(view.state.commissionPercent, null);
});

test('until every field reads there are no figures, and only a stake or commission that cannot be read says why', () => {
  const partial = layView({ ...FIELDS, layOdds: '' }, 'au');
  assert.deepEqual(Object.values(partial.figures), [null, null, null, null]);
  assert.deepEqual(Object.values(partial.working), [null, null, null, null]);
  assert.deepEqual(partial.refusals, { backStake: null, commission: null });

  const broken = layView({ ...FIELDS, backStake: 'ten', commission: '120' }, 'au');
  assert.deepEqual(Object.values(broken.figures), [null, null, null, null]);
  assert.deepEqual(broken.refusals, {
    backStake: 'Enter the stake as a number, like 20 or 12.50',
    commission: 'Enter a commission from 0 to 99%',
  });
  assert.deepEqual(broken.state, { backStake: null, backOdds: '3/1', layOdds: '3.60', commissionPercent: null });
});
