import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculatorPage } from '../data/calculators.ts';
import { calculateDutch, type DutchOutcome, type DutchResult } from './dutch-calc.ts';
import { formatMoney, formatPercent } from './format.ts';

function result(outcome: DutchOutcome): DutchResult {
  assert.ok(outcome.ok, JSON.stringify(outcome));
  return outcome.result;
}

function issues(outcome: DutchOutcome): readonly unknown[] {
  assert.ok(!outcome.ok, 'expected the bet to be refused');
  return outcome.issues;
}

test('each stake is the total in proportion to 1/odds, and every winner returns the same', () => {
  // 1/2.5 + 1/4 + 1/5 = 0.85; 85 x 0.40 / 0.85 = 40, 85 x 0.25 / 0.85 = 25, 85 x 0.20 / 0.85 = 20.
  const dutch = result(calculateDutch({ stake: '85', odds: ['2.50', '4.00', '5.00'] }));
  assert.deepEqual(
    dutch.selections.map(({ row, stake, return: paid, profit }) => ({ row, stake, return: paid, profit })),
    [
      { row: 0, stake: 40, return: 100, profit: 15 },
      { row: 1, stake: 25, return: 100, profit: 15 },
      { row: 2, stake: 20, return: 100, profit: 15 },
    ],
  );
  assert.equal(dutch.staked, 85);
  assert.equal(dutch.lossIfNoneWin, 85);
  assert.equal(Number(dutch.combinedChance.toFixed(9)), 85);
  assert.equal(dutch.returnsDiffer, false);
  assert.equal(dutch.noProfit, false);
});

test('fractional, American and evens prices split the same way as their decimal prices', () => {
  const dutch = result(calculateDutch({ stake: '85', odds: ['6/4', '+300', '4/1'] }));
  assert.deepEqual(dutch.selections.map((selection) => selection.stake), [40, 25, 20]);
  assert.deepEqual(result(calculateDutch({ stake: '30', odds: ['evens', '2/1'] })).selections.map((s) => s.stake), [18, 12]);
});

test('each stake is rounded to the cent, and returns that rounding moves apart are flagged', () => {
  // 1/4 + 1/5 + 1/6 = 0.61667: stakes 40.54, 32.43 and 27.03; returns 162.16, 162.15 and 162.18.
  const dutch = result(calculateDutch({ stake: '100', odds: ['3/1', '4/1', '5/1'] }));
  assert.deepEqual(dutch.selections.map((selection) => selection.stake), [40.54, 32.43, 27.03]);
  assert.deepEqual(dutch.selections.map((selection) => selection.return), [162.16, 162.15, 162.18]);
  assert.deepEqual(dutch.selections.map((selection) => selection.profit), [62.16, 62.15, 62.18]);
  assert.equal(dutch.staked, 100);
  assert.equal(dutch.lowestReturn, 162.15);
  assert.equal(dutch.highestReturn, 162.18);
  assert.equal(dutch.returnsDiffer, true);
});

test('the stakes can add up to a cent off the total typed, and the loss if none win is what was staked', () => {
  // Three selections at 2.00 take a third each: 3.333 -> 3.33, so 9.99 is staked and each returns 6.66.
  const dutch = result(calculateDutch({ stake: '10', odds: ['2.00', '2.00', '2.00'] }));
  assert.deepEqual(dutch.selections.map((selection) => selection.stake), [3.33, 3.33, 3.33]);
  assert.equal(dutch.staked, 9.99);
  assert.equal(dutch.lossIfNoneWin, 9.99);
  assert.equal(dutch.selections[0].return, 6.66);
  assert.equal(dutch.selections[0].profit, -3.33);
});

test('a combined chance of 100% or more means a winner returns no more than the stake', () => {
  // 1/1.8 + 1/2 = 105.56%: stakes 100 / 1.8 / 1.0556 = 52.63 and 100 / 2 / 1.0556 = 47.37; returns 94.73 and 94.74.
  const over = result(calculateDutch({ stake: '100', odds: ['1.80', '2.00'] }));
  assert.deepEqual(over.selections.map((selection) => selection.stake), [52.63, 47.37]);
  assert.deepEqual(over.selections.map((selection) => selection.return), [94.73, 94.74]);
  assert.equal(over.noProfit, true);
  assert.ok(over.selections.every((selection) => selection.return < over.staked));

  const even = result(calculateDutch({ stake: '50', odds: ['2.00', '2.00'] }));
  assert.equal(even.combinedChance, 100);
  assert.equal(even.noProfit, true);
  assert.deepEqual(even.selections.map((selection) => selection.profit), [0, 0]);
});

test('rows left empty are skipped, and the selections keep their own row numbers', () => {
  const dutch = result(calculateDutch({ stake: '85', odds: ['2.50', '', '4.00', '5.00'] }));
  assert.deepEqual(dutch.selections.map((selection) => selection.row), [0, 2, 3]);
});

test('an empty stake or fewer than two priced selections gives no figures, without calling either a mistake', () => {
  assert.deepEqual(issues(calculateDutch({ stake: '', odds: ['2.50', '4.00'] })), [
    { field: 'stake', refusal: { code: 'empty', reason: 'Enter a stake' } },
  ]);
  assert.deepEqual(issues(calculateDutch({ stake: '10', odds: ['', ''] })), [
    { field: 'selections', refusal: { code: 'empty', reason: 'Enter odds for at least 2 selections' } },
  ]);
});

test('a zero or unreadable stake, unreadable odds and a single selection are each refused with a reason', () => {
  assert.deepEqual(issues(calculateDutch({ stake: '0', odds: ['2.50', '4.00'] })), [
    { field: 'stake', refusal: { code: 'invalid', reason: 'The stake must be more than 0' } },
  ]);
  assert.deepEqual(issues(calculateDutch({ stake: 'ten', odds: ['2.50', '4.00'] })), [
    { field: 'stake', refusal: { code: 'invalid', reason: 'Enter an amount like 10 or 2.50' } },
  ]);
  assert.deepEqual(issues(calculateDutch({ stake: '10', odds: ['2.50', '1.00', 'abc'] })), [
    { field: 'odds', row: 1, refusal: { code: 'invalid', reason: 'Odds must be above 1.00' } },
    { field: 'odds', row: 2, refusal: { code: 'invalid', reason: 'Can\'t read "abc". Try 3.00, 2/1, +200 or evens.' } },
  ]);
  assert.deepEqual(issues(calculateDutch({ stake: '10', odds: ['2.50', ''] })), [
    { field: 'selections', refusal: { code: 'invalid', reason: 'Enter odds for at least 2 selections' } },
  ]);
});

test('a stake too small to give every selection a cent is refused rather than staking nothing on one', () => {
  assert.deepEqual(issues(calculateDutch({ stake: '0.02', odds: ['1.10', '500'] })), [
    { field: 'stake', refusal: { code: 'invalid', reason: 'The stake is too small to give every selection at least 0.01' } },
  ]);
});

// The dutching pages' FAQ money figures, worked out here by calculateDutch and
// formatMoney and found in the copy, so the copy can never disagree with the tool.
const FAQ_EXAMPLES = [
  { edition: 'au', odds: ['2.50', '4.00', '5.00'], over: ['1.80', '2.00'] },
  { edition: 'global', odds: ['6/4', '3/1', '4/1'], over: ['4/5', 'evens'] },
] as const;

test('every money figure in the dutching FAQs is what the calculator works out', () => {
  for (const { edition, odds, over } of FAQ_EXAMPLES) {
    const copy = calculatorPage(edition, 'dutching-calculator').faq.map((item) => item.answer).join(' ');
    const money = (amount: number): string => formatMoney(amount, edition);
    const dutch = result(calculateDutch({ stake: '85', odds }));
    const [first, second, third] = dutch.selections.map((selection) => money(selection.stake));
    const expected = [
      `${money(85)} on ${odds[0]}, ${odds[1]} and ${odds[2]} splits into ${first}, ${second} and ${third}`,
      `whichever wins returns ${money(dutch.lowestReturn)}, a profit of ${money(dutch.lowestProfit)}`,
      `you lose the whole ${money(dutch.lossIfNoneWin)} total stake`,
      `the example above adds up to ${formatPercent(dutch.combinedChance)}`,
    ];
    assert.equal(dutch.returnsDiffer, false, edition);
    const overround = result(calculateDutch({ stake: '100', odds: over }));
    assert.equal(overround.noProfit, true, edition);
    const returns = overround.selections.map((selection) => money(selection.return)).sort();
    expected.push(`${money(100)} on ${over[0]} and ${over[1]} returns ${returns[0]} or ${returns[1]}, whichever wins`);
    for (const figure of expected) assert.ok(copy.includes(figure), `${edition}: ${figure}`);
  }
});

test('the dutching pages say the whole stake is lost if none win, and never promise a profit', () => {
  for (const edition of ['au', 'global'] as const) {
    const page = calculatorPage(edition, 'dutching-calculator');
    const copy = [page.title, page.description, ...page.faq.flatMap((item) => [item.question, item.answer]), page.alsoSearchedAs]
      .join(' ')
      .toLowerCase();
    assert.match(copy, /if none of them win, you lose the whole stake/);
    assert.match(copy, /dutching calculator/);
    assert.match(copy, /dutch betting calculator/);
    for (const phrase of ['guaranteed', 'risk-free', 'risk free', 'sure profit', 'free bet', 'bonus', 'promotion', 'aceodds', 'oddschecker']) {
      assert.ok(!copy.includes(phrase), `${edition}: ${phrase}`);
    }
  }
});
