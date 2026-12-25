import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultOddsFormat, oddsInFormat, oddsReadout, scrollLeftToReveal } from './calculator-view.ts';

test('the AU edition starts odds in decimal and Global in fractional', () => {
  assert.equal(defaultOddsFormat('au'), 'decimal');
  assert.equal(defaultOddsFormat('global'), 'fractional');
});

test('a price shows the two formats it was not typed in and its implied chance', () => {
  assert.deepEqual(oddsReadout('5/2'), {
    kind: 'price',
    others: [
      { label: 'Decimal', value: '3.50' },
      { label: 'American', value: '+250' },
    ],
    chance: '29%',
  });
  assert.deepEqual(oddsReadout(''), { kind: 'none' });
});

test('odds that cannot be read say why, from the odds parser', () => {
  const shown = oddsReadout('5/0');
  assert.equal(shown.kind, 'refusal');
  assert.match(shown.kind === 'refusal' ? shown.reason : '', /Can't read "5\/0"/);
});

test('the format toggle rewrites only odds that convert back to exactly the same price', () => {
  assert.equal(oddsInFormat('2.50', 'fractional'), '6/4');
  assert.equal(oddsInFormat('5/2', 'decimal'), '3.50');
  assert.equal(oddsInFormat('11/8', 'decimal'), null, '2.375 would show as 2.38, a different price');
  assert.equal(oddsInFormat('2.50', 'decimal'), null, 'already in that format');
  assert.equal(oddsInFormat('5/0', 'decimal'), null);
});

test('a chip past the edge of a scrolled rail is centred in it, and one in full view is left alone', () => {
  const rail = { left: 16, right: 371, scrollLeft: 0 };
  assert.equal(scrollLeftToReveal(rail, { left: 952, right: 1052 }), 808.5, 'Lucky 15 off the right edge of a phone rail');
  assert.equal(scrollLeftToReveal({ ...rail, scrollLeft: 900 }, { left: -40, right: 60 }), 716.5, 'cut off at the left edge');
  assert.equal(scrollLeftToReveal(rail, { left: 16, right: 100 }), null);
});
