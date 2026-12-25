import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteUrl } from './site-url.ts';

test('a site path becomes an absolute URL on the site origin', () => {
  assert.equal(siteUrl('/au/afl', new URL('https://puntergang.example')), 'https://puntergang.example/au/afl');
});

test('a build with no site origin fails, naming the setting', () => {
  assert.throws(() => siteUrl('/au', undefined), /^Error: PEAKODDS_SITE_URL is not set/);
});
