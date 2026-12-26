import { test } from 'node:test';
import assert from 'node:assert/strict';
import { breadcrumbStructuredData, editionCrumb, editionHomeStructuredData, listingCrumbs } from './structured-data.ts';

const SITE = new URL('https://puntergang.example');
const AU = { id: 'au', name: 'Australia', locale: 'en-AU' } as const;

test('a round page\'s trail runs Edition > Sport > Round, and a sport page\'s stops at the sport', () => {
  const sport = { name: 'AFL', slug: 'afl' };
  assert.deepEqual(listingCrumbs(AU, sport, { name: 'Round 5', slug: 'round-5' }), [
    { name: 'PunterGang Australia', path: '/au' },
    { name: 'AFL', path: '/au/afl' },
    { name: 'Round 5', path: '/au/afl/round-5' },
  ]);
  assert.deepEqual(listingCrumbs(AU, sport), [editionCrumb(AU), { name: 'AFL', path: '/au/afl' }]);
});

test('a trail becomes a BreadcrumbList of absolute URLs, numbered from one', () => {
  assert.deepEqual(breadcrumbStructuredData([editionCrumb(AU), { name: 'Privacy', path: '/au/privacy' }], SITE), {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'PunterGang Australia', item: 'https://puntergang.example/au' },
      { '@type': 'ListItem', position: 2, name: 'Privacy', item: 'https://puntergang.example/au/privacy' },
    ],
  });
});

test('an edition home names its WebSite, in its language at its own URL, published by the Organization with its logo', () => {
  assert.deepEqual(editionHomeStructuredData(AU, 'AFL previews.', SITE), {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': 'https://puntergang.example/#organization',
        name: 'PunterGang',
        url: 'https://puntergang.example/au',
        logo: 'https://puntergang.example/brand/puntergang-logo.svg',
      },
      {
        '@type': 'WebSite',
        '@id': 'https://puntergang.example/au#website',
        name: 'PunterGang Australia',
        url: 'https://puntergang.example/au',
        description: 'AFL previews.',
        inLanguage: 'en-AU',
        publisher: { '@id': 'https://puntergang.example/#organization' },
      },
    ],
  });
});

test('structured data fails the build, naming the setting, when the site has no origin', () => {
  assert.throws(() => editionHomeStructuredData(AU, 'x', undefined), /PEAKODDS_SITE_URL is not set/);
});
