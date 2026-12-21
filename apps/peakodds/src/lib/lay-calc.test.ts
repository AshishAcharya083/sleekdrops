import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateLay, readCommissionPercent, readStake } from './lay-calc.ts';

test('with no commission the lay stake is back stake times back odds over lay odds, and both outcomes match', () => {
  // 10 at 3.00 laid at 2.50: 10 x 3 / 2.5 = 12.00; liability 12 x 1.5 = 18.00.
  assert.deepEqual(calculateLay({ backStake: 10, backOdds: 3, layOdds: 2.5, commissionPercent: 0 }), {
    layStake: 12,
    liability: 18,
    backProfit: 20,
    commission: 0,
    ifBackWins: 2,
    ifBackLoses: 2,
  });
});

test('5% commission comes off the lay odds for the stake and off a winning lay, leaving the same loss either way', () => {
  // 10 at 3.00 laid at 3.00: 30 / (3 - 0.05) = 10.169 -> 10.17; liability 10.17 x 2 = 20.34.
  // Back wins: 20.00 - 20.34 = -0.34. Back loses: 10.17 - 0.51 commission - 10 = -0.34.
  assert.deepEqual(calculateLay({ backStake: 10, backOdds: 3, layOdds: 3, commissionPercent: 5 }), {
    layStake: 10.17,
    liability: 20.34,
    backProfit: 20,
    commission: 0.51,
    ifBackWins: -0.34,
    ifBackLoses: -0.34,
  });
});

test('a lay above the back price at 5% commission costs a little either way', () => {
  // 10 at 2.00 laid at 2.10: 20 / 2.05 = 9.756 -> 9.76; liability 9.76 x 1.1 = 10.736 -> 10.74.
  // Back wins: 10.00 - 10.74 = -0.74. Back loses: 9.76 - 0.49 - 10 = -0.73.
  const result = calculateLay({ backStake: 10, backOdds: 2, layOdds: 2.1, commissionPercent: 5 });
  assert.equal(result.layStake, 9.76);
  assert.equal(result.liability, 10.74);
  assert.equal(result.ifBackWins, -0.74);
  assert.equal(result.commission, 0.49);
  assert.equal(result.ifBackLoses, -0.73);
});

test('every figure is worked from the lay stake rounded to the cent', () => {
  // 20 at 4.00 laid at 3.60, 2%: 80 / 3.58 = 22.346 -> 22.35; liability 22.35 x 2.6 = 58.11.
  // Back wins: 60.00 - 58.11 = 1.89. Back loses: 22.35 - 0.45 - 20 = 1.90.
  const result = calculateLay({ backStake: 20, backOdds: 4, layOdds: 3.6, commissionPercent: 2 });
  assert.equal(result.layStake, 22.35);
  assert.equal(result.liability, 58.11);
  assert.equal(result.ifBackWins, 1.89);
  assert.equal(result.commission, 0.45);
  assert.equal(result.ifBackLoses, 1.9);
});

test('a bet with no stake, odds not above 1 or commission of 100% or more is refused', () => {
  const bet = { backStake: 10, backOdds: 3, layOdds: 2.5, commissionPercent: 5 };
  assert.throws(() => calculateLay({ ...bet, backStake: 0 }), RangeError);
  assert.throws(() => calculateLay({ ...bet, backOdds: 1 }), RangeError);
  assert.throws(() => calculateLay({ ...bet, layOdds: Number.NaN }), RangeError);
  assert.throws(() => calculateLay({ ...bet, commissionPercent: 100 }), RangeError);
  assert.throws(() => calculateLay({ ...bet, commissionPercent: -1 }), RangeError);
});

test('a typed stake is read as a plain number above 0, and anything else says why', () => {
  assert.deepEqual(readStake(' 12.50 '), { ok: true, value: 12.5 });
  assert.deepEqual(readStake('.5'), { ok: true, value: 0.5 });
  assert.deepEqual(readStake(''), { ok: false, refusal: { code: 'empty', reason: 'Enter a stake' } });
  assert.deepEqual(readStake('ten'), {
    ok: false,
    refusal: { code: 'invalid', reason: 'Enter the stake as a number, like 20 or 12.50' },
  });
  assert.equal(readStake('0').ok, false);
  assert.equal(readStake('-5').ok, false);
  assert.equal(readStake('1000001').ok, false);
});

test('a typed commission is read from 0 to 99 percent, with or without a % sign, and an empty field is none', () => {
  assert.deepEqual(readCommissionPercent('5 %'), { ok: true, value: 5 });
  assert.deepEqual(readCommissionPercent('2.5'), { ok: true, value: 2.5 });
  assert.deepEqual(readCommissionPercent(' '), { ok: true, value: 0 });
  assert.deepEqual(readCommissionPercent('100'), {
    ok: false,
    refusal: { code: 'invalid', reason: 'Enter a commission from 0 to 99%' },
  });
  assert.equal(readCommissionPercent('5 percent').ok, false);
});
