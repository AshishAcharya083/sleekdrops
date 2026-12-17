import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP_SOURCE, SERVER_EVENTS } from './analytics-events.ts';
import { fetchAffiliateLinks } from './fetch-affiliate-links.ts';
import type { FunctionAnalyticsSettings } from './function-telemetry.ts';
import { GO_REDIRECT_SERVICE, goOutcome, goRedirect, serveGoLink, type GoLinkRow } from './go-redirect.ts';
import { fakeDataApi, fakeIngest } from './service-fakes.ts';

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

test('the decision names why a link found nothing to redirect to', () => {
  const links = [
    ...LINKS,
    peakoddsLink('old-promo', { expires_at: '2026-01-01' }),
    peakoddsLink('plain-http', { default_url: 'http://www.sportsbet.com.au/' }),
  ];
  assert.deepEqual(goOutcome('GET', 'sportsbet-au', links, NOW), { status: 302, location: SPORTSBET_URL });
  assert.deepEqual(goOutcome('GET', 'Bet_365', links, NOW), { status: 404, reason: 'malformed_slug' });
  assert.deepEqual(goOutcome('GET', 'ladbrokes-au', links, NOW), { status: 404, reason: 'unknown_slug' });
  assert.deepEqual(goOutcome('GET', 'old-promo', links, NOW), { status: 404, reason: 'expired' });
  assert.deepEqual(goOutcome('GET', 'plain-http', links, NOW), { status: 404, reason: 'not_https' });
  assert.deepEqual(goOutcome('POST', 'sportsbet-au', links, NOW), { status: 405 });
});

// The Function's telemetry, driven the way functions/go/[slug].js drives it.

const DEVELOP: FunctionAnalyticsSettings = { key: 'dtp_dev', host: 'https://ingest.test', release: { version: 'v0.35.0' } };

interface Batch {
  readonly resource?: { readonly service_name: string };
  readonly logs?: readonly { readonly severity: string; readonly body: string; readonly attributes: Record<string, unknown> }[];
  readonly events?: readonly { readonly name: string; readonly properties: Record<string, unknown> }[];
}

/** Serves one /go/ request and waits for the telemetry it handed to waitUntil. */
async function follow(method: string, slug: string, links: readonly GoLinkRow[] = LINKS, analytics = DEVELOP) {
  const ingest = fakeIngest();
  const deliveries: Promise<void>[] = [];
  const response = serveGoLink(
    { method, slug, links, analytics, clock: () => NOW.getTime(), waitUntil: (delivery) => deliveries.push(delivery) },
    { fetch: ingest.fetch },
  );
  assert.equal(deliveries.length, 1, 'delivery is handed to waitUntil once');
  await Promise.all(deliveries);
  const batches = ingest.requests.map((request) => request.body as Batch);
  return {
    response,
    batches,
    logs: batches.flatMap((batch) => batch.logs ?? []),
    events: batches.flatMap((batch) => batch.events ?? []),
  };
}

test('a followed link answers exactly as before, logs one ok line and counts go_link_followed', async () => {
  const { response, batches, logs, events } = await follow('GET', 'sportsbet-au');

  assert.equal(response.status, 302);
  assert.deepEqual(Object.fromEntries(response.headers), {
    location: SPORTSBET_URL,
    'cache-control': 'no-store',
    'x-robots-tag': 'noindex, nofollow',
  });
  assert.equal(batches.find((batch) => batch.resource)?.resource?.service_name, GO_REDIRECT_SERVICE);
  assert.equal(GO_REDIRECT_SERVICE, 'puntergang-web-go');
  assert.deepEqual(
    logs.map(({ severity, attributes }) => ({ severity, attributes })),
    [
      {
        severity: 'info',
        attributes: { operation: 'go_redirect', outcome: 'ok', status: 302, duration_ms: 0, slug: 'sportsbet-au', app_source: APP_SOURCE },
      },
    ],
  );
  assert.deepEqual(
    events.map(({ name, properties }) => ({ name, properties })),
    [{ name: SERVER_EVENTS.goLinkFollowed, properties: { slug: 'sportsbet-au', app_source: APP_SOURCE } }],
  );
});

test('a HEAD answered 302 is logged but not counted as a followed link', async () => {
  const { response, logs, events } = await follow('HEAD', 'tab-au');

  assert.equal(response.status, 302);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].attributes.outcome, 'ok');
  assert.deepEqual(events, []);
});

test('a dead link logs one error line with its reason and slug, and is not counted', async () => {
  const links = [peakoddsLink('old-promo', { expires_at: '2026-01-01' }), peakoddsLink('plain-http', { default_url: 'http://tab.example/' })];
  for (const [slug, reason] of [['ladbrokes-au', 'unknown_slug'], ['old-promo', 'expired'], ['plain-http', 'not_https']]) {
    const { response, logs, events } = await follow('GET', slug, links);

    assert.equal(response.status, 404, slug);
    assert.equal(await response.text(), 'Not found');
    assert.deepEqual(
      logs.map(({ severity, attributes }) => ({ severity, attributes })),
      [{ severity: 'error', attributes: { operation: 'go_redirect', outcome: 'failed', status: 404, duration_ms: 0, reason, slug, app_source: APP_SOURCE } }],
      slug,
    );
    assert.deepEqual(events, [], slug);
  }
});

test('a malformed slug is logged by its reason alone and never echoed', async () => {
  const slug = 'Reader@Example.com';
  const { response, logs, batches } = await follow('GET', slug);

  assert.equal(response.status, 404);
  assert.deepEqual(logs[0].attributes, {
    operation: 'go_redirect',
    outcome: 'failed',
    status: 404,
    duration_ms: 0,
    reason: 'malformed_slug',
    app_source: APP_SOURCE,
  });
  assert.doesNotMatch(JSON.stringify(batches), /reader/i);
});

test('a refused method logs one warn line and counts nothing', async () => {
  const { response, logs, events } = await follow('POST', 'sportsbet-au');

  assert.equal(response.status, 405);
  assert.equal(response.headers.get('Allow'), 'GET, HEAD');
  assert.deepEqual(
    logs.map(({ severity, attributes }) => ({ severity, attributes })),
    [{ severity: 'warn', attributes: { operation: 'go_redirect', outcome: 'refused', status: 405, duration_ms: 0, slug: 'sportsbet-au', app_source: APP_SOURCE } }],
  );
  assert.deepEqual(events, []);
});

test('a redirect that throws answers 500 and logs the exception with its stack', async () => {
  const broken = Object.assign([] as GoLinkRow[], {
    find(): never {
      throw new RangeError('links table is corrupt');
    },
  });
  const { response, logs, events } = await follow('GET', 'sportsbet-au', broken);

  assert.equal(response.status, 500);
  assert.equal(logs.length, 1);
  const { severity, attributes } = logs[0];
  assert.equal(severity, 'error');
  assert.equal(attributes.outcome, 'failed');
  assert.equal(attributes.status, 500);
  assert.equal(attributes.slug, 'sportsbet-au');
  assert.equal(attributes.error_name, 'RangeError');
  assert.equal(attributes.error_message, 'links table is corrupt');
  assert.match(String(attributes.stack), /RangeError: links table is corrupt\n\s+at /);
  assert.deepEqual(events, []);
});

test('a production build sends nothing and still serves the redirect', async () => {
  const { response, batches } = await follow('GET', 'sportsbet-au', LINKS, { key: '', host: '' });

  assert.equal(response.status, 302);
  assert.deepEqual(batches, []);
});

test('the redirect is returned before an ingest host that never answers', () => {
  const deliveries: Promise<void>[] = [];
  const response = serveGoLink(
    { method: 'GET', slug: 'sportsbet-au', links: LINKS, analytics: DEVELOP, clock: () => NOW.getTime(), waitUntil: (delivery) => deliveries.push(delivery) },
    { fetch: fakeIngest(() => new Promise<Response>(() => {})).fetch },
  );

  assert.equal(response.status, 302);
  assert.equal(deliveries.length, 1);
});
