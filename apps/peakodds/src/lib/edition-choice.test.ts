import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EDITION_COOKIE, editionChoiceCookie } from './edition-choice.ts';

test('the edition choice is one site-wide first-party cookie kept for a year', () => {
  assert.equal(EDITION_COOKIE, 'peakodds_edition');
  assert.equal(
    editionChoiceCookie('global'),
    'peakodds_edition=global; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
  );
});
