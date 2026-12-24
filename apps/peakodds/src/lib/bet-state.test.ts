import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_SELECTION, type Bet } from './bet-calc.ts';
import {
  EMPTY_EXOTICS,
  decodeBet,
  decodeDutching,
  decodeExotics,
  decodeLay,
  decodeOddsConverter,
  encodeBet,
  encodeDutching,
  encodeExotics,
  encodeLay,
  encodeOddsConverter,
  readNumberParam,
  readTextParam,
  type ExoticsState,
  type LayState,
} from './bet-state.ts';

const GLOBAL_MULTI = { edition: 'global', type: 'multi', eachWay: false } as const;

function roundTrip(bet: Bet): Bet {
  const link = `?${encodeBet(bet).toString()}`;
  return decodeBet(new URLSearchParams(link), { edition: bet.edition, type: 'single', eachWay: false });
}

test('a bet with every field set comes back from its link unchanged', () => {
  const bet: Bet = {
    edition: 'global',
    type: 'lucky-15',
    stake: '2.50',
    stakeIs: 'total',
    eachWay: true,
    placeTerms: { kind: 'fraction', fraction: '1/5' },
    selections: [
      { ...EMPTY_SELECTION, odds: '6-4', winDeduction: 20, placeDeduction: 20 },
      { ...EMPTY_SELECTION, odds: 'evs', outcome: 'dead-heat', deadHeatRunners: 3, deadHeatFor: 'place' },
      { ...EMPTY_SELECTION, odds: '+250', outcome: 'placed', placeTerms: { kind: 'price' }, placeOdds: '1.80' },
      { ...EMPTY_SELECTION, odds: '4.60', tote: true, placeOdds: '$1.90', outcome: 'void' },
    ],
    bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 12.5, allWinnersOn: 'winnings' },
  };
  assert.deepEqual(roundTrip(bet), bet);
});

test('an empty bet comes back empty, with its selection count kept', () => {
  const bet: Bet = {
    edition: 'au',
    type: 'multi',
    stake: '',
    stakeIs: 'per-line',
    eachWay: false,
    placeTerms: null,
    selections: [EMPTY_SELECTION, EMPTY_SELECTION, EMPTY_SELECTION],
    bonus: null,
  };
  assert.deepEqual(roundTrip(bet), bet);
  assert.equal(encodeBet(bet).toString(), 't=multi&n=3');
});

test('odds with spaces and symbols survive the link as typed', () => {
  const bet: Bet = {
    edition: 'au',
    type: 'single',
    stake: '$10',
    stakeIs: 'per-line',
    eachWay: false,
    placeTerms: null,
    selections: [{ ...EMPTY_SELECTION, odds: '6 / 4' }],
    bonus: null,
  };
  assert.deepEqual(roundTrip(bet), bet);
});

test('a link with no params opens the page\'s preset bet type, empty', () => {
  const bet = decodeBet(new URLSearchParams(), { edition: 'au', type: 'lucky-15', eachWay: false });
  assert.equal(bet.edition, 'au');
  assert.equal(bet.type, 'lucky-15');
  assert.equal(bet.stake, '');
  assert.deepEqual(bet.selections, [EMPTY_SELECTION, EMPTY_SELECTION, EMPTY_SELECTION, EMPTY_SELECTION]);
  assert.equal(bet.bonus, null);
});

test('a link with no bet type starts on the preset each way, and a written link keeps its own', () => {
  const eachWayPreset = { edition: 'global', type: 'single', eachWay: true } as const;
  assert.equal(decodeBet(new URLSearchParams(), eachWayPreset).eachWay, true);
  const turnedOff = encodeBet({ ...decodeBet(new URLSearchParams(), eachWayPreset), eachWay: false });
  assert.equal(decodeBet(turnedOff, eachWayPreset).eachWay, false, 'a punter who turns each way off keeps it off on reload');
});

test('unknown or invalid values are ignored and fall back to an empty field', () => {
  const params = new URLSearchParams({
    t: 'lucky-99',
    st: 'sometimes',
    ew: 'yes',
    pt: '2/7',
    n: '2.5',
    o1: 'x'.repeat(65),
    r1: 'won-big',
    dh1: '1',
    wd1: '-5',
    pd1: 'lots',
    tt1: 'true',
    pt1: 'price ',
    b1: '50',
    utm_source: 'mail',
  });
  const bet = decodeBet(params, GLOBAL_MULTI);
  assert.deepEqual(bet, {
    edition: 'global',
    type: 'multi',
    stake: '',
    stakeIs: 'per-line',
    eachWay: false,
    placeTerms: null,
    selections: [{ ...EMPTY_SELECTION, placeTerms: { kind: 'price' } }, EMPTY_SELECTION],
    bonus: null,
  });
});

test('a selection count outside the bet type\'s range falls back to its smallest', () => {
  assert.equal(decodeBet(new URLSearchParams('t=multi&n=21'), GLOBAL_MULTI).selections.length, 2);
  assert.equal(decodeBet(new URLSearchParams('t=multi&n=20'), GLOBAL_MULTI).selections.length, 20);
  assert.equal(decodeBet(new URLSearchParams('t=trixie&n=5'), GLOBAL_MULTI).selections.length, 3);
});

test('a text param is trimmed, and missing, blank or overlong text reads as null', () => {
  const params = new URLSearchParams({ a: ' 5/2 ', b: '   ', c: 'x'.repeat(65), d: 'x'.repeat(64) });
  assert.equal(readTextParam(params, 'a'), '5/2');
  assert.equal(readTextParam(params, 'b'), null);
  assert.equal(readTextParam(params, 'c'), null);
  assert.equal(readTextParam(params, 'd'), 'x'.repeat(64));
  assert.equal(readTextParam(params, 'missing'), null);
});

test('a number param reads as null when missing, not a number or out of range', () => {
  const params = new URLSearchParams({ a: '2.5', b: 'abc', c: 'Infinity', d: '101', e: '0' });
  const range = { min: 0, max: 100 };
  assert.equal(readNumberParam(params, 'a', range), 2.5);
  assert.equal(readNumberParam(params, 'b', range), null);
  assert.equal(readNumberParam(params, 'c', range), null);
  assert.equal(readNumberParam(params, 'd', range), null);
  assert.equal(readNumberParam(params, 'e', range), 0);
  assert.equal(readNumberParam(params, 'missing', range), null);
});

test('a standout trifecta round-trips through the link, holding only its three positions', () => {
  const state: ExoticsState = {
    ...EMPTY_EXOTICS,
    positions: [[3, 5], [3, 5, 7, 8], [3, 5, 7, 8, 11], []],
    outlay: '9.00',
    dividend: '245.60',
  };
  const params = encodeExotics(state);
  assert.equal(params.toString(), 't=trifecta&r=12&p1=3-5&p2=3-5-7-8&p3=3-5-7-8-11&o=9.00&d=245.60');
  assert.deepEqual(decodeExotics(params), state);
});

test('a boxed first four and a quaddie round-trip through the link', () => {
  const boxed: ExoticsState = { ...EMPTY_EXOTICS, type: 'first-four', entry: 'boxed', runners: 14, box: [2, 4, 6, 9, 10], outlay: '30' };
  assert.equal(encodeExotics(boxed).toString(), 't=first-four&r=14&box=1&b=2-4-6-9-10&o=30');
  assert.deepEqual(decodeExotics(encodeExotics(boxed)), boxed);

  const quaddie: ExoticsState = {
    ...EMPTY_EXOTICS,
    type: 'quaddie',
    legs: [
      { runners: 10, picks: [1, 4] },
      { runners: 12, picks: [3, 6, 9] },
      { runners: 8, picks: [2] },
      { runners: 14, picks: [1, 5, 7, 11] },
    ],
  };
  assert.deepEqual(decodeExotics(encodeExotics(quaddie)), quaddie);
});

test('a flexi link drops runners the race does not have, repeats and anything unreadable', () => {
  const state = decodeExotics(new URLSearchParams('t=exacta&r=8&p1=9-2-2-x-0&p2=1.5-3&lr1=99&l1=30-1&o=%20&d=' + 'x'.repeat(80)));
  assert.equal(state.type, 'trifecta');
  assert.equal(state.runners, 8);
  assert.deepEqual(state.positions[0], [2]);
  assert.deepEqual(state.positions[1], [3]);
  assert.deepEqual(state.legs[0], { runners: 12, picks: [1] });
  assert.equal(state.outlay, '');
  assert.equal(state.dividend, '');
  assert.deepEqual(decodeExotics(new URLSearchParams('')), EMPTY_EXOTICS);
});

test('a typed price survives the odds converter address as the punter typed it', () => {
  const params = encodeOddsConverter({ odds: ' 6/4 ' });
  assert.equal(params.toString(), 'odds=6%2F4');
  assert.deepEqual(decodeOddsConverter(new URLSearchParams(params.toString())), { odds: '6/4' });
});

test('an odds converter address with no price opens an empty field', () => {
  assert.equal(encodeOddsConverter({ odds: '' }).toString(), '');
  assert.deepEqual(decodeOddsConverter(new URLSearchParams('odds=%20%20&other=1')), { odds: '' });
});

test('a whole lay bet survives the page address', () => {
  const state: LayState = { backStake: 12.5, backOdds: '3/1', layOdds: '3.60', commissionPercent: 2 };
  const params = encodeLay(state);
  assert.equal(params.toString(), 'stake=12.5&back=3%2F1&lay=3.60&commission=2');
  assert.deepEqual(decodeLay(new URLSearchParams(params.toString())), state);
});

test('a lay address keeps 0% commission and leaves out empty fields', () => {
  const state: LayState = { backStake: null, backOdds: '', layOdds: '+150', commissionPercent: 0 };
  assert.equal(encodeLay(state).toString(), 'lay=%2B150&commission=0');
  assert.deepEqual(decodeLay(encodeLay(state)), state);
});

test('a lay address with a broken or out-of-range stake or commission opens those fields empty', () => {
  assert.deepEqual(decodeLay(new URLSearchParams('stake=abc&back=4.00&lay=3.6&commission=150&extra=1')), {
    backStake: null,
    backOdds: '4.00',
    layOdds: '3.6',
    commissionPercent: null,
  });
  assert.deepEqual(decodeLay(new URLSearchParams('stake=0&commission=-1')), {
    backStake: null,
    backOdds: '',
    layOdds: '',
    commissionPercent: null,
  });
});

test('a dutching bet comes back from its link with its stake and every row, empty rows kept in place', () => {
  const state = { stake: '85', odds: ['6/4', '', '4.00'] };
  const link = encodeDutching(state);
  assert.equal(link.toString(), 's=85&n=3&o1=6%2F4&o3=4.00');
  assert.deepEqual(decodeDutching(new URLSearchParams(link.toString())), state);
});

test('a dutching link with no rows, or a row count outside 2 to 20, opens two empty rows', () => {
  assert.deepEqual(decodeDutching(new URLSearchParams('')), { stake: '', odds: ['', ''] });
  for (const count of ['1', '21', '2.5', 'many']) {
    assert.deepEqual(decodeDutching(new URLSearchParams(`n=${count}&o1=3.00`)).odds, ['3.00', ''], count);
  }
});
