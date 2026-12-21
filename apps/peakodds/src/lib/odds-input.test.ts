import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oddsInAllFormats, parseDividend, parseOdds, type ParsedOdds } from './odds-input.ts';

function decimalOf(parsed: ParsedOdds): number {
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed.ok ? parsed.decimal : Number.NaN;
}

test('decimal, fractional, American and evens prices are all read as a decimal price', () => {
  assert.deepEqual(parseOdds('3.50'), { ok: true, decimal: 3.5, format: 'decimal' });
  assert.deepEqual(parseOdds('5/2'), { ok: true, decimal: 3.5, format: 'fractional' });
  assert.deepEqual(parseOdds('+250'), { ok: true, decimal: 3.5, format: 'american' });
  assert.deepEqual(parseOdds('-200'), { ok: true, decimal: 1.5, format: 'american' });
  assert.deepEqual(parseOdds('evens'), { ok: true, decimal: 2, format: 'fractional' });
});

test('common ways of typing a price are accepted', () => {
  assert.equal(decimalOf(parseOdds('  6-4 ')), 2.5);
  assert.equal(decimalOf(parseOdds('6 / 4')), 2.5);
  assert.equal(decimalOf(parseOdds('6 to 4')), 2.5);
  assert.equal(decimalOf(parseOdds('EVS')), 2);
  assert.equal(decimalOf(parseOdds('Evens')), 2);
  assert.equal(decimalOf(parseOdds('2,50')), 2.5);
  assert.equal(decimalOf(parseOdds('4')), 4);
  assert.equal(decimalOf(parseOdds('+100')), 2);
  assert.equal(decimalOf(parseOdds('-100')), 2);
});

test('nothing typed is an empty refusal, so a field shows no error', () => {
  for (const text of ['', '   ']) {
    assert.deepEqual(parseOdds(text), { ok: false, refusal: { code: 'empty', reason: 'Enter odds' } });
  }
});

test('unreadable input is refused with a reason the field can show', () => {
  assert.deepEqual(parseOdds('2/'), {
    ok: false,
    refusal: { code: 'invalid', reason: 'Can\'t read "2/". Try 3.00, 2/1, +200 or evens.' },
  });
  for (const text of ['abc', '5/0', '+50', '-99', '1..2', '3/2/1', '£3']) {
    const parsed = parseOdds(text);
    assert.equal(parsed.ok, false, text);
    assert.equal(!parsed.ok && parsed.refusal.code, 'invalid', text);
  }
});

test('a price at or below 1.00 or beyond 1000/1 is refused', () => {
  assert.deepEqual(parseOdds('1.00'), { ok: false, refusal: { code: 'invalid', reason: 'Odds must be above 1.00' } });
  assert.deepEqual(parseOdds('0/1'), { ok: false, refusal: { code: 'invalid', reason: 'Odds must be above 1.00' } });
  assert.equal(parseOdds('1001/1').ok, false);
  assert.equal(decimalOf(parseOdds('1000/1')), 1001);
});

test('a long unreadable entry is cut short in the reason', () => {
  const parsed = parseOdds('this is not a price at all');
  assert.equal(!parsed.ok && parsed.refusal.reason, 'Can\'t read "this is not …". Try 3.00, 2/1, +200 or evens.');
});

test('a price is written in every format with its implied chance', () => {
  assert.deepEqual(oddsInAllFormats(3.5), { decimal: '3.50', fractional: '5/2', american: '+250', impliedChance: 29 });
  assert.deepEqual(oddsInAllFormats(1.5), { decimal: '1.50', fractional: '1/2', american: '-200', impliedChance: 67 });
  assert.deepEqual(oddsInAllFormats(2), { decimal: '2.00', fractional: 'Evens', american: '+100', impliedChance: 50 });
});

test('fractional prices use the fractions bookmakers write', () => {
  const cases: [number, string][] = [
    [2.1, '11/10'],
    [2.5, '6/4'],
    [1.67, '4/6'],
    [1.91, '10/11'],
    [1.36, '4/11'],
    [4.33, '10/3'],
    [2.625, '13/8'],
    [2.62, '13/8'],
    [1.08, '1/12'],
    [1.01, '1/100'],
    [1.05, '1/20'],
    [34, '33/1'],
    [1001, '1000/1'],
  ];
  for (const [decimal, fractional] of cases) assert.equal(oddsInAllFormats(decimal).fractional, fractional, String(decimal));
});

test('every typed format converts back to the same price', () => {
  for (const text of ['11/10', '10/11', '13/8', '33/1', '+333', '-125']) {
    const decimal = decimalOf(parseOdds(text));
    const formats = oddsInAllFormats(decimal);
    assert.equal(decimalOf(parseOdds(formats.decimal)).toFixed(2), decimal.toFixed(2), text);
    assert.equal(decimalOf(parseOdds(formats.fractional)).toFixed(2), decimal.toFixed(2), text);
  }
});

test('a tote dividend is read with or without a dollar sign', () => {
  assert.deepEqual(parseDividend('$4.60'), { ok: true, decimal: 4.6, format: 'decimal' });
  assert.equal(decimalOf(parseDividend(' 12 ')), 12);
  assert.deepEqual(parseDividend(''), { ok: false, refusal: { code: 'empty', reason: 'Enter the dividend' } });
  for (const text of ['5/2', '1.00', 'abc']) {
    const parsed = parseDividend(text);
    assert.deepEqual(parsed, {
      ok: false,
      refusal: { code: 'invalid', reason: 'Enter the dividend for a $1 unit, like 4.60' },
    }, text);
  }
});
