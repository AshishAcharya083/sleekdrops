import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advertiseLink } from './advertise-link.ts';
import { scrubProps } from './scrub.ts';

const REPORT = { target: 'site_advertise', surface: 'betting-links' } as const;
const AU = { id: 'au', name: 'Australia', time_zone: 'Australia/Sydney', locale: 'en-AU', currency: 'AUD' };
const PUNTERGANG = { id: 'peakodds', site_url: 'https://puntergang.example', editions: [AU] };

test('opening the Advertise page reports its target, the tab and the site, and all of it survives the scrub', () => {
  const link = advertiseLink(PUNTERGANG, REPORT);
  assert.equal(link?.url, 'https://puntergang.example/au/advertise');
  assert.deepEqual(scrubProps(link?.openedProps ?? {}), {
    target: 'site_advertise',
    surface: 'betting-links',
    platform_id: 'peakodds',
  });
});

test('a site with no live address has no Advertise link, so nothing shows or reports', () => {
  assert.equal(advertiseLink({ ...PUNTERGANG, site_url: null }, REPORT), null);
});
