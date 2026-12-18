import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEdition } from '../data/editions.ts';
import { fineprint, fineprintParts, offerAgeNotice, partnerLinkLabel, promoCopyLabel, spanFor } from './offer-card.ts';

const AU = getEdition('au');
const GLOBAL = getEdition('global');

test('the fine print reads 18+, the T&Cs as stored and the last day in the edition\'s own words', () => {
  assert.equal(fineprint({ terms: 'T&Cs apply', endsOn: '2027-01-31' }, AU), '18+ · T&Cs apply · Ends 31 Jan 2027');
  assert.equal(fineprint({ terms: 'T&Cs apply', endsOn: '2027-01-31' }, GLOBAL), '18+ · T&Cs apply · Ends 31 Jan 2027');
});

test('the fine print splits off the last day so the card can keep it on one line', () => {
  assert.deepEqual(fineprintParts({ terms: 'T&Cs apply', endsOn: '2027-01-31' }, AU), {
    lead: '18+ · T&Cs apply',
    ends: 'Ends 31 Jan 2027',
  });
});

test('an offer with no last day leaves the end out of its fine print', () => {
  assert.equal(fineprint({ terms: 'T&Cs apply', endsOn: null }, GLOBAL), '18+ · T&Cs apply');
  assert.equal(fineprintParts({ terms: 'T&Cs apply', endsOn: null }, GLOBAL).ends, null);
});

test('the T&Cs line keeps its own case and wording', () => {
  const terms = 'New customers only. Full T&Cs at betfair.com.au';
  assert.equal(fineprint({ terms, endsOn: null }, AU), `18+ · ${terms}`);
});

test('an end date that is not a calendar day is refused, not shown as a wrong day', () => {
  assert.throws(() => fineprint({ terms: 'T&Cs apply', endsOn: '2027-02-30' }, AU), RangeError);
});

test('the age limit beside an Offers heading is the edition\'s offer notice', () => {
  assert.equal(offerAgeNotice(AU), '18+');
  assert.equal(offerAgeNotice(GLOBAL), '18+');
});

test('the partner link says where it goes, that it is paid and that it opens a new tab', () => {
  assert.equal(partnerLinkLabel('Sportsbet'), 'Go to Sportsbet, paid link, opens in a new tab');
});

test('the Copy control is named after the code it copies', () => {
  assert.equal(promoCopyLabel('PGANG26'), 'Copy promo code PGANG26');
});

test('the last of an odd number of slots spans the two-column row on the home board and at the end of a guide', () => {
  assert.deepEqual([0, 1, 2].map((index) => spanFor('home', 3, index)), [undefined, undefined, 'full']);
  assert.equal(spanFor('home', 1, 0), 'full');
  assert.equal(spanFor('guide_end', 1, 0), 'full');
});

test('no slot spans when the row is full or the layout is the one-card rail', () => {
  assert.deepEqual([0, 1].map((index) => spanFor('guide_end', 2, index)), [undefined, undefined]);
  assert.deepEqual([0, 1, 2, 3].map((index) => spanFor('home', 4, index)), [undefined, undefined, undefined, undefined]);
  assert.equal(spanFor('rail', 1, 0), undefined);
  assert.equal(spanFor('home', 0, 0), undefined);
});
