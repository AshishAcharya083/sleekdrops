import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bareHost, editionsLine, siteLinkLabel, siteLinkList, siteLinkOpenedProps } from './site-links.ts';
import { scrubProps } from './scrub.ts';

const AU = { id: 'au', name: 'Australia' };
const GLOBAL = { id: 'global', name: 'Global' };

test('one edition is named on its own, several are listed', () => {
  assert.equal(editionsLine([AU]), 'Edition · AU');
  assert.equal(editionsLine([AU, GLOBAL]), 'Editions · AU, Global');
});

test('a site with no editions has no editions line', () => {
  assert.equal(editionsLine([]), null);
});

test('a link shows its bare host', () => {
  assert.equal(bareHost('https://puntergang.com'), 'puntergang.com');
  assert.equal(bareHost('https://develop.puntergang.pages.dev/'), 'develop.puntergang.pages.dev');
  assert.equal(bareHost('http://localhost:4321'), 'localhost:4321');
});

test('a link names the site, the copy and its host, and says it opens a new tab', () => {
  assert.equal(
    siteLinkLabel('PunterGang', 'production', 'https://puntergang.com'),
    'Open the PunterGang production site, puntergang.com, in a new tab',
  );
  assert.equal(
    siteLinkLabel('SleekDrops', 'development', 'https://develop.sleekdrops.pages.dev'),
    'Open the SleekDrops development site, develop.sleekdrops.pages.dev, in a new tab',
  );
});

test('the card lists production before development, keeping a missing address missing', () => {
  assert.deepEqual(
    siteLinkList({
      production: { url: 'https://puntergang.com', branch: 'main' },
      development: { url: null, branch: 'develop' },
    }),
    [
      { environment: 'production', url: 'https://puntergang.com', branch: 'main' },
      { environment: 'development', url: null, branch: 'develop' },
    ],
  );
});

test('opening a copy of the site reports which copy and which site, and both survive the scrub', () => {
  assert.deepEqual(scrubProps(siteLinkOpenedProps('peakodds', 'production')), {
    target: 'site_production',
    platform_id: 'peakodds',
  });
  assert.deepEqual(scrubProps(siteLinkOpenedProps('sleekdrops', 'development')), {
    target: 'site_development',
    platform_id: 'sleekdrops',
  });
});
