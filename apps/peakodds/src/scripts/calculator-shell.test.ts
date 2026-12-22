import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, FakeElement, asParentNode } from '../lib/browser-fakes.ts';
import {
  defaultOddsFormat,
  oddsInFormat,
  oddsReadout,
  showResults,
  syncUrl,
  wireOddsFields,
  type UrlDeps,
} from './calculator-shell.ts';

/** An OddsField as the component renders it: the input, the readout and the refusal note. */
function oddsField(typed: string) {
  const document = new FakeDocument();
  const input = Object.assign(new FakeElement(document, { 'data-odds-input': '' }), { value: typed });
  const others = [0, 1].map(
    (index) =>
      new FakeElement(document, { 'data-odds-other': String(index) }, [
        new FakeElement(document, { 'data-odds-other-label': '' }),
        new FakeElement(document, { 'data-odds-other-value': '' }),
      ]),
  );
  const chance = new FakeElement(document, { 'data-odds-chance': '' });
  const readout = Object.assign(new FakeElement(document, { 'data-odds-readout': '', hidden: '' }, [...others, chance]), {
    id: 'odds-o1-readout',
  });
  const reason = new FakeElement(document, { 'data-field-error-text': '' });
  const refusal = Object.assign(new FakeElement(document, { 'data-odds-refusal': '', hidden: '' }, [reason]), {
    id: 'odds-o1-refusal',
  });
  const field = new FakeElement(document, { 'data-odds-field': '' }, [input, readout, refusal]);
  const page = new FakeElement(document, {}, [field]);
  return { page, field, input, readout, refusal, reason, others, chance };
}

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

test('a wired odds field shows its readout as the punter types', () => {
  const { page, field, input, readout, refusal, others, chance } = oddsField('');
  wireOddsFields(asParentNode(page));
  assert.equal(readout.hidden, true, 'nothing typed, nothing to show');

  input.value = '2.50';
  input.dispatch('input');
  assert.equal(readout.hidden, false);
  assert.equal(refusal.hidden, true);
  assert.deepEqual(
    others.map((other) => other.children.map((part) => part.textContent)),
    [
      ['Fractional', '6/4'],
      ['American', '+150'],
    ],
  );
  assert.equal(chance.textContent, '40%');
  assert.equal(field.hasAttribute('data-invalid'), false);
  assert.equal(input.attributes.get('aria-describedby'), 'odds-o1-readout');
});

test('invalid odds are explained beside the field and mark the input invalid', () => {
  const { page, field, input, readout, refusal, reason } = oddsField('5/0');
  wireOddsFields(asParentNode(page));
  assert.equal(readout.hidden, true);
  assert.equal(refusal.hidden, false);
  assert.match(reason.textContent, /Can't read "5\/0"\. Try/);
  assert.equal(field.hasAttribute('data-invalid'), true);
  assert.equal(input.attributes.get('aria-invalid'), 'true');
  assert.equal(input.attributes.get('aria-describedby'), 'odds-o1-refusal');

  input.value = '5/1';
  input.dispatch('input');
  assert.equal(refusal.hidden, true);
  assert.equal(input.attributes.get('aria-invalid'), 'false');
});

test('showResults writes each named figure and hides one with no value', () => {
  const document = new FakeDocument();
  const figure = (key: string) =>
    new FakeElement(document, { 'data-result': key, hidden: '' }, [new FakeElement(document, { 'data-result-value': '' })]);
  const stake = figure('stake');
  const back = figure('return');
  const profit = figure('profit');
  const bar = new FakeElement(document, {}, [stake, back, profit]);

  showResults(asParentNode(bar), { stake: '$10.00', return: { text: 'Choose place terms', tone: 'ask' }, profit: null });
  assert.equal(stake.hidden, false);
  assert.equal(stake.children[0].textContent, '$10.00');
  assert.equal(stake.hasAttribute('data-tone'), false);
  assert.equal(back.children[0].textContent, 'Choose place terms');
  assert.equal(back.dataset.tone, 'ask');
  assert.equal(profit.hidden, true, 'a figure that was not worked out is never shown');
});

test('syncUrl keeps the calculation in the address and points copy-link at it, without a history entry', () => {
  const document = new FakeDocument();
  const button = new FakeElement(document, { 'data-copy-link': '', 'data-copy-text': 'https://puntergang.test/au/bet-calculator' });
  const source = new FakeElement(document, { 'data-copy-link-source': '' });
  const page = new FakeElement(document, {}, [button, source]);
  const replaced: string[] = [];
  const deps: UrlDeps = {
    history: { state: null, replaceState: (_state, _unused, url) => void replaced.push(String(url)) },
    location: { origin: 'https://puntergang.test', pathname: '/au/bet-calculator', hash: '' },
    document: asParentNode(page),
  };

  syncUrl(new URLSearchParams({ t: 'multi', s: '10' }), deps);
  assert.deepEqual(replaced, ['/au/bet-calculator?t=multi&s=10']);
  assert.equal(button.dataset.copyText, 'https://puntergang.test/au/bet-calculator?t=multi&s=10');
  assert.equal(source.textContent, 'https://puntergang.test/au/bet-calculator?t=multi&s=10');

  syncUrl(new URLSearchParams(), deps);
  assert.equal(replaced.at(-1), '/au/bet-calculator', 'an empty calculation is the bare page address');
});
