// The Advertising settings a PUT may save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './noDatabase.js';
import {
  ADVERTISING_COLUMNS,
  ADVERTISING_HOUSE_NEEDS_EMAIL_ERROR,
  AdvertisingError,
  DEFAULT_ADVERTISING,
  isOpenSpacesMode,
  OPEN_SPACES_MODES,
  parseAdvertisingUpdate,
} from './advertising.js';

function refusal(body: unknown): string {
  try {
    parseAdvertisingUpdate(body);
  } catch (error) {
    assert.ok(error instanceof AdvertisingError && error.status === 400 && error.name === 'AdvertisingError', String(error));
    return error.message;
  }
  assert.fail(`${JSON.stringify(body)} was accepted`);
}

test('the open-space modes, the default settings and the columns match the PunterGang copy', () => {
  // The same literals as apps/peakodds/src/lib/offers.test.ts.
  assert.deepEqual([...OPEN_SPACES_MODES], ['house', 'hide']);
  assert.deepEqual(DEFAULT_ADVERTISING, { contact_email: null, open_spaces: 'hide' });
  assert.deepEqual(ADVERTISING_COLUMNS.split(', '), ['contact_email', 'open_spaces']);
  assert.equal(isOpenSpacesMode('hide'), true);
  assert.equal(isOpenSpacesMode('banner'), false);
});

test('a contact email is trimmed, and open spaces may show the house card or nothing', () => {
  assert.deepEqual(parseAdvertisingUpdate({ contact_email: ' ads@puntergang.example ', open_spaces: 'house' }), {
    contact_email: 'ads@puntergang.example',
    open_spaces: 'house',
  });
  assert.deepEqual(parseAdvertisingUpdate({ contact_email: null, open_spaces: 'hide' }), {
    contact_email: null,
    open_spaces: 'hide',
  });
});

test("showing 'Your brand here' with no contact email is refused", () => {
  assert.equal(refusal({ contact_email: null, open_spaces: 'house' }), `contact_email: ${ADVERTISING_HOUSE_NEEDS_EMAIL_ERROR}`);
});

test('a malformed or overlong address, an unknown mode or an extra field is refused naming it', () => {
  const longAddress = `${'a'.repeat(245)}@example.com`;
  assert.match(refusal({ contact_email: 'not an address', open_spaces: 'hide' }), /^contact_email: /);
  assert.match(refusal({ contact_email: longAddress, open_spaces: 'hide' }), /^contact_email: /);
  assert.match(refusal({ contact_email: null, open_spaces: 'banner' }), /^open_spaces: /);
  assert.equal(refusal({ contact_email: null, open_spaces: 'hide', platform_id: 'sleekdrops' }), 'platform_id not editable');
  assert.equal(refusal(null), 'Expected object, received null');
});
