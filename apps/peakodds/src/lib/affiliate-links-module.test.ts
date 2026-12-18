import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AFFILIATE_LINKS_MARKER,
  affiliateLinksModuleSource,
  isGeneratedAffiliateLinksModule,
} from './affiliate-links-module.ts';
import { PEAKODDS_PLATFORM_ID } from './content-source.ts';

const LINKS = [
  { slug: 'sportsbet-au', default_url: 'https://partner.example/a?b=1&c="2"', expires_at: null },
  { slug: 'tab-au', default_url: 'https://partner.example/tab', expires_at: '2027-01-01T00:00:00+00:00' },
];

async function importModule(source: string): Promise<Record<string, unknown>> {
  return import(`data:text/javascript,${encodeURIComponent(source)}`);
}

test('the generated module starts with the marker and exports the rows as GO_LINKS', async () => {
  const source = affiliateLinksModuleSource(LINKS);

  assert.equal(source.split('\n')[0], AFFILIATE_LINKS_MARKER);
  assert.deepEqual((await importModule(source)).GO_LINKS, LINKS);
});

test('the generated module carries only the columns the redirect reads', async () => {
  const withExtra = LINKS.map((link) => ({
    ...link,
    platform_id: PEAKODDS_PLATFORM_ID,
    partner_name: 'Sportsbet',
    edition_id: 'au',
    offer_title: 'Bonus bets on your first AFL multi',
    promo_code: 'PGANG26',
    terms: '18+. T&Cs apply.',
    placements: ['home'],
  }));

  assert.deepEqual((await importModule(affiliateLinksModuleSource(withExtra))).GO_LINKS, LINKS);
});

test('with no links the module still exports an empty list for the redirect to import', async () => {
  assert.deepEqual((await importModule(affiliateLinksModuleSource([]))).GO_LINKS, []);
});

test('only a file carrying the marker line counts as the build’s own output', () => {
  assert.equal(isGeneratedAffiliateLinksModule(affiliateLinksModuleSource(LINKS)), true);
  assert.equal(isGeneratedAffiliateLinksModule('export const GO_LINKS = [];\n'), false);
  assert.equal(isGeneratedAffiliateLinksModule(`// Copied: ${AFFILIATE_LINKS_MARKER}\nexport const GO_LINKS = [];\n`), false);
});
