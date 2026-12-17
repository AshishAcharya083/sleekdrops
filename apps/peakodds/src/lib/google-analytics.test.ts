import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage } from './browser-fakes.ts';
import { createConsent } from './consent.ts';
import { ga4Id, googleAnalytics } from './google-analytics.ts';

const id = 'G-ABC123XYZ1';

function pageAt(origin = 'https://puntergang.com') {
  const scripts: HTMLScriptElement[] = [];
  const cookies: string[] = [];
  const client: Parameters<typeof googleAnalytics>[2] = {};
  const page = {
    location: new URL(origin + '/au?email=private#secret'),
    referrer: 'https://example.org/story?email=private',
    createElement(name: string) { assert.equal(name, 'script'); return {}; },
    head: { appendChild(node: HTMLScriptElement) { scripts.push(node); } },
    set cookie(value: string) { cookies.push(value); },
  } as unknown as Document;
  const consent = createConsent(memoryStorage(), () => new Date());
  consent.onConsent(googleAnalytics(id, page, client));
  return {scripts, cookies, client, consent};
}

test('only an explicit production build with a valid measurement ID enables Google Analytics', () => {
  assert.equal(ga4Id({PUBLIC_GA4_ID: id}), null);
  assert.equal(ga4Id({PUBLIC_SITE_ENV: 'preview', PUBLIC_GA4_ID: id}), null);
  assert.equal(ga4Id({PUBLIC_SITE_ENV: 'production'}), null);
  assert.equal(ga4Id({PUBLIC_SITE_ENV: 'production', PUBLIC_GA4_ID: id}), id);
  assert.throws(() => ga4Id({PUBLIC_SITE_ENV: 'production', PUBLIC_GA4_ID: 'GTM-123'}), /GA4/);
});

test('no tag before consent, then one load with only the page path, referrer origin and ads denied', () => {
  const {scripts, cookies, client, consent} = pageAt();
  assert.equal(scripts.length, 0);
  consent.decide('denied');
  assert.equal(client.dataLayer, undefined);
  assert.equal(cookies.length, 0);
  consent.decide('granted');
  consent.decide('granted');
  assert.equal(scripts.length, 1);
  assert.ok(scripts[0].src.endsWith('/gtm.js?id=' + id));
  assert.equal(scripts[0].referrerPolicy, 'origin');
  assert.equal(client.dataLayer?.[0][2].analytics_storage, 'granted');
  assert.equal(client.dataLayer?.[0][2].ad_user_data, 'denied');
  assert.equal(client.dataLayer?.[0][2].ad_storage, 'denied');
  assert.equal(client.dataLayer?.[0][2].ad_personalization, 'denied');
  assert.equal(client.dataLayer?.[1][1].page_location, 'https://puntergang.com/au');
  assert.equal(client.dataLayer?.[1][1].page_referrer, 'https://example.org');
  assert.equal(client.dataLayer?.[1][1].allow_google_signals, false);
  assert.doesNotMatch(JSON.stringify(client.dataLayer), /secret|private/);
});

test('withdrawal stops collection and clears cookies, including apex cookies from www', () => {
  const {scripts, cookies, client, consent} = pageAt('https://www.puntergang.com');
  consent.decide('granted');
  consent.decide('denied');
  assert.equal(client['ga-disable-' + id], true);
  assert.equal(client.dataLayer?.at(-1)?.[2].analytics_storage, 'denied');
  assert.equal(cookies.length, 4);
  assert.ok(cookies.includes('_ga=; Max-Age=0; Path=/'));
  assert.ok(cookies.includes('_ga_ABC123XYZ1=; Max-Age=0; Path=/; Domain=puntergang.com'));
  consent.decide('granted');
  assert.equal(client['ga-disable-' + id], false);
  assert.equal(scripts.length, 1);
});

test('even an accepted production build on a Pages preview cannot send data', () => {
  for (const origin of ['https://develop.puntergang.pages.dev', 'https://abc.puntergang.pages.dev', 'https://sleekdrops.com', 'http://localhost:4321']) {
    const {consent, scripts, client} = pageAt(origin);
    consent.decide('granted');
    assert.equal(scripts.length, 0);
    assert.equal(client.dataLayer, undefined);
  }
});
