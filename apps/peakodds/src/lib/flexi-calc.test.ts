import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateFlexi, countCombinations, estimatedReturn, flexiFor, outlayText, readDividend, readOutlay } from './flexi-calc.ts';

const STANDOUT_TRIFECTA = { kind: 'standout', positions: [[3, 5], [3, 5, 7, 8], [3, 5, 7, 8, 11]] } as const;

test('a standout trifecta never counts one runner in two positions', () => {
  assert.deepEqual(countCombinations(STANDOUT_TRIFECTA), {
    status: 'counted',
    combinations: 18,
    factors: null,
    byFirstRunner: [
      { runner: 3, combinations: 9, factors: [3, 3] },
      { runner: 5, combinations: 9, factors: [3, 3] },
    ],
  });
});

test('a standout whose branches leave different numbers of runners is counted runner by runner', () => {
  // 1 first: 2nd from 2 or 3, then 3rd from {2, 3, 4} less both = 2 + 2. 2 first: 2nd 3, 3rd 1 or 4 = 2.
  const count = countCombinations({ kind: 'standout', positions: [[1, 2], [2, 3], [1, 2, 3, 4]] });
  assert.equal(count.status, 'counted');
  assert.equal(count.status === 'counted' && count.combinations, 6);
  assert.deepEqual(count.status === 'counted' && count.byFirstRunner, [
    { runner: 1, combinations: 4, factors: [2, 2] },
    { runner: 2, combinations: 2, factors: [1, 2] },
  ]);

  const uneven = countCombinations({ kind: 'standout', positions: [[1], [2, 3], [2, 4]] });
  assert.deepEqual(uneven.status === 'counted' && uneven.byFirstRunner, [{ runner: 1, combinations: 3, factors: null }]);
});

test('a standout first four with one runner in each position is one combination', () => {
  const count = countCombinations({ kind: 'standout', positions: [[1], [2], [3], [4]] });
  assert.equal(count.status === 'counted' && count.combinations, 1);
});

test('boxed runners cover every order: 5 boxed in a first four is 5 × 4 × 3 × 2', () => {
  assert.deepEqual(countCombinations({ kind: 'boxed', places: 4, box: [2, 4, 6, 9, 10] }), {
    status: 'counted',
    combinations: 120,
    factors: [5, 4, 3, 2],
    byFirstRunner: [],
  });
  const trifecta = countCombinations({ kind: 'boxed', places: 3, box: [1, 2, 3, 4] });
  assert.equal(trifecta.status === 'counted' && trifecta.combinations, 24);
});

test('a box with fewer runners than positions has no combination yet', () => {
  assert.deepEqual(countCombinations({ kind: 'boxed', places: 3, box: [1, 2] }), {
    status: 'too-few-boxed',
    picked: 2,
    needed: 3,
  });
  assert.deepEqual(countCombinations({ kind: 'boxed', places: 4, box: [] }), { status: 'unpicked', positions: [0] });
});

test('quaddie combinations multiply the runners picked in each leg', () => {
  assert.deepEqual(countCombinations({ kind: 'legs', legs: [[1, 4], [3, 6, 9], [2], [1, 5, 7, 11]] }), {
    status: 'counted',
    combinations: 24,
    factors: [2, 3, 1, 4],
    byFirstRunner: [],
  });
});

test('a position or leg with nothing picked is named, not counted as zero', () => {
  assert.deepEqual(countCombinations({ kind: 'standout', positions: [[], [], []] }), { status: 'unpicked', positions: [0, 1, 2] });
  assert.deepEqual(countCombinations({ kind: 'standout', positions: [[1], [], [3]] }), { status: 'unpicked', positions: [1] });
  assert.deepEqual(countCombinations({ kind: 'legs', legs: [[1], [], [2], []] }), { status: 'unpicked', positions: [1, 3] });
});

test('a position whose only runner is already the only pick above it is blocked, and says which', () => {
  assert.deepEqual(countCombinations({ kind: 'standout', positions: [[5], [5], [3, 7]] }), {
    status: 'blocked',
    position: 1,
    sharedOnlyPick: { runner: 5, position: 0 },
  });
  assert.deepEqual(countCombinations({ kind: 'standout', positions: [[1], [2], [1, 2], []] }), {
    status: 'blocked',
    position: 2,
    sharedOnlyPick: null,
  });
});

test('flexi is the outlay over the combinations, and the estimated return that share of the dividend', () => {
  const flexi = flexiFor(9, 18);
  assert.equal(flexi.percent, 50);
  assert.equal(flexi.belowMinimum, false);
  assert.equal(estimatedReturn(245.6, flexi.percent), 122.8);
  assert.equal(estimatedReturn(1234.4, flexiFor(30, 120).percent), 308.6);
  assert.ok(Math.abs(estimatedReturn(412.8, flexiFor(18, 24).percent) - 309.6) < 1e-9);
});

test('under 1% flexi is below the TAB minimum, and the lowest valid stake rounds 1% up to the next 50c', () => {
  const below = flexiFor(5, 840);
  assert.equal(below.belowMinimum, true);
  assert.equal(below.lowestValidStake, 8.5);
  assert.ok(Math.abs(below.percent - 0.5952) < 1e-4);
  assert.equal(flexiFor(8.4, 840).belowMinimum, false, 'exactly 1% is not below the minimum');
  assert.equal(flexiFor(8.39, 840).belowMinimum, true);
  assert.equal(flexiFor(0.5, 18).lowestValidStake, 0.5);
  assert.equal(flexiFor(1, 100).lowestValidStake, 1);
  assert.equal(flexiFor(1, 101).lowestValidStake, 1.5);
  assert.throws(() => flexiFor(10, 0), RangeError);
});

test('an outlay of exactly one cent a combination is exactly 1% flexi, with no float drift under it', () => {
  for (const [outlay, combinations] of [[9.45, 945], [40.8, 4080], [0.57, 57]]) {
    const flexi = flexiFor(outlay, combinations);
    assert.equal(flexi.percent, 1, `${outlay} over ${combinations} combinations`);
    assert.equal(flexi.belowMinimum, false);
  }
});

test('with no dividend there are combinations and a flexi but never an estimated return', () => {
  const result = calculateFlexi({ selection: STANDOUT_TRIFECTA, outlay: '9.00', dividend: '' });
  assert.equal(result.flexi?.percent, 50);
  assert.equal(result.estimatedReturn, null);
  assert.deepEqual(result.dividend, { ok: false, refusal: { code: 'empty', reason: 'Enter the dividend' } });

  const settled = calculateFlexi({ selection: STANDOUT_TRIFECTA, outlay: '$9', dividend: '245.60' });
  assert.equal(settled.estimatedReturn, 122.8);
});

test('below the minimum the combinations and flexi still calculate', () => {
  const result = calculateFlexi({ selection: { kind: 'boxed', places: 4, box: [2, 3, 5, 7, 8, 10, 12] }, outlay: '5.00', dividend: '' });
  assert.equal(result.count.status === 'counted' && result.count.combinations, 840);
  assert.equal(result.flexi?.belowMinimum, true);
  assert.equal(result.flexi?.lowestValidStake, 8.5);
});

test('an outlay or dividend that cannot be read leaves no flexi or no return', () => {
  const badOutlay = calculateFlexi({ selection: STANDOUT_TRIFECTA, outlay: '9..00', dividend: '245.60' });
  assert.equal(badOutlay.outlay.ok, false);
  assert.equal(badOutlay.flexi, null);
  assert.equal(badOutlay.estimatedReturn, null);

  assert.deepEqual(readOutlay('9..00'), { ok: false, refusal: { code: 'invalid', reason: 'Use numbers only, like 10 or 2.50.' } });
  assert.deepEqual(readOutlay('$0'), { ok: false, refusal: { code: 'invalid', reason: 'The outlay must be more than 0' } });
  assert.deepEqual(readOutlay('£0'), { ok: false, refusal: { code: 'invalid', reason: 'The outlay must be more than 0' } });
  assert.deepEqual(readOutlay(' '), { ok: false, refusal: { code: 'empty', reason: 'Enter an outlay' } });
  assert.deepEqual(readOutlay('2,000,000'), {
    ok: false,
    refusal: { code: 'invalid', reason: 'The outlay must be 1,000,000 or less' },
  });

  assert.deepEqual(readDividend('1,234.40'), { ok: true, amount: 1234.4 });
  assert.deepEqual(readDividend('abc'), {
    ok: false,
    refusal: { code: 'invalid', reason: 'Enter the dividend for a $1 unit, like 245.60' },
  });
});

test('a suggested stake goes into the outlay field to the cent', () => {
  assert.equal(outlayText(8.5), '8.50');
  assert.equal(outlayText(12), '12.00');
  assert.equal(outlayText(0.5), '0.50');
});
