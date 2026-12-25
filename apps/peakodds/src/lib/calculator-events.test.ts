import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEventQueue, type EventClient } from './analytics-events.ts';
import { EMPTY_SELECTION, type Bet } from './bet-calc.ts';
import { betCalculatorUse, calculatorUseReporter, dutchingUseReporter, flexiCalculatorUse, type CalculatorUse } from './calculator-events.ts';

const ODDS = ['5/2', '3.40', '+150', 'evens'];

function luckyFifteen(fields: Partial<Bet> = {}): Bet {
  return {
    edition: 'global',
    type: 'lucky-15',
    stake: '7.25',
    stakeIs: 'per-line',
    eachWay: true,
    placeTerms: { kind: 'fraction', fraction: '1/4' },
    selections: ODDS.map((odds) => ({ ...EMPTY_SELECTION, odds, winDeduction: 35, placeOdds: '1.90' })),
    bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn: 'returns' },
    ...fields,
  };
}

function recorder(): EventClient & { sent: [string, Record<string, unknown>][] } {
  const client = {
    sent: [] as [string, Record<string, unknown>][],
    track: (name: string, properties: Record<string, unknown>) => void client.sent.push([name, properties]),
  };
  return client;
}

test('a worked-out bet is reported by its shape alone, with no stake, odds, deduction or bonus', () => {
  const use = betCalculatorUse('lucky-15-calculator', luckyFifteen());
  assert.deepEqual(use, { calculator: 'lucky-15-calculator', bet_type: 'lucky-15', selections: 4, each_way: true });
  const sent = JSON.stringify(use);
  for (const typed of [...ODDS, '7.25', '1.90', '35']) assert.ok(!sent.includes(typed), typed);
});

test('a same game multi is one selection and never each way', () => {
  const bet = luckyFifteen({ type: 'same-game-multi', eachWay: true, selections: [{ ...EMPTY_SELECTION, odds: '6.00' }] });
  assert.deepEqual(betCalculatorUse('same-game-multi-calculator', bet), {
    calculator: 'same-game-multi-calculator',
    bet_type: 'same-game-multi',
    selections: 1,
    each_way: false,
  });
});

test('a flexi bet counts the runners picked: once each in one race, every leg in a quaddie', () => {
  assert.deepEqual(flexiCalculatorUse('flexi-calculator', 'trifecta', { kind: 'standout', positions: [[1], [1, 2, 5], [2, 5, 7]] }), {
    calculator: 'flexi-calculator',
    bet_type: 'trifecta',
    selections: 4,
    each_way: false,
  });
  assert.equal(flexiCalculatorUse('flexi-calculator', 'first-four', { kind: 'boxed', places: 4, box: [1, 3, 4, 8, 9] }).selections, 5);
  assert.equal(flexiCalculatorUse('flexi-calculator', 'quaddie', { kind: 'legs', legs: [[1, 2], [3], [1, 4, 6], [2]] }).selections, 7);
});

test('the reporter sends each new shape once, and nothing while there is no result or only the stake or odds change', () => {
  const sent: CalculatorUse[] = [];
  const report = calculatorUseReporter({ trackEvent: (_name, properties) => void sent.push(properties as CalculatorUse) });
  const use = (fields: Partial<Bet>) => betCalculatorUse('bet-calculator', luckyFifteen(fields));

  report(null);
  report(use({}));
  report(use({ stake: '20' }));
  report(use({ selections: luckyFifteen().selections.map((selection) => ({ ...selection, odds: '9/1' })) }));
  report(null);
  report(use({ eachWay: false }));
  report(use({ type: 'yankee' }));

  assert.deepEqual(
    sent.map(({ bet_type, each_way }) => `${bet_type} ${each_way}`),
    ['lucky-15 true', 'lucky-15 false', 'yankee true'],
  );
});

test('the event goes through the consent queue: dropped before an accept, sent with its four fields after', () => {
  const queue = createEventQueue();
  const client = recorder();
  const report = calculatorUseReporter({ trackEvent: queue.track });
  report(betCalculatorUse('bet-calculator', luckyFifteen()));
  queue.hold();
  queue.deliverTo(client);
  assert.deepEqual(client.sent, []);

  report(betCalculatorUse('bet-calculator', luckyFifteen({ type: 'yankee' })));
  assert.deepEqual(client.sent, [['calculator_used', { calculator: 'bet-calculator', bet_type: 'yankee', selections: 4, each_way: true }]]);
  assert.deepEqual(Object.keys(client.sent[0][1]).sort(), ['bet_type', 'calculator', 'each_way', 'selections']);
});

test('dutching is reported once per selection count, only after an accept, with the calculator and selections alone', () => {
  const queue = createEventQueue();
  const client = recorder();
  const report = dutchingUseReporter({ trackEvent: queue.track });
  report({ calculator: 'dutching-calculator', selections: 2 });
  queue.hold();
  queue.deliverTo(client);
  report({ calculator: 'dutching-calculator', selections: 3 });
  report({ calculator: 'dutching-calculator', selections: 3 });
  report(null);
  report({ calculator: 'dutching-calculator', selections: 4 });
  assert.deepEqual(client.sent, [
    ['dutching_used', { calculator: 'dutching-calculator', selections: 3 }],
    ['dutching_used', { calculator: 'dutching-calculator', selections: 4 }],
  ]);
});
