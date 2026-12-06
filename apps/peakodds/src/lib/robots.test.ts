import { test } from 'node:test';
import assert from 'node:assert/strict';
import { robotsMeta, robotsTxt } from './robots.ts';

const SITE = new URL('https://peakodds.example');

test('a production build lets crawlers in and names its sitemap', () => {
  assert.equal(robotsTxt(true, SITE), 'User-agent: *\nAllow: /\n\nSitemap: https://peakodds.example/sitemap-index.xml\n');
});

test('a preview build disallows crawling and names no sitemap', () => {
  const body = robotsTxt(false, SITE);
  assert.equal(body, 'User-agent: *\nDisallow: /\n');
  assert.doesNotMatch(body, /Sitemap/);
});

test('a production build with no site origin fails rather than name a sitemap nowhere', () => {
  assert.throws(() => robotsTxt(true, undefined), /PEAKODDS_SITE_URL is not set/);
});

test('every page of a preview build is noindexed, whatever the page asked for', () => {
  assert.equal(robotsMeta(false, { noindex: false }), 'noindex, nofollow');
  assert.equal(robotsMeta(false, { noindex: true }), 'noindex, nofollow');
});

test('on production only a page that asks to be left out is noindexed', () => {
  assert.equal(robotsMeta(true, { noindex: false }), null);
  assert.equal(robotsMeta(true, { noindex: true }), 'noindex');
});
