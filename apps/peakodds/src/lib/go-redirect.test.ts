import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchAffiliateLinks } from './fetch-affiliate-links.ts';
import { goRedirect, type GoLinkRow } from './go-redirect.ts';
import { fakeDataApi } from './service-fakes.ts';

const NOW = new Date('2026-12-06T02:00:00Z');
const SPORTSBET_URL = 'https://www.sportsbet.com.au/join?partner=peak&campaign=afl';

function peakoddsLink(slug: string, overrides: Partial<GoLinkRow> = {}): GoLinkRow {
  return { slug, default_url: SPORTSBET_URL, expires_at: null, ...overrides };
}

const LINKS: readonly GoLinkRow[] = [
  peakoddsLink('sportsbet-au'),
  peakoddsLink('tab-au', { default_url: 'https://www.tab.com.au/', expires_at: '2026-12-31T00:00:00Z' }),
];

test('a known PeakOdds slug redirects to its destination exactly, uncached and unindexed', () => {
  const response = goRedirect('GET', 'sportsbet-au', LINKS, NOW);

  assert.equal(response.status, 302);
  assert.deepEqual(Object.fromEntries(response.headers), {
    location: SPORTSBET_URL,
    'cache-control': 'no-store',
    'x-robots-tag': 'noindex, nofollow',
  });
});

test('a HEAD request is answered like a GET', () => {
  const response = goRedirect('HEAD', 'tab-au', LINKS, NOW);

  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), 'https://www.tab.com.au/');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow');
});

test('a slug with no PeakOdds row is a plain 404', async () => {
  const response = goRedirect('GET', 'ladbrokes-au', LINKS, NOW);

  assert.equal(response.status, 404);
  assert.equal(response.headers.get('Location'), null);
  assert.equal(await response.text(), 'Not found');
});

test('a link stops resolving from the moment it expires', () => {
  const expiry = new Date('2026-12-31T00:00:00Z');
  assert.equal(goRedirect('GET', 'tab-au', LINKS, new Date(expiry.getTime() - 1)).status, 302);
  assert.equal(goRedirect('GET', 'tab-au', LINKS, expiry).status, 404);
  assert.equal(goRedirect('GET', 'tab-au', LINKS, new Date('2027-01-05T00:00:00Z')).status, 404);
});

test('a lowercase kebab-case slug of 2 to 80 characters resolves', () => {
  for (const slug of ['sportsbet', 'tab-au', 'bet365-global', 'ab', 'a'.repeat(80)]) {
    assert.equal(goRedirect('GET', slug, [peakoddsLink(slug)], NOW).status, 302, `'${slug}' is a /go/ slug`);
  }
});

test('a malformed slug is a 404 even when a row carries it', () => {
  for (const slug of ['a', 'a'.repeat(81), 'Sportsbet', 'bet_365', '-tab', 'tab-', 'tab--au', '']) {
    assert.equal(goRedirect('GET', slug, [peakoddsLink(slug)], NOW).status, 404, `'${slug}' is not a /go/ slug`);
  }
});

test('a destination that is not https is a 404', () => {
  for (const default_url of ['http://www.sportsbet.com.au/', 'javascript:alert(1)', '/go/sportsbet-au', 'not a url']) {
    const response = goRedirect('GET', 'sportsbet-au', [peakoddsLink('sportsbet-au', { default_url })], NOW);
    assert.equal(response.status, 404, `${default_url} is refused`);
  }
});

test('any method but GET and HEAD is refused with 405', () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const response = goRedirect(method, 'sportsbet-au', LINKS, NOW);
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.get('Allow'), 'GET, HEAD');
    assert.equal(response.headers.get('Location'), null);
  }
});

test('a shared table holding only another site’s rows resolves nothing', async () => {
  const supabase = fakeDataApi({
    affiliate_links: [
      { platform_id: 'sleekdrops', slug: 'sportsbet-au', default_url: SPORTSBET_URL, expires_at: null },
      { platform_id: 'sleekdrops', slug: 'dyson-v15', default_url: 'https://www.amazon.com.au/dp/B0', expires_at: null },
    ],
  });
  const source = { supabaseUrl: 'https://shared.supabase.co', publishableKey: 'sb_publishable_test' };
  const links = await fetchAffiliateLinks(source, { fetch: supabase.fetch });

  assert.equal(goRedirect('GET', 'sportsbet-au', links, NOW).status, 404);
  assert.equal(goRedirect('GET', 'dyson-v15', links, NOW).status, 404);
});
