import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP_SOURCE } from './analytics-events.ts';
import { EDITION_COOKIE } from './edition-choice.ts';
import {
  EDITION_REDIRECT_SERVICE,
  editionRedirect,
  serveEditionRedirect,
  visitorEdition,
  visitorEditionChoice,
} from './edition-redirect.ts';
import { fakeIngest } from './service-fakes.ts';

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

test('the edition comes from the cookie, else the country, else the Global default', () => {
  assert.deepEqual(visitorEditionChoice('peakodds_edition=global', 'AU'), { edition: 'global', source: 'cookie' });
  assert.deepEqual(visitorEditionChoice('peakodds_edition=uk', 'au'), { edition: 'au', source: 'country' });
  assert.deepEqual(visitorEditionChoice(null, 'GB'), { edition: 'global', source: 'default' });
  assert.deepEqual(visitorEditionChoice(null, undefined), { edition: 'global', source: 'default' });
});

/** Serves / the way functions/index.js does, and waits for the telemetry it handed to waitUntil. */
async function serve(request: Request, country: string | undefined, analytics = { key: 'dtp_dev', host: 'https://ingest.test' }) {
  const ingest = fakeIngest();
  const deliveries: Promise<void>[] = [];
  const response = serveEditionRedirect(
    { request, country, analytics, clock: () => 1_797_549_526_000, waitUntil: (delivery) => deliveries.push(delivery) },
    { fetch: ingest.fetch },
  );
  assert.equal(deliveries.length, 1, 'delivery is handed to waitUntil once');
  await Promise.all(deliveries);
  return { response, bodies: ingest.requests.map((sent) => sent.body as { resource?: { service_name: string }; logs?: { severity: string; attributes: unknown }[] }) };
}

test('the served redirect is the edition redirect, logged as one line naming the edition and what chose it', async () => {
  const request = visit('/?utm_source=newsletter&email=reader%40example.com', 'peakodds_edition=au');
  const { response, bodies } = await serve(request, 'GB');

  const expected = editionRedirect(request, 'GB');
  assert.equal(response.status, 302);
  assert.deepEqual(Object.fromEntries(response.headers), Object.fromEntries(expected.headers));
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].resource?.service_name, EDITION_REDIRECT_SERVICE);
  assert.equal(EDITION_REDIRECT_SERVICE, 'puntergang-web-edition');
  assert.deepEqual(
    bodies[0].logs?.map(({ severity, attributes }) => ({ severity, attributes })),
    [
      {
        severity: 'info',
        attributes: {
          operation: 'edition_redirect',
          outcome: 'ok',
          status: 302,
          duration_ms: 0,
          edition: 'au',
          edition_source: 'cookie',
          app_source: APP_SOURCE,
        },
      },
    ],
  );
});

test('the log line carries no country, cookie or query string', async () => {
  const { bodies } = await serve(visit('/?utm_source=newsletter', 'peakodds_edition=global; other=reader-42'), 'AU');

  const sent = JSON.stringify(bodies);
  for (const value of ['"AU"', EDITION_COOKIE, 'reader-42', 'utm_source', 'newsletter', 'peakodds.example']) {
    assert.ok(!sent.includes(value), `${value} is not sent`);
  }
});

test('a build without analytics serves the same redirect and sends nothing', async () => {
  const { response, bodies } = await serve(visit('/'), 'AU', { key: '', host: '' });

  assert.equal(response.headers.get('Location'), '/au');
  assert.deepEqual(bodies, []);
});
