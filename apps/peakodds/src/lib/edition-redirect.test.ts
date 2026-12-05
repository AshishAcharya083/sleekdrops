import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editionRedirect, visitorEdition } from './edition-redirect.ts';

function visit(path: string, cookie?: string): Request {
  return new Request(`https://peakodds.example${path}`, { headers: cookie ? { Cookie: cookie } : {} });
}

test('a visitor in Australia lands on the AU edition, everyone else on Global', () => {
  assert.equal(visitorEdition(null, 'AU'), 'au');
  assert.equal(visitorEdition(null, 'GB'), 'global');
  assert.equal(visitorEdition(null, 'NZ'), 'global');
});

test('a visitor Cloudflare cannot place lands on the Global edition', () => {
  assert.equal(visitorEdition(null, undefined), 'global');
  assert.equal(visitorEdition(null, 'XX'), 'global');
});

test('the edition a reader picked wins over their country', () => {
  assert.equal(visitorEdition('peakodds_edition=global', 'AU'), 'global');
  assert.equal(visitorEdition('peakodds_edition=au', 'US'), 'au');
});

test('an unknown edition in the cookie falls back to the country', () => {
  assert.equal(visitorEdition('peakodds_edition=uk', 'AU'), 'au');
});

test('/ redirects temporarily to the edition home, varying on the cookie and cached nowhere', () => {
  const response = editionRedirect(visit('/'), 'AU');
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), '/au');
  assert.equal(response.headers.get('Vary'), 'Cookie');
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
});

test('the redirect keeps the query string', () => {
  const response = editionRedirect(visit('/?utm_source=newsletter', 'peakodds_edition=global'), 'AU');
  assert.equal(response.headers.get('Location'), '/global?utm_source=newsletter');
});
