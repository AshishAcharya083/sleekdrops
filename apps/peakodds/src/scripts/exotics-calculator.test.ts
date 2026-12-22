import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_EXOTICS, type ExoticsState } from '../lib/bet-state.ts';
import { everyRunner, exoticsView, withPicks, withRunners, withType } from './exotics-calculator.ts';

const DASH = { text: '-', tone: 'muted' };

const STANDOUT: ExoticsState = {
  ...EMPTY_EXOTICS,
  positions: [[3, 5], [3, 5, 7, 8], [3, 5, 7, 8, 11], []],
  outlay: '9.00',
  dividend: '245.60',
};

const BOXED_FIRST_FOUR: ExoticsState = {
  ...EMPTY_EXOTICS,
  type: 'first-four',
  entry: 'boxed',
  runners: 14,
  box: [2, 3, 5, 7, 8, 10, 12],
  outlay: '5.00',
};

test('a standout trifecta with a dividend shows combinations, flexi, an estimated return and its working', () => {
  const view = exoticsView(STANDOUT);
  assert.deepEqual(view.figures, { combinations: '18', 'estimated-return': '$122.80', flexi: '50%' });
  assert.equal(view.countLine, '18 combinations · no runner counted twice');
  assert.deepEqual(view.flexiLine, { text: '$9.00 ÷ 18 combinations = 50% flexi', waiting: false });
  assert.equal(view.breakdown, '$9.00 ÷ 18 combinations = 50% flexi');
  assert.equal(view.belowMinimum, null);
  assert.deepEqual(view.working, {
    note: 'An estimate from the dividend you entered',
    rows: [
      {
        step: 'Combinations',
        why: ['1st: 3, 5 · 2nd: 3, 5, 7, 8 · 3rd: 3, 5, 7, 8, 11', '3 first: 3 × 3 = 9 · 5 first: 3 × 3 = 9', '9 + 9 = 18'],
        result: '18',
      },
      { step: 'Flexi', why: ['$9.00 ÷ 18 combinations × 100'], result: '50%' },
    ],
    total: { step: 'Estimated return', why: ['$245.60 dividend × 50% ÷ 100'], result: '$122.80' },
  });
});

test('with no dividend the return is never shown: its figure asks for the dividend instead', () => {
  const view = exoticsView({ ...STANDOUT, dividend: '' });
  assert.deepEqual(view.figures['estimated-return'], { text: 'Enter the dividend', tone: 'ask' });
  assert.equal(view.figures.flexi, '50%');
  assert.equal(view.working?.total, null);
  assert.equal(view.working?.note, 'No dividend yet, so no return');
});

test('a fresh calculator shows a dash for every figure and asks for runners for every position', () => {
  const view = exoticsView(EMPTY_EXOTICS);
  assert.deepEqual(view.figures, { combinations: DASH, 'estimated-return': DASH, flexi: DASH });
  assert.deepEqual(view.flexiLine, { text: '0 combinations · enter an outlay', waiting: true });
  assert.equal(view.message, 'Pick runners for 1st, 2nd and 3rd to count combinations');
  assert.deepEqual(
    view.cards.map(({ label, picked }) => [label, picked]),
    [['1st', '0 picked'], ['2nd', '0 picked'], ['3rd', '0 picked']],
  );
  assert.equal(view.working, null);
});

test('a position that cannot make a combination and an outlay that cannot be read each say why', () => {
  const view = exoticsView({ ...EMPTY_EXOTICS, positions: [[5], [5], [3, 7], []], outlay: '9..00' });
  assert.equal(view.cards[1].error, 'Runner 5 is already your only pick for 1st. Pick another runner for 2nd.');
  assert.equal(view.cards[0].error, null);
  assert.equal(view.outlayRefusal, 'Use numbers only, like 10 or 2.50.');
  assert.equal(view.flexiLine, null);
  assert.deepEqual(view.figures, { combinations: '0', 'estimated-return': DASH, flexi: DASH });
  assert.equal(view.message, 'Fix 2nd and the outlay to see your flexi');
});

test('a boxed first four under 1% flexi offers the lowest valid stake but keeps the outlay and its figures', () => {
  const view = exoticsView(BOXED_FIRST_FOUR);
  assert.equal(view.countLine, '7 runners boxed: 7 × 6 × 5 × 4 = 840 combinations');
  assert.deepEqual(view.cards, [{ id: 'box', label: 'Box', picked: '7 picked · any order', error: null }]);
  assert.deepEqual(view.belowMinimum, {
    sentence: 'Below the 1% TAB minimum. Lowest valid stake for this bet: $8.50.',
    useLabel: 'Use $8.50',
    outlay: '8.50',
  });
  assert.deepEqual(view.figures, { combinations: '840', 'estimated-return': { text: 'Enter the dividend', tone: 'ask' }, flexi: '0.60%' });
  assert.equal(view.breakdown, '$5.00 ÷ 840 combinations = 0.60% flexi');
  assert.deepEqual(view.working?.rows[1], { step: 'Flexi', why: ['$5.00 ÷ 840 combinations × 100'], result: '0.60%' });

  assert.equal(exoticsView({ ...BOXED_FIRST_FOUR, outlay: '8.50' }).belowMinimum, null);
  assert.equal(exoticsView({ ...BOXED_FIRST_FOUR, outlay: '8.40' }).belowMinimum, null, 'exactly 1% is valid');
});

test('a bet at exactly 1% flexi reads 1% everywhere with no warning, even where the float sum lands under 1', () => {
  const boxedTrifecta = exoticsView({
    ...EMPTY_EXOTICS,
    entry: 'boxed',
    runners: 17,
    box: Array.from({ length: 17 }, (_, index) => index + 1),
    outlay: '40.80',
  });
  assert.equal(boxedTrifecta.countLine, '17 runners boxed: 17 × 16 × 15 = 4,080 combinations');
  assert.equal(boxedTrifecta.belowMinimum, null);
  assert.equal(boxedTrifecta.figures.flexi, '1%');
  assert.equal(boxedTrifecta.breakdown, '$40.80 ÷ 4,080 combinations = 1% flexi');
  assert.equal(boxedTrifecta.working?.rows[1]?.result, '1%');

  const legs = [3, 19, 1, 1].map((picked) => ({ runners: 20, picks: Array.from({ length: picked }, (_, index) => index + 1) }));
  const quaddie = exoticsView({ ...EMPTY_EXOTICS, type: 'quaddie', legs, outlay: '0.57' });
  assert.equal(quaddie.belowMinimum, null);
  assert.equal(quaddie.figures.flexi, '1%');
});

test('a quaddie multiplies its legs and names the legs still to pick', () => {
  const legs = [
    { runners: 10, picks: [1, 4] },
    { runners: 12, picks: [3, 6, 9] },
    { runners: 8, picks: [2] },
    { runners: 14, picks: [1, 5, 7, 11] },
  ];
  const view = exoticsView({ ...EMPTY_EXOTICS, type: 'quaddie', legs, outlay: '18.00', dividend: '412.80' });
  assert.equal(view.countLine, '2 × 3 × 1 × 4 = 24 combinations');
  assert.deepEqual(view.figures, { combinations: '24', 'estimated-return': '$309.60', flexi: '75%' });
  assert.equal(view.railNote, '4 legs, one winner in each');

  const unpicked = exoticsView({ ...EMPTY_EXOTICS, type: 'quaddie', legs: legs.map((leg, index) => (index % 2 ? { ...leg, picks: [] } : leg)) });
  assert.equal(unpicked.message, 'Pick runners for Leg 2 and Leg 4 to count combinations');
});

test('a smaller race drops the picks it no longer has, and All picks every runner in the race', () => {
  const smaller = withRunners({ ...EMPTY_EXOTICS, runners: 4, positions: [[1, 4], [], [], []], box: [2, 4] }, -1);
  assert.equal(smaller.runners, 3);
  assert.deepEqual(smaller.positions[0], [1]);
  assert.deepEqual(smaller.box, [2]);
  assert.equal(withRunners(smaller, -1).runners, 3, 'a trifecta race keeps at least 3 runners');
  assert.equal(withType(smaller, 'first-four').runners, 4, 'a first four race has at least 4 runners');

  assert.deepEqual(everyRunner(EMPTY_EXOTICS, 'p2'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(withPicks(EMPTY_EXOTICS, 'l3', [9, 2, 2, 40]).legs[2].picks, [2, 9]);
});
