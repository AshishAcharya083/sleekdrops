import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EDITION_COOKIE, editionChoiceCookie, editionFromCookieHeader } from './edition-choice.ts';

test('the edition choice is one site-wide first-party cookie kept for a year', () => {
  assert.equal(EDITION_COOKIE, 'peakodds_edition');
  assert.equal(
    editionChoiceCookie('global'),
    'peakodds_edition=global; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
  );
});

test('the edition a Cookie header remembers is read among other cookies', () => {
  assert.equal(editionFromCookieHeader('theme=dark; peakodds_edition=global; other=1'), 'global');
  assert.equal(editionFromCookieHeader('peakodds_edition=au'), 'au');
});

test('a Cookie header with no edition, or an unknown one, remembers none', () => {
  assert.equal(editionFromCookieHeader(null), null);
  assert.equal(editionFromCookieHeader(''), null);
  assert.equal(editionFromCookieHeader('peakodds_edition=uk'), null);
  assert.equal(editionFromCookieHeader('peakodds_edition='), null);
  assert.equal(editionFromCookieHeader('not_peakodds_edition=au'), null);
});
