import { test } from 'node:test';
import assert from 'node:assert/strict';
import { affiliateLinksFilter, PEAKODDS_PLATFORM_ID } from './content-source.ts';
import { fetchAffiliateLinks } from './fetch-affiliate-links.ts';
import { fakeDataApi } from './service-fakes.ts';

const SOURCE = { supabaseUrl: 'https://shared.supabase.co', publishableKey: 'sb_publishable_test' };

function peakoddsLink(slug: string, expires_at: string | null = null) {
  return {
    slug,
    default_url: `https://partner.example/${slug}`,
    expires_at,
    partner_name: null,
    edition_id: null,
    offer_title: null,
    promo_code: null,
    terms: null,
    placements: [],
  };
}

function peakoddsRow(slug: string, expires_at: string | null = null) {
  return { platform_id: PEAKODDS_PLATFORM_ID, ...peakoddsLink(slug, expires_at) };
}

test('affiliate links are read with the PeakOdds filter, their destination, expiry, partner, edition and offer', async () => {
  const supabase = fakeDataApi({ affiliate_links: [peakoddsRow('sportsbet-au')] });

  await fetchAffiliateLinks(SOURCE, { fetch: supabase.fetch });

  const [request] = supabase.requests;
  assert.equal(request.url.pathname, '/rest/v1/affiliate_links');
  assert.equal(
    request.url.searchParams.get('select'),
    'slug,default_url,expires_at,partner_name,edition_id,offer_title,promo_code,terms,placements',
  );
  for (const [column, filter] of new URLSearchParams(affiliateLinksFilter())) {
    assert.equal(request.url.searchParams.get(column), filter);
  }
});

test('a SleekDrops row in the shared table never reaches the PeakOdds build, even with the same slug', async () => {
  const supabase = fakeDataApi({
    affiliate_links: [
      peakoddsRow('tab-au', '2027-01-01'),
      { platform_id: 'sleekdrops', slug: 'tab-au', default_url: 'https://www.amazon.com.au/dp/B0', expires_at: null },
      { platform_id: 'sleekdrops', slug: 'dyson-v15', default_url: 'https://www.amazon.com.au/dp/B1', expires_at: null },
    ],
  });

  assert.deepEqual(await fetchAffiliateLinks(SOURCE, { fetch: supabase.fetch }), [
    peakoddsLink('tab-au', '2027-01-01'),
  ]);
});

test('a refused affiliate links query fails naming the table and the status', async () => {
  const fetch = async () => new Response('{"message":"permission denied for table affiliate_links"}', { status: 401 });
  await assert.rejects(fetchAffiliateLinks(SOURCE, { fetch }), {
    message: 'Supabase affiliate_links query failed (HTTP 401): {"message":"permission denied for table affiliate_links"}',
  });
});

test("a betting link's offer reaches the build as stored", async () => {
  const offer = {
    partner_name: 'Sportsbet',
    edition_id: 'au',
    offer_title: 'Bonus bets on your first AFL multi',
    promo_code: 'PGANG26',
    terms: '18+. New customers only. T&Cs apply.',
    placements: ['home', 'guide_end'],
  };
  const supabase = fakeDataApi({ affiliate_links: [{ ...peakoddsRow('sportsbet-au', '2027-03-01'), ...offer }] });

  assert.deepEqual(await fetchAffiliateLinks(SOURCE, { fetch: supabase.fetch }), [
    { ...peakoddsLink('sportsbet-au', '2027-03-01'), ...offer },
  ]);
});

test('a malformed row fails the build naming the link and the column', async () => {
  for (const [row, message] of [
    [{ ...peakoddsRow('tab-au'), default_url: null }, "PeakOdds affiliate link 'tab-au' has an invalid default_url: expected text"],
    [peakoddsRow('tab-au', 'next week'), "PeakOdds affiliate link 'tab-au' has an invalid expires_at: expected a date"],
    [{ ...peakoddsRow('tab-au'), partner_name: 7 }, "PeakOdds affiliate link 'tab-au' has an invalid partner_name: expected text or null"],
    [{ ...peakoddsRow('tab-au'), edition_id: 'nz' }, "PeakOdds affiliate link 'tab-au' has an invalid edition_id: expected one of au, global or null"],
    [{ ...peakoddsRow('tab-au'), offer_title: ['Bonus'] }, "PeakOdds affiliate link 'tab-au' has an invalid offer_title: expected text or null"],
    [{ ...peakoddsRow('tab-au'), promo_code: 26 }, "PeakOdds affiliate link 'tab-au' has an invalid promo_code: expected text or null"],
    [{ ...peakoddsRow('tab-au'), terms: true }, "PeakOdds affiliate link 'tab-au' has an invalid terms: expected text or null"],
    [
      { ...peakoddsRow('tab-au'), placements: ['home', 'sidebar'] },
      "PeakOdds affiliate link 'tab-au' has an invalid placements: expected a list of home, preview_rail, guide_end",
    ],
    [
      { ...peakoddsRow('tab-au'), placements: 'home' },
      "PeakOdds affiliate link 'tab-au' has an invalid placements: expected a list of home, preview_rail, guide_end",
    ],
  ] as const) {
    const supabase = fakeDataApi({ affiliate_links: [row] });
    await assert.rejects(fetchAffiliateLinks(SOURCE, { fetch: supabase.fetch }), { message });
  }
});
