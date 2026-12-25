import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculatorPage } from '../data/calculators.ts';
import { DUTCH_WORKING_LINES, dutchView, selectionLineKey } from './dutch-view.ts';

const DASH = { text: '-', tone: 'muted' };

test('a worked-out split shows each row its stake, the four figures and every working line', () => {
  const view = dutchView({ stake: '85', odds: ['2.50', '4.00', '5.00'] }, 'au', 'dutching-calculator');
  assert.deepEqual(view.figures, { return: '$100.00', profit: '+$15.00', lost: '$85.00', chance: '85%' });
  assert.deepEqual(view.rowStakes, ['$40.00', '$25.00', '$20.00']);
  assert.equal(view.message, null);
  assert.deepEqual(view.notes, []);
  assert.deepEqual(view.working, {
    chance: { detail: '1 ÷ 2.50 + 1 ÷ 4.00 + 1 ÷ 5.00', amount: '85%' },
    'selection-1': { detail: '$85.00 × 40% ÷ 85% at 2.50, returns $100.00', amount: '$40.00' },
    'selection-2': { detail: '$85.00 × 25% ÷ 85% at 4.00, returns $100.00', amount: '$25.00' },
    'selection-3': { detail: '$85.00 × 20% ÷ 85% at 5.00, returns $100.00', amount: '$20.00' },
    staked: { detail: '$40.00 + $25.00 + $20.00', amount: '$85.00' },
    profit: { detail: 'Return $100.00 − $85.00 staked', amount: '+$15.00' },
  });
  assert.deepEqual(view.use, { calculator: 'dutching-calculator', selections: 3 });
  for (const key of Object.keys(view.working)) assert.ok(DUTCH_WORKING_LINES.some((line) => line.key === key), key);
});

test('returns that rounding moves apart show the lowest, with every selection\'s return in a note', () => {
  const view = dutchView({ stake: '100', odds: ['3/1', '', '4/1', '5/1'] }, 'global', 'dutching-calculator');
  assert.equal(view.figures.return, '£162.15');
  assert.equal(view.figures.profit, '+£62.15');
  assert.deepEqual(view.rowStakes, ['£40.54', null, '£32.43', '£27.03']);
  assert.deepEqual(view.notes, [
    'Rounding each stake to the cent leaves the returns slightly apart, so the figures show the lowest: selection 1 £162.16, selection 3 £162.15, selection 4 £162.18.',
  ]);
  assert.equal(view.working[selectionLineKey(1)], undefined, 'an empty row has no working line');
  assert.equal(view.working.profit.detail, 'Lowest return £162.15 − £100.00 staked');
});

test('a combined chance over 100% says plainly that a winner returns less than the total stake', () => {
  const view = dutchView({ stake: '100', odds: ['1.80', '2.00'] }, 'au', 'dutching-calculator');
  assert.equal(view.figures.profit, '-$5.27');
  assert.equal(view.figures.chance, '105.56%');
  assert.equal(view.notes[0], 'At 105.56% combined chance, a winning selection returns less than your total stake of $100.00.');

  const even = dutchView({ stake: '50', odds: ['evens', '2.00'] }, 'au', 'dutching-calculator');
  assert.deepEqual(even.notes, ['At 100% combined chance, a winning selection returns no more than your total stake of $50.00.']);
  assert.equal(even.figures.profit, '$0.00');
});

const ROUNDED_SUM_NOTE_AU_UNDER =
  'Rounding each stake to the cent makes your stakes add up to $9.99, not the $10.00 total stake, so Lost if none win is the $9.99 actually staked.';

test('stakes that round to less than the total typed say so on AU, and Lost if none win keeps the sum staked', () => {
  const view = dutchView({ stake: '10', odds: ['2.2', '3.7', '6.1'] }, 'au', 'dutching-calculator');
  assert.equal(view.figures.lost, '$9.99');
  assert.ok(view.notes.includes(ROUNDED_SUM_NOTE_AU_UNDER), view.notes.join(' | '));
});

test('stakes that round to less than the total typed say so on Global in pounds', () => {
  const view = dutchView({ stake: '10', odds: ['11/5', '37/10', '61/10'] }, 'global', 'dutching-calculator');
  assert.equal(view.figures.lost, '£9.99');
  assert.ok(
    view.notes.includes(
      'Rounding each stake to the cent makes your stakes add up to £9.99, not the £10.00 total stake, so Lost if none win is the £9.99 actually staked.',
    ),
    view.notes.join(' | '),
  );
});

test('stakes that round to more than the total typed say so too', () => {
  const view = dutchView({ stake: '10', odds: ['2.5', '3.5', '4.5'] }, 'au', 'dutching-calculator');
  assert.equal(view.figures.lost, '$10.01');
  assert.ok(
    view.notes.includes(
      'Rounding each stake to the cent makes your stakes add up to $10.01, not the $10.00 total stake, so Lost if none win is the $10.01 actually staked.',
    ),
    view.notes.join(' | '),
  );
});

test('stakes that add up exactly to the total typed, or no figures at all, carry no rounding-sum note', () => {
  const exact = dutchView({ stake: '100', odds: ['2.5', '4', '5'] }, 'au', 'dutching-calculator');
  assert.equal(exact.figures.lost, '$100.00');
  assert.ok(!exact.notes.some((note) => note.includes('add up to')), exact.notes.join(' | '));
  assert.deepEqual(dutchView({ stake: '', odds: ['', ''] }, 'au', 'dutching-calculator').notes, []);
});

test('the no-profit note refers to the amount staked, not the total stake, when rounding moved the sum', () => {
  const view = dutchView({ stake: '10', odds: ['2', '3', '4'] }, 'au', 'dutching-calculator');
  assert.deepEqual(view.notes.slice(0, 2), [
    'At 108.33% combined chance, a winning selection returns less than the $10.01 staked.',
    'Rounding each stake to the cent makes your stakes add up to $10.01, not the $10.00 total stake, so Lost if none win is the $10.01 actually staked.',
  ]);
});

test('a bet that cannot be worked out shows dashes, asks for what is missing and reports nothing', () => {
  const empty = dutchView({ stake: '', odds: ['', ''] }, 'au', 'dutching-calculator');
  assert.deepEqual(empty.figures, { return: DASH, profit: DASH, lost: DASH, chance: DASH });
  assert.equal(empty.message, 'Enter your total stake and the odds of at least 2 selections');
  assert.equal(empty.stakeRefusal, null, 'an untouched form shows no error');
  assert.equal(empty.selectionsRefusal, null);
  assert.deepEqual(empty.working, {});
  assert.equal(empty.use, null);

  const one = dutchView({ stake: '0', odds: ['2.50', ''] }, 'global', 'dutching-calculator');
  assert.equal(one.stakeRefusal, 'The stake must be more than 0');
  assert.deepEqual(one.selectionsRefusal, { row: 1, reason: 'Enter odds for at least 2 selections' });
  assert.deepEqual(one.rowStakes, [null, null]);
});

test('the dutching page starts on decimal odds on AU and fractional on Global', () => {
  assert.deepEqual(calculatorPage('au', 'dutching-calculator').preset, { type: 'dutching', oddsFormat: 'decimal' });
  assert.deepEqual(calculatorPage('global', 'dutching-calculator').preset, { type: 'dutching', oddsFormat: 'fractional' });
});
