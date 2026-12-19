import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  advertisingProblem,
  advertisingReportLine,
  advertisingSaveBody,
  blockedSaveHint,
  exampleContactEmail,
  fromAdvertising,
  isAdvertisingDirty,
  isOpenSpaces,
  MAX_CONTACT_EMAIL_LENGTH,
  NEEDS_CONTACT_EMAIL,
  OPEN_SPACES,
  OPEN_SPACES_LABELS,
  type AdvertisingDraft,
} from './advertising.ts';

const EXAMPLE = 'ads@puntergang.com';
const draft = (contact_email: string, open_spaces: AdvertisingDraft['open_spaces']): AdvertisingDraft => ({
  contact_email,
  open_spaces,
});

test("open offer spaces show 'Your brand here' or nothing, the same two modes the agent stores", () => {
  assert.deepEqual([...OPEN_SPACES], ['house', 'hide']);
  assert.equal(OPEN_SPACES_LABELS.house, "show 'Your brand here' with the contact email");
  assert.equal(OPEN_SPACES_LABELS.hide, 'hide the space');
  assert.equal(isOpenSpaces('house'), true);
  assert.equal(isOpenSpaces('show'), false);
});

test('a site that never saved its Advertising reads as no email and hidden spaces', () => {
  assert.deepEqual(fromAdvertising({ contact_email: null, open_spaces: 'hide' }), draft('', 'hide'));
  assert.deepEqual(
    fromAdvertising({ contact_email: 'partners@puntergang.com', open_spaces: 'house' }),
    draft('partners@puntergang.com', 'house'),
  );
});

test("showing 'Your brand here' with no contact email is refused before anything is sent", () => {
  assert.equal(advertisingProblem(draft('', 'house'), EXAMPLE), NEEDS_CONTACT_EMAIL);
  assert.equal(advertisingProblem(draft('   ', 'house'), EXAMPLE), "Showing 'Your brand here' needs a contact email.");
  assert.equal(advertisingProblem(draft('', 'hide'), EXAMPLE), null, 'hidden spaces need no address');
  assert.equal(blockedSaveHint(draft('', 'house')), 'Add a contact email in Advertising, or hide open offer spaces.');
});

test('a malformed or over-long address is refused the way the agent refuses it', () => {
  const malformed = 'Enter a full email address, like ads@puntergang.com.';
  for (const email of ['partners@puntergang', 'partners', '@puntergang.com', 'a..b@puntergang.com', '.a@puntergang.com', 'a b@puntergang.com']) {
    assert.equal(advertisingProblem(draft(email, 'hide'), EXAMPLE), malformed, email);
  }
  const local = 'a'.repeat(MAX_CONTACT_EMAIL_LENGTH - '@puntergang.com'.length);
  assert.equal(advertisingProblem(draft(`${local}@puntergang.com`, 'house'), EXAMPLE), null, 'exactly 254 characters');
  assert.equal(advertisingProblem(draft(`${local}a@puntergang.com`, 'house'), EXAMPLE), malformed, '255 characters');
  assert.equal(advertisingProblem(draft(' partners@puntergang.com ', 'house'), EXAMPLE), null, 'checked once trimmed');
  assert.equal(advertisingProblem(draft("o'brien+ads@mail.puntergang.com.au", 'house'), EXAMPLE), null);
  assert.equal(blockedSaveHint(draft('partners@puntergang', 'hide')), 'Fix the contact email in Advertising.');
});

test("the example address is ads@ the site's own domain", () => {
  assert.equal(exampleContactEmail('https://puntergang.com'), 'ads@puntergang.com');
  assert.equal(exampleContactEmail('https://www.sleekdrops.com'), 'ads@sleekdrops.com');
  assert.equal(exampleContactEmail(null), 'ads@example.com');
  assert.equal(exampleContactEmail('not a url'), 'ads@example.com');
});

test('a save sends the trimmed address, and no address as null', () => {
  assert.deepEqual(advertisingSaveBody(draft('  ads@puntergang.com ', 'house')), {
    contact_email: 'ads@puntergang.com',
    open_spaces: 'house',
  });
  assert.deepEqual(advertisingSaveBody(draft('  ', 'hide')), { contact_email: null, open_spaces: 'hide' });
});

test('only a changed address or open-space choice counts as an unsaved edit', () => {
  const saved = draft('ads@puntergang.com', 'house');
  assert.equal(isAdvertisingDirty(draft('ads@puntergang.com', 'house'), saved), false);
  assert.equal(isAdvertisingDirty(draft(' ads@puntergang.com ', 'house'), saved), false, 'surrounding spaces are not an edit');
  assert.equal(isAdvertisingDirty(draft('partners@puntergang.com', 'house'), saved), true);
  assert.equal(isAdvertisingDirty(draft('ads@puntergang.com', 'hide'), saved), true);
});

test('a saved write reports the rebuild it asked for, and a failed rebuild request as saved but not live', () => {
  assert.deepEqual(advertisingReportLine({ rebuild: { dispatched: true, dispatch_error: null } }), {
    tone: 'ok',
    text: 'saved - site rebuild requested.',
  });
  assert.deepEqual(advertisingReportLine({ rebuild: { dispatched: false, dispatch_error: 'rebuild hook answered 502' } }), {
    tone: 'warn',
    text: 'saved, but not live yet - the site rebuild request failed: rebuild hook answered 502.',
  });
  assert.equal(
    advertisingReportLine({ rebuild: { dispatched: false, dispatch_error: null } }).text,
    'saved, but not live yet - the site rebuild request failed: unknown.',
  );
});
