import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage } from './browser-fakes.ts';
import { guardedStore, type KeyValueStore } from './browser-store.ts';
import { CONSENT_KEY, CONSENT_VERSION, createConsent, type ConsentedStart } from './consent.ts';

const DECIDED_AT = new Date('2026-12-01T01:30:00Z');

function freshStore(): KeyValueStore {
  const storage = memoryStorage();
  return guardedStore(() => storage);
}

/** A start that counts how often it was started and stopped. */
function tracked(): { start: ConsentedStart; starts: number; stops: number } {
  const counts = {
    starts: 0,
    stops: 0,
    start: () => {
      counts.starts += 1;
      return () => {
        counts.stops += 1;
      };
    },
  };
  return counts;
}

test('nothing starts before the reader has chosen', () => {
  const consent = createConsent(freshStore(), () => DECIDED_AT);
  const analytics = tracked();
  consent.onConsent(analytics.start);
  assert.equal(consent.choice(), null);
  assert.equal(analytics.starts, 0);
});

test('an explicit accept starts what waits for consent, once', () => {
  const consent = createConsent(freshStore(), () => DECIDED_AT);
  const analytics = tracked();
  consent.onConsent(analytics.start);
  consent.decide('granted');
  consent.decide('granted');
  assert.equal(analytics.starts, 1);
});

test('an accept is remembered, so the next page starts at once', () => {
  const store = freshStore();
  createConsent(store, () => DECIDED_AT).decide('granted');
  const analytics = tracked();
  const nextPage = createConsent(store, () => DECIDED_AT);
  nextPage.onConsent(analytics.start);
  assert.equal(nextPage.choice(), 'granted');
  assert.equal(analytics.starts, 1);
});

test('a refusal is remembered, so the next page neither asks again nor starts anything', () => {
  const store = freshStore();
  createConsent(store, () => DECIDED_AT).decide('denied');
  const analytics = tracked();
  const nextPage = createConsent(store, () => DECIDED_AT);
  nextPage.onConsent(analytics.start);
  assert.equal(nextPage.choice(), 'denied');
  assert.equal(analytics.starts, 0);
});

test('the choice is stored with its consent version and the time it was made', () => {
  const store = freshStore();
  createConsent(store, () => DECIDED_AT).decide('denied');
  assert.deepEqual(JSON.parse(store.getItem(CONSENT_KEY) ?? ''), {
    v: CONSENT_VERSION,
    analytics: 'denied',
    decidedAt: '2026-12-01T01:30:00.000Z',
  });
});

test('withdrawing consent stops what it started, and accepting again restarts it', () => {
  const consent = createConsent(freshStore(), () => DECIDED_AT);
  const analytics = tracked();
  consent.onConsent(analytics.start);
  consent.decide('granted');
  consent.decide('denied');
  assert.deepEqual([analytics.starts, analytics.stops], [1, 1]);
  consent.decide('granted');
  assert.deepEqual([analytics.starts, analytics.stops], [2, 1]);
});

test('an unreadable stored choice counts as none, so the reader is asked again', () => {
  for (const stored of ['{', '"granted"', '{"analytics":"yes"}', '{}', 'null']) {
    const store = freshStore();
    store.setItem(CONSENT_KEY, stored);
    assert.equal(createConsent(store, () => DECIDED_AT).choice(), null, stored);
  }
});

test('with storage blocked an accept still applies to the page it was made on', () => {
  const blocked = guardedStore(() => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  });
  const consent = createConsent(blocked, () => DECIDED_AT);
  const analytics = tracked();
  consent.onConsent(analytics.start);
  consent.decide('granted');
  assert.equal(analytics.starts, 1);
  assert.equal(createConsent(blocked, () => DECIDED_AT).choice(), null);
});

test('a choice turns analytics on only when it changes from not granted to granted', () => {
  const store = freshStore();
  const consent = createConsent(store, () => DECIDED_AT);
  assert.equal(consent.decide('denied'), false, 'a first refusal');
  assert.equal(consent.decide('granted'), true, 'a refusal changed to an accept');
  assert.equal(consent.decide('granted'), false, 'an accept saved again');
  assert.equal(createConsent(store, () => DECIDED_AT).decide('granted'), false, 'an accept saved again on a later page');
  assert.equal(consent.decide('denied'), false, 'a withdrawal');
  assert.equal(createConsent(freshStore(), () => DECIDED_AT).decide('granted'), true, 'a first accept');
});

test('a choice saved before the current consent version counts as none, so the banner asks again', () => {
  for (const stored of [
    '{"analytics":"granted","decidedAt":"2026-11-01T00:00:00.000Z"}',
    '{"analytics":"denied","decidedAt":"2026-11-01T00:00:00.000Z"}',
    `{"v":${CONSENT_VERSION - 1},"analytics":"granted","decidedAt":"2026-11-01T00:00:00.000Z"}`,
    `{"v":"${CONSENT_VERSION}","analytics":"granted"}`,
  ]) {
    const store = freshStore();
    store.setItem(CONSENT_KEY, stored);
    const consent = createConsent(store, () => DECIDED_AT);
    const analytics = tracked();
    consent.onConsent(analytics.start);
    assert.equal(consent.choice(), null, stored);
    assert.equal(analytics.starts, 0, stored);
  }
});

test('a GPC or Do Not Track signal keeps analytics off over a saved accept and over a new one', () => {
  const store = freshStore();
  createConsent(store, () => DECIDED_AT).decide('granted');

  const signalled = createConsent(store, () => DECIDED_AT, true);
  const analytics = tracked();
  signalled.onConsent(analytics.start);
  assert.equal(signalled.choice(), 'denied', 'the choice in force is off, so the banner stays hidden');
  assert.equal(analytics.starts, 0, 'a saved accept starts nothing');

  assert.equal(signalled.decide('granted'), false, 'an accept under the signal does not turn analytics on');
  assert.equal(analytics.starts, 0, 'an accept under the signal starts nothing');
  assert.equal(signalled.choice(), 'denied');

  const fresh = createConsent(freshStore(), () => DECIDED_AT, true);
  fresh.onConsent(analytics.start);
  assert.equal(fresh.choice(), 'denied', 'with no choice stored the banner does not ask');
  assert.equal(fresh.decide('granted'), false);
  assert.equal(analytics.starts, 0);
});
