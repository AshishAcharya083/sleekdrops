import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deploymentOf, isIndexable } from './site-env.ts';
import { headerRules, readSource } from './source-test.ts';

// The same literals as apps/sleekdrops/src/lib/site-env.test.ts.
test('only the exact string production is a production deployment', () => {
  assert.equal(deploymentOf('production'), 'production');
  assert.equal(deploymentOf('  production  '), 'production', 'a stray newline must not de-list the site');
});

test('everything else is a preview, including the values nobody meant to write', () => {
  [undefined, '', '   ', 'preview', 'develop', 'staging', 'Production', 'production ish', 'prod', 'true'].forEach((raw) => {
    assert.equal(deploymentOf(raw), 'preview', `${JSON.stringify(raw)} must not be indexable`);
  });
});

test('only a production build may be indexed, and a build with no setting may not', () => {
  assert.equal(isIndexable({ PUBLIC_SITE_ENV: 'production' }), true);
  assert.equal(isIndexable({ PUBLIC_SITE_ENV: 'preview' }), false);
  assert.equal(isIndexable({}), false);
});

// Cloudflare also serves the production build at puntergang.pages.dev and at a
// <hash>.puntergang.pages.dev per deploy, and develop at
// develop.puntergang.pages.dev. public/_headers noindexes every response on
// those hosts, images and text files included, and must never reach the
// custom domain. A production origin on pages.dev is caught by
// productionOriginProblems (built-site-check.ts).
const PAGES_DEV_PATTERNS = ['https://:project.pages.dev/*', 'https://:version.:project.pages.dev/*'];

// The same literals as apps/sleekdrops/src/lib/site-env.test.ts.
test('the _headers reader takes each pattern with the headers indented under it', () => {
  const rules = headerRules(
    ['# a comment', '/*', '  X-Frame-Options: DENY', '  ! Server', '', 'https://:project.pages.dev/*', '  X-Robots-Tag: noindex, nofollow'].join('\n'),
  );
  assert.deepEqual(
    rules.map((rule) => [rule.pattern, Object.fromEntries(rule.headers)]),
    [
      ['/*', { 'x-frame-options': 'DENY' }],
      ['https://:project.pages.dev/*', { 'x-robots-tag': 'noindex, nofollow' }],
    ],
  );
});

test('every pages.dev host of the site, and only those, is served with a noindex header', () => {
  const rules = headerRules(readSource('../../public/_headers'));
  for (const pattern of PAGES_DEV_PATTERNS) {
    const rule = rules.find((candidate) => candidate.pattern === pattern);
    assert.equal(rule?.headers.get('x-robots-tag'), 'noindex, nofollow', `public/_headers must noindex ${pattern}`);
  }
  for (const rule of rules.filter((candidate) => candidate.headers.has('x-robots-tag'))) {
    // A placeholder host such as :project.pages.dev is no valid URL, so it is read as text.
    const host = /^https?:\/\/([^/]+)\//.exec(rule.pattern)?.[1] ?? '';
    assert.ok(
      host.endsWith('.pages.dev'),
      `public/_headers sets X-Robots-Tag on ${rule.pattern}, which reaches puntergang.com; only pages.dev hosts may carry it`,
    );
  }
});
