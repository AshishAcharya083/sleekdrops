import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeLay, decodeOddsConverter, encodeLay, encodeOddsConverter, type LayState } from './bet-state.ts';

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
