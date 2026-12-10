import { test } from 'node:test';
import assert from 'node:assert/strict';
import { affiliateLinksFilter, PEAKODDS_PLATFORM_ID } from './content-source.ts';
import { fetchAffiliateLinks } from './fetch-affiliate-links.ts';
import { fakeDataApi } from './service-fakes.ts';

const SOURCE = { supabaseUrl: 'https://shared.supabase.co', publishableKey: 'sb_publishable_test' };

function peakoddsLink(slug: string, expires_at: string | null = null) {
  return { slug, default_url: `https://partner.example/${slug}`, expires_at };
}

function peakoddsRow(slug: string, expires_at: string | null = null) {
  return { platform_id: PEAKODDS_PLATFORM_ID, ...peakoddsLink(slug, expires_at) };
}

test('affiliate links are read with the PeakOdds filter and exactly the slug, destination and expiry columns', async () => {
  const supabase = fakeDataApi({ affiliate_links: [peakoddsRow('sportsbet-au')] });

  await fetchAffiliateLinks(SOURCE, { fetch: supabase.fetch });

  const [request] = supabase.requests;
  assert.equal(request.url.pathname, '/rest/v1/affiliate_links');
  assert.equal(request.url.searchParams.get('select'), 'slug,default_url,expires_at');
  for (const [column, filter] of new URLSearchParams(affiliateLinksFilter())) {
    assert.equal(request.url.searchParams.get(column), filter);
  }
});

test('a SleekDrops row in the shared table never reaches the PeakOdds build, even with the same slug', async () => {
  const supabase = fakeDataApi({
    affiliate_links: [
      peakoddsRow('tab-au', '2027-01-01T00:00:00+00:00'),
      { platform_id: 'sleekdrops', slug: 'tab-au', default_url: 'https://www.amazon.com.au/dp/B0', expires_at: null },
      { platform_id: 'sleekdrops', slug: 'dyson-v15', default_url: 'https://www.amazon.com.au/dp/B1', expires_at: null },
    ],
  });

  assert.deepEqual(await fetchAffiliateLinks(SOURCE, { fetch: supabase.fetch }), [
    peakoddsLink('tab-au', '2027-01-01T00:00:00+00:00'),
  ]);
});

test('a refused affiliate links query fails naming the table and the status', async () => {
  const fetch = async () => new Response('{"message":"permission denied for table affiliate_links"}', { status: 401 });
  await assert.rejects(fetchAffiliateLinks(SOURCE, { fetch }), {
    message: 'Supabase affiliate_links query failed (HTTP 401): {"message":"permission denied for table affiliate_links"}',
  });
});

test('a row with no destination or an unreadable expiry fails the build naming the link', async () => {
  for (const [row, message] of [
    [{ ...peakoddsRow('tab-au'), default_url: null }, "PeakOdds affiliate link 'tab-au' has an invalid default_url: expected text"],
    [peakoddsRow('tab-au', 'next week'), "PeakOdds affiliate link 'tab-au' has an invalid expires_at: expected a timestamp"],
  ] as const) {
    const supabase = fakeDataApi({ affiliate_links: [row] });
    await assert.rejects(fetchAffiliateLinks(SOURCE, { fetch: supabase.fetch }), { message });
  }
});
