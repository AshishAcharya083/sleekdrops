import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BET_TYPES,
  EMPTY_SELECTION,
  calculateBet,
  lineCount,
  parseStake,
  type Bet,
  type BetResult,
  type Selection,
} from './bet-calc.ts';

const QUARTER: Bet['placeTerms'] = { kind: 'fraction', fraction: '1/4' };

function bet(overrides: Partial<Bet>): Bet {
  return {
    edition: 'global',
    type: 'single',
    stake: '10',
    stakeIs: 'per-line',
    eachWay: false,
    placeTerms: null,
    selections: [],
    bonus: null,
    ...overrides,
  };
}

function pick(odds: string, overrides: Partial<Selection> = {}): Selection {
  return { ...EMPTY_SELECTION, odds, ...overrides };
}

function settled(result: BetResult): Extract<BetResult, { status: 'settled' }> {
  assert.equal(result.status, 'settled', JSON.stringify(result));
  if (result.status !== 'settled') throw new Error('not settled');
  return result;
}

const cents = (amount: number): number => Math.round(amount * 100);

/** Every figure is whole cents, the lines and bonus add up to the return, and the return less the stake is the profit. */
function assertAddsUp(result: Extract<BetResult, { status: 'settled' }>): void {
  const figures = [
    result.totalReturn,
    result.profit,
    result.bonus?.amount ?? 0,
    ...result.lines.flatMap((line) => [line.return, ...line.parts.map((part) => part.return)]),
  ];
  for (const figure of figures) assert.equal(figure, Number(figure.toFixed(2)), `${figure} is not a whole number of cents`);
  for (const line of result.lines) {
    assert.equal(cents(line.return), line.parts.reduce((total, part) => total + cents(part.return), 0), line.label);
  }
  const linesAndBonus = result.lines.reduce((total, line) => total + cents(line.return), cents(result.bonus?.amount ?? 0));
  assert.equal(cents(result.totalReturn), linesAndBonus);
  assert.equal(cents(result.totalReturn) - cents(result.stake.total), cents(result.profit));
}

function assertMoney(actual: number, expected: number, message?: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ''} expected ${expected}, got ${actual}`);
}

test('every bet type makes its full number of lines', () => {
  const expected: [Bet['type'], number, number][] = [
    ['single', 1, 1],
    ['single', 5, 5],
    ['multi', 2, 1],
    ['multi', 20, 1],
    ['same-game-multi', 1, 1],
    ['doubles', 4, 6],
    ['trebles', 5, 10],
    ['round-robin', 3, 10],
    ['trixie', 3, 4],
    ['patent', 3, 7],
    ['yankee', 4, 11],
    ['lucky-15', 4, 15],
    ['super-yankee', 5, 26],
    ['lucky-31', 5, 31],
    ['heinz', 6, 57],
    ['lucky-63', 6, 63],
    ['super-heinz', 7, 120],
    ['goliath', 8, 247],
  ];
  for (const [type, selections, lines] of expected) assert.equal(lineCount(type, selections), lines, `${type} on ${selections}`);
  assert.deepEqual(new Set(expected.map(([type]) => type)), new Set(BET_TYPES));
});

test('a won single returns its stake times the price', () => {
  const result = settled(calculateBet(bet({ selections: [pick('2/1')] })));
  assert.equal(result.totalReturn, 30);
  assert.equal(result.profit, 20);
  assert.equal(result.lines[0].parts[0].text, '£10.00 × 3.00 = £30.00');
});

test('a multi multiplies every leg, and the working shows each leg and the product', () => {
  const result = settled(
    calculateBet(bet({ type: 'multi', selections: [pick('3.50'), pick('11/4'), pick('6/4')] })),
  );
  assert.equal(result.totalReturn, 328.13);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].label, '1 + 2 + 3');
  assert.equal(result.lines[0].group, 'Trebles');
  assert.equal(result.lines[0].parts[0].text, '3.50 × 3.75 × 2.50 = 32.8125, £10.00 × 32.8125 = £328.13');
});

test('a long multi of big prices still shows its product in the working', () => {
  const selections = Array.from({ length: 20 }, () => pick('12.00'));
  const result = settled(calculateBet(bet({ type: 'multi', stake: '1', selections })));
  assert.equal(result.lines[0].parts[0].text.split(', ')[0].endsWith('= 3.8338e+21'), true);
});

test('a lost leg ends a multi', () => {
  const result = settled(
    calculateBet(bet({ type: 'multi', selections: [pick('2.00'), pick('3.00', { outcome: 'lost' })] })),
  );
  assert.equal(result.totalReturn, 0);
  assert.equal(result.profit, -10);
});

test('a void leg settles at 1.00 in a multi and returns the stake on a single', () => {
  const multi = settled(
    calculateBet(bet({ type: 'multi', selections: [pick('3.00'), pick('5.00', { outcome: 'void' })] })),
  );
  assert.equal(multi.totalReturn, 30);
  assert.equal(multi.lines[0].parts[0].legs[1].text, '2 void: counts as 1.00');

  const single = settled(calculateBet(bet({ selections: [pick('', { outcome: 'void' })] })));
  assert.equal(single.totalReturn, 10);
});

test('a dead heat divides the stake by the runners in the tie', () => {
  const result = settled(
    calculateBet(
      bet({
        edition: 'au',
        type: 'multi',
        selections: [pick('2.10'), pick('3.50'), pick('2.50', { outcome: 'dead-heat', deadHeatRunners: 2 }), pick('2.00')],
      }),
    ),
  );
  assertMoney(result.totalReturn, 183.75);
  assert.equal(result.lines[0].parts[0].legs[2].text, '3 won at 2.50, dead heat of 2 runners: 2.50 ÷ 2 = 1.25');
});

test('Rule 4 comes off the winnings before a dead heat on the same leg', () => {
  const result = settled(
    calculateBet(
      bet({ selections: [pick('4/1', { outcome: 'dead-heat', deadHeatRunners: 2, winDeduction: 25, placeDeduction: 25 })] }),
    ),
  );
  // 4/1 less 25p is 3/1 (4.00), and the dead heat halves it to 2.00: dividing first would give 21.25.
  assert.equal(result.totalReturn, 20);
  assert.equal(
    result.lines[0].parts[0].legs[0].text,
    '1 won at 5.00, less 25p Rule 4 = 4.00, dead heat of 2 runners: 4.00 ÷ 2 = 2.00',
  );
});

test('each way doubles the stake into a win part and a place part at the place fraction', () => {
  const result = settled(
    calculateBet(bet({ eachWay: true, placeTerms: { kind: 'fraction', fraction: '1/5' }, selections: [pick('10/1')] })),
  );
  assert.equal(result.stake.total, 20);
  assert.equal(result.stake.text, '1 bet × £10.00 × 2 (each way) = £20.00 total stake');
  // Win 11.00 × 10 = 110, place 1 + 10/5 = 3.00 × 10 = 30.
  assert.equal(result.totalReturn, 140);
  assert.equal(result.lines[0].stake, 20);
});

test('a placed selection loses its win part and collects its place part', () => {
  const result = settled(
    calculateBet(bet({ eachWay: true, placeTerms: QUARTER, selections: [pick('9/1', { outcome: 'placed' })] })),
  );
  assert.equal(result.totalReturn, 32.5);
});

test('a dead heat for first leaves the place part whole; one for the last place halves the place part', () => {
  const forFirst = settled(
    calculateBet(
      bet({ eachWay: true, placeTerms: QUARTER, selections: [pick('8/1', { outcome: 'dead-heat', deadHeatRunners: 2 })] }),
    ),
  );
  assert.equal(forFirst.totalReturn, 45 + 30);

  const forPlace = settled(
    calculateBet(
      bet({
        eachWay: true,
        placeTerms: { kind: 'fraction', fraction: '1/5' },
        selections: [pick('10/1', { outcome: 'dead-heat', deadHeatRunners: 2, deadHeatFor: 'place' })],
      }),
    ),
  );
  assert.equal(forPlace.totalReturn, 15);
});

test('with each way on and no place terms the result asks for them instead of a figure', () => {
  const result = calculateBet(bet({ edition: 'au', eachWay: true, selections: [pick('12/5'), pick('6/5')], type: 'multi' }));
  assert.equal(result.status, 'needs-place-terms');
  assert.equal('totalReturn' in result, false);
  assert.equal(result.stake?.text, '1 bet × $10.00 × 2 (each way) = $20.00 total stake');
});

test('a selection\'s own place terms override the bet\'s, and fill them when the bet has none', () => {
  const result = settled(
    calculateBet(
      bet({
        type: 'doubles',
        eachWay: true,
        placeTerms: null,
        selections: [
          pick('5.00', { placeTerms: QUARTER }),
          pick('5.00', { placeTerms: { kind: 'fraction', fraction: '1/5' } }),
        ],
      }),
    ),
  );
  // Win 5 × 5 = 25, place 2.00 × 1.80 = 3.60, each on 10.
  assertMoney(result.totalReturn, 250 + 36);
});

test('AU each way takes a separate place price, with win and place deductions in cents', () => {
  const placePrice = { kind: 'price' } as const;
  const plain = settled(
    calculateBet(
      bet({ edition: 'au', eachWay: true, placeTerms: placePrice, selections: [pick('5.00', { placeOdds: '1.80' })] }),
    ),
  );
  assertMoney(plain.totalReturn, 50 + 18);

  const deducted = settled(
    calculateBet(
      bet({
        edition: 'au',
        eachWay: true,
        placeTerms: placePrice,
        selections: [pick('5.00', { placeOdds: '1.80', winDeduction: 15, placeDeduction: 10 })],
      }),
    ),
  );
  // Win 1 + 4.00 × 0.85 = 4.40, place 1 + 0.80 × 0.90 = 1.72.
  assertMoney(deducted.totalReturn, 44 + 17.2);
  const [win, place] = deducted.lines[0].parts;
  assert.equal(win.legs[0].text, '1 won at 5.00, less 15c win deduction = 4.40');
  assert.equal(place.legs[0].text, '1 place part, place price 1.80, less 10c place deduction = 1.72');
});

test('a Global Lucky 15 each way with Rule 4 settles every line as the bookmaker would', () => {
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-15',
        stake: '1',
        eachWay: true,
        placeTerms: QUARTER,
        selections: [
          pick('4/1', { winDeduction: 20, placeDeduction: 20 }),
          pick('6/1', { outcome: 'placed' }),
          pick('2/1'),
          pick('7/2', { outcome: 'lost' }),
        ],
      }),
    ),
  );
  assert.equal(result.stake.text, '15 bets × £1.00 × 2 (each way) = £30.00 total stake');
  assert.equal(result.lines.length, 15);
  const byGroup = (group: string): number =>
    result.lines.filter((line) => line.group === group).reduce((total, line) => total + line.return, 0);
  assertMoney(byGroup('Singles'), 13, 'singles');
  assertMoney(byGroup('Doubles'), 23.55, 'doubles');
  assertMoney(byGroup('Trebles'), 6.75, 'trebles');
  assertMoney(byGroup('4-folds'), 0, 'four-fold');
  assertMoney(result.totalReturn, 43.3);
  assertMoney(result.profit, 13.3);
  const firstSingle = result.lines[0];
  assert.equal(firstSingle.parts[0].legs[0].text, '1 won at 5.00, less 20p Rule 4 = 4.20');
  assert.equal(firstSingle.parts[1].legs[0].text, '1 place part, 1/4 of 5.00 = 2.00, less 20p Rule 4 = 1.80');
});

test('a total stake is shared across every line and part', () => {
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-15',
        stake: '30',
        stakeIs: 'total',
        eachWay: true,
        placeTerms: QUARTER,
        selections: [pick('2.00'), pick('2.00'), pick('2.00'), pick('2.00')],
      }),
    ),
  );
  assert.equal(result.stake.unitStake, 1);
  assert.equal(result.stake.total, 30);
});

test('a total stake that does not split into whole pence a bet is refused with the nearest totals that do', () => {
  const fourAtEvens = [pick('2.00'), pick('2.00'), pick('2.00'), pick('2.00')];
  const uneven = calculateBet(bet({ type: 'lucky-15', stake: '1', stakeIs: 'total', selections: fourAtEvens }));
  assert.equal(uneven.status, 'incomplete');
  assert.equal(uneven.stake, null);
  assert.deepEqual(uneven.issues, [
    { field: 'stake', selection: null, refusal: { code: 'invalid', reason: "£1.00 doesn't split evenly over 15 bets. Try £0.90 or £1.05" } },
  ]);

  const eachWay = calculateBet(
    bet({ edition: 'au', type: 'lucky-15', stake: '0.20', stakeIs: 'total', eachWay: true, placeTerms: QUARTER, selections: fourAtEvens }),
  );
  assert.equal(eachWay.issues[0].refusal.reason, "$0.20 doesn't split evenly over 15 bets each way. Try $0.30");

  const even = settled(calculateBet(bet({ type: 'lucky-15', stake: '0.90', stakeIs: 'total', selections: fourAtEvens })));
  assert.equal(even.stake.unitStake, 0.06);
  assert.equal(even.stake.text, '15 bets × £0.06 = £0.90 total stake');
});

test('every system bet returns the sum of its winning lines, each its legs\' prices multiplied', () => {
  const won = (...prices: string[]): Selection[] => prices.map((price) => pick(price));
  const lost = pick('2.00', { outcome: 'lost' });
  const voided = pick('', { outcome: 'void' });
  const examples: { type: Bet['type']; selections: Selection[]; staked: number; returns: number; why: string }[] = [
    // Only 2 × 3 × 4 of the 4 trebles has no lost leg.
    { type: 'trebles', selections: [...won('2.00', '3.00', '4.00'), lost], staked: 4, returns: 24, why: '2 × 3 × 4' },
    { type: 'trixie', selections: won('2.00', '3.00', '4.00'), staked: 4, returns: 50, why: 'doubles 6 + 8 + 12, treble 24' },
    { type: 'patent', selections: won('2.00', '3.00', '4.00'), staked: 7, returns: 59, why: 'singles 2 + 3 + 4 and the trixie 50' },
    {
      type: 'yankee',
      selections: won('2.00', '3.00', '4.00', '5.00'),
      staked: 11,
      returns: 345,
      why: 'doubles 6 + 8 + 10 + 12 + 15 + 20, trebles 24 + 30 + 40 + 60, 4-fold 120',
    },
    // Every line is 2 to the power of its winners, so the 31 lines return 3^5 less the 1 empty line.
    { type: 'lucky-31', selections: won('2.00', '2.00', '2.00', '2.00', '2.00'), staked: 31, returns: 242, why: '3^5 - 1' },
    // Every line with the loser returns nothing, leaving the yankee on the other four.
    { type: 'super-yankee', selections: [...won('2.00', '3.00', '4.00', '5.00'), lost], staked: 26, returns: 345, why: 'the yankee 345' },
    // With five legs at 2.00 and one void at 1.00, every line is 2 to the power of its winners: 3^5 × 2 - 1 - 11.
    { type: 'heinz', selections: [...won('2.00', '2.00', '2.00', '2.00', '2.00'), voided], staked: 57, returns: 474, why: '486 less the 1 empty and 11 single lines' },
    // Four winners at 2.00 make 3^4 - 1 = 80 across the lines of the four, and every other line has a loser.
    { type: 'lucky-63', selections: [...won('2.00', '2.00', '2.00', '2.00'), lost, lost], staked: 63, returns: 80, why: '3^4 - 1' },
    { type: 'super-heinz', selections: won('2.00', '2.00', '2.00', '2.00', '2.00', '2.00', '2.00'), staked: 120, returns: 2172, why: '3^7 - 1 - 14' },
    { type: 'goliath', selections: won('2.00', '2.00', '2.00', '2.00', '2.00', '2.00', '2.00', '2.00'), staked: 247, returns: 6544, why: '3^8 - 1 - 16' },
  ];
  for (const { type, selections, staked, returns, why } of examples) {
    const result = settled(calculateBet(bet({ type, stake: '1', selections })));
    assert.equal(result.stake.total, staked, `${type} stake`);
    assertMoney(result.totalReturn, returns, `${type} (${why})`);
    assertMoney(result.profit, returns - staked, `${type} profit`);
  }
});

test('a round robin is 3 doubles, a treble and 3 pairs of single stakes about', () => {
  const allWon = settled(
    calculateBet(bet({ type: 'round-robin', stake: '1', selections: [pick('2.00'), pick('3.00'), pick('4.00')] })),
  );
  assert.equal(allWon.stake.total, 10);
  // Doubles 6 + 8 + 12, treble 24, single stakes about 4 + 4 + 5 + 5 + 6 + 6.
  assertMoney(allWon.totalReturn, 26 + 24 + 30);
  assert.deepEqual(
    allWon.lines.filter((line) => line.kind === 'single-stakes-about').map((line) => line.label),
    ['1 then 2', '2 then 1', '1 then 3', '3 then 1', '2 then 3', '3 then 2'],
  );

  const firstLost = settled(
    calculateBet(
      bet({ type: 'round-robin', stake: '1', selections: [pick('2.00', { outcome: 'lost' }), pick('3.00'), pick('4.00')] }),
    ),
  );
  // Only 2 + 3 (12) and single stakes about: 1 then 2 (0), 2 then 1 (2), 1 then 3 (0), 3 then 1 (3), 2 then 3 (6), 3 then 2 (6).
  assertMoney(firstLost.totalReturn, 12 + 17);
});

test('a tote selection takes its dividends in place of a price and deductions', () => {
  const result = settled(
    calculateBet(
      bet({
        edition: 'au',
        stake: '5',
        eachWay: true,
        selections: [pick('$4.60', { tote: true, placeOdds: '1.90', winDeduction: 20 })],
      }),
    ),
  );
  assertMoney(result.totalReturn, 23 + 9.5);
  assert.equal(result.lines[0].parts[0].legs[0].text, '1 won, tote dividend 4.60');
});

test('a same game multi pays the one combined price the bookmaker quotes', () => {
  const result = settled(
    calculateBet(bet({ edition: 'au', type: 'same-game-multi', stake: '20', eachWay: true, selections: [pick('13/2')] })),
  );
  assert.equal(result.stake.text, '1 bet × $20.00 = $20.00 total stake');
  assert.equal(result.totalReturn, 150);
  assert.equal(result.lines[0].label, 'Same game multi');
});

test('a Lucky 15 bonus boosts a lone winner\'s single', () => {
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-15',
        stake: '1',
        bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn: 'returns' },
        selections: [pick('4/1'), pick('2.00', { outcome: 'lost' }), pick('2.00', { outcome: 'lost' }), pick('2.00', { outcome: 'lost' })],
      }),
    ),
  );
  // The single returns 5.00; double the odds adds its 4.00 winnings again.
  assert.equal(result.bonus?.amount, 4);
  assert.equal(result.bonus?.text, '1 winner: its single pays 2 × the odds, adding £4.00');
  assert.equal(result.totalReturn, 9);
});

test('a Lucky 15 bonus adds its percentage to the win returns when every selection wins', () => {
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-15',
        stake: '1',
        bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn: 'returns' },
        selections: [pick('2.00'), pick('2.00'), pick('2.00'), pick('2.00')],
      }),
    ),
  );
  // Singles 8, doubles 24, trebles 32 and the 4-fold 16 make 80.
  assert.equal(result.bonus?.amount, 8);
  assert.equal(result.totalReturn, 88);
});

test('an all-winners bonus paid on winnings leaves the stakes out of its base', () => {
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-15',
        stake: '1',
        bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn: 'winnings' },
        selections: [pick('5/1'), pick('5/1'), pick('5/1'), pick('5/1')],
      }),
    ),
  );
  // The 15 lines return 2,400.00 on 15.00 staked, so the winnings are 2,385.00.
  assert.equal(result.bonus?.amount, 238.5);
  assert.equal(result.bonus?.text, 'All 4 won: 10% of the win-part winnings £2,385.00 adds £238.50');
  assert.equal(result.totalReturn, 2638.5);
});

test('a one-winner bonus on an each way Lucky 15 boosts the win part only', () => {
  const lost = pick('2.00', { outcome: 'lost' });
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-15',
        stake: '1',
        eachWay: true,
        placeTerms: QUARTER,
        bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 0, allWinnersOn: 'returns' },
        selections: [pick('4/1'), lost, lost, lost],
      }),
    ),
  );
  // Win single 5.00 and place single 2.00 at 1/4 odds; doubling the odds adds 4.00 to the win part.
  assert.equal(result.bonus?.amount, 4);
  assert.equal(result.totalReturn, 11);
});

test('a void selection cancels the bonus', () => {
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-15',
        stake: '1',
        bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn: 'returns' },
        selections: [pick('4/1'), pick('2.00', { outcome: 'void' }), pick('2.00', { outcome: 'lost' }), pick('2.00', { outcome: 'lost' })],
      }),
    ),
  );
  assert.deepEqual(result.bonus, { amount: 0, text: 'A selection was void: no bonus applies' });
});

test('no bonus is added with neither one winner nor all of them', () => {
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-31',
        stake: '1',
        bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn: 'returns' },
        selections: [pick('2.00'), pick('2.00'), pick('2.00', { outcome: 'lost' }), pick('2.00', { outcome: 'lost' }), pick('2.00', { outcome: 'lost' })],
      }),
    ),
  );
  assert.deepEqual(result.bonus, { amount: 0, text: '2 winners: no bonus applies' });
});

test('invalid or missing odds leave the bet incomplete with the field and its reason', () => {
  const result = calculateBet(bet({ type: 'multi', selections: [pick('2/'), pick('')] }));
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(result.issues, [
    {
      field: 'odds',
      selection: 0,
      refusal: { code: 'invalid', reason: 'Can\'t read "2/". Try 3.00, 2/1, +200 or evens.' },
    },
    { field: 'odds', selection: 1, refusal: { code: 'empty', reason: 'Enter odds' } },
  ]);
});

test('a lost selection needs no odds to settle', () => {
  const result = settled(calculateBet(bet({ type: 'doubles', selections: [pick('2.00'), pick('', { outcome: 'lost' })] })));
  assert.equal(result.totalReturn, 0);
});

test('the wrong number of selections, a bad stake or out-of-range figures are refused', () => {
  const wrongCount = calculateBet(bet({ type: 'lucky-15', selections: [pick('2.00')] }));
  assert.equal(wrongCount.status, 'incomplete');
  assert.deepEqual(wrongCount.issues[0], {
    field: 'selections',
    selection: null,
    refusal: { code: 'invalid', reason: 'This bet takes 4 selections' },
  });

  const outOfRange = calculateBet(
    bet({ selections: [pick('2.00', { winDeduction: 100, outcome: 'dead-heat', deadHeatRunners: 1 })] }),
  );
  assert.deepEqual(
    outOfRange.status === 'incomplete' && outOfRange.issues.map((issue) => issue.field),
    ['win-deduction', 'dead-heat-runners'],
  );

  const badStake = calculateBet(bet({ stake: 'ten', selections: [pick('2.00')] }));
  assert.equal(badStake.status, 'incomplete');
  assert.equal(badStake.stake, null);
});

test('a stake is read as money and refused with a reason when it cannot be', () => {
  assert.deepEqual(parseStake(' $2.50 '), { ok: true, amount: 2.5 });
  assert.deepEqual(parseStake('1,000'), { ok: true, amount: 1000 });
  assert.deepEqual(parseStake(''), { ok: false, refusal: { code: 'empty', reason: 'Enter a stake' } });
  assert.deepEqual(parseStake('0'), { ok: false, refusal: { code: 'invalid', reason: 'The stake must be more than 0' } });
  assert.deepEqual(parseStake('2.505'), {
    ok: false,
    refusal: { code: 'invalid', reason: 'Enter an amount like 10 or 2.50' },
  });
  assert.deepEqual(parseStake('1000001'), {
    ok: false,
    refusal: { code: 'invalid', reason: 'The stake must be 1,000,000 or less' },
  });
});

test('the ticket\'s Global Lucky 15 each way settles to the penny, and its working adds up to the return shown', () => {
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-15',
        stake: '1',
        eachWay: true,
        placeTerms: QUARTER,
        bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn: 'returns' },
        selections: [
          pick('4/1', { winDeduction: 20, placeDeduction: 20 }),
          pick('6/1', { outcome: 'placed' }),
          pick('3/1', { outcome: 'dead-heat', deadHeatFor: 'place', deadHeatRunners: 2 }),
          pick('7/2', { outcome: 'lost' }),
        ],
      }),
    ),
  );
  assert.equal(result.stake.total, 30);
  assert.equal(result.totalReturn, 24.79);
  assert.equal(result.profit, -5.21);
  assert.equal(result.bonus?.amount, 3.2);
  // Place parts 1.80, 2.50 and 0.875 settle the lines at 0.88, 1.58, 2.19 and 3.94, not their unrounded 0.875, 1.575, 2.1875 and 3.9375.
  assert.deepEqual(
    result.lines.filter((line) => line.return > 0).map((line) => [line.label, line.return]),
    [['1', 6], ['2', 2.5], ['3', 0.88], ['1 + 2', 4.5], ['1 + 3', 1.58], ['2 + 3', 2.19], ['1 + 2 + 3', 3.94]],
  );
  assert.equal(
    result.lines.find((line) => line.label === '1 + 3')?.parts[1].text,
    '1.80 × 0.875 = 1.575, £1.00 × 1.575 = £1.58',
  );
  assertAddsUp(result);
});

test('each way rounds the win part and the place part to the penny before adding them', () => {
  const result = settled(calculateBet(bet({ stake: '1', eachWay: true, placeTerms: QUARTER, selections: [pick('13/8')] })));
  const [win, place] = result.lines[0].parts;
  assert.equal(win.return, 2.63);
  assert.equal(place.return, 1.41);
  assert.equal(place.text, '£1.00 × 1.4063 = £1.41');
  // Unrounded, 2.625 + 1.40625 would make 4.03.
  assert.equal(result.totalReturn, 4.04);
  assert.equal(result.profit, 2.04);
  assertAddsUp(result);
});

test('a single stakes about rounds each single to the cent before working out the stake rolled on', () => {
  const result = settled(
    calculateBet(bet({ type: 'round-robin', stake: '0.50', selections: [pick('1.25'), pick('1.75'), pick('2.10')] })),
  );
  const firstThenSecond = result.lines.find((line) => line.label === '1 then 2');
  assert.equal(firstThenSecond?.return, 1.01);
  assert.equal(
    firstThenSecond?.parts[0].text,
    '£0.50 × 1.25 = £0.63, £0.50 on to 2 × 1.75 = £0.88, return £1.01',
  );
  assert.equal(result.stake.total, 5);
  assertAddsUp(result);
});

test('a one-winner Lucky 15 bonus is worked from the settled single and paid to the penny', () => {
  const lost = pick('2.00', { outcome: 'lost' });
  const result = settled(
    calculateBet(
      bet({
        type: 'lucky-15',
        stake: '0.50',
        bonus: { oneWinnerOddsMultiplier: 1.5, allWinnersPercent: 10, allWinnersOn: 'returns' },
        selections: [pick('13/8'), lost, lost, lost],
      }),
    ),
  );
  // The single settles at 1.31, so its winnings are 0.81 and half of them again is 0.405.
  assert.equal(result.lines[0].return, 1.31);
  assert.equal(result.bonus?.amount, 0.41);
  assert.equal(result.bonus?.text, '1 winner: its single pays 1.5 × the odds, adding £0.41');
  assert.equal(result.totalReturn, 1.72);
  assert.equal(result.profit, -5.78);
  assertAddsUp(result);
});

test('an all-winners Lucky 15 bonus is a percentage of the settled win returns or winnings, paid to the penny', () => {
  const winners = [pick('1.25'), pick('1.25'), pick('1.25'), pick('1.25')];
  const lucky15 = (allWinnersOn: 'returns' | 'winnings'): Extract<BetResult, { status: 'settled' }> =>
    settled(
      calculateBet(
        bet({
          type: 'lucky-15',
          stake: '0.10',
          bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn },
          selections: winners,
        }),
      ),
    );
  // Singles 4 × 0.13, doubles 6 × 0.16, trebles 4 × 0.20 and the 4-fold 0.24 make 2.52.
  const onReturns = lucky15('returns');
  assert.equal(onReturns.bonus?.amount, 0.25);
  assert.equal(onReturns.bonus?.text, 'All 4 won: 10% of the win-part returns £2.52 adds £0.25');
  assert.equal(onReturns.totalReturn, 2.77);
  assert.equal(onReturns.profit, 1.27);
  assertAddsUp(onReturns);

  const onWinnings = lucky15('winnings');
  assert.equal(onWinnings.bonus?.text, 'All 4 won: 10% of the win-part winnings £1.02 adds £0.10');
  assert.equal(onWinnings.totalReturn, 2.62);
  assertAddsUp(onWinnings);
});
