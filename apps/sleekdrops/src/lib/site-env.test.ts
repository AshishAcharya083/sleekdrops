/**
 * Which deployments may be indexed, and the two ways that can go wrong.
 *
 * Both failure modes are silent and neither breaks a build:
 *
 *  - **A preview that indexes itself.** `develop` is held at the same code level
 *    as `main` and renders the same pages from the same live editorial content,
 *    so an indexable preview is a complete second copy of the site competing
 *    with the real one for its own rankings - and, to an AdSense reviewer,
 *    duplicated content on a domain the account does not own.
 *  - **Production noindexing itself.** Strictly worse, and invisible for weeks:
 *    the site keeps building and deploying while dropping out of the index.
 *
 * The rule fails safe toward the first (anything not explicitly `production` is
 * a preview), so the second is what needs a guard - hence the workflow tests at
 * the end, which read the deploy configuration as text the way `taxonomy.test.ts`
 * reads the taxonomy doc.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deploymentOf } from './site-env.ts';
import { headerRules, readSource } from './source-test.ts';
import { envAssignment, readWorkflow, workflowEnv } from './workflow-source.ts';

test('only the exact string production is a production deployment', () => {
  assert.equal(deploymentOf('production'), 'production');
  assert.equal(deploymentOf('  production  '), 'production', 'a stray newline must not de-list the site');
});

test('everything else is a preview, including the values nobody meant to write', () => {
  // The point of the fail-safe direction: a preview environment added later is
  // safe because it did nothing, not because someone remembered this file.
  [
    undefined,
    '',
    '   ',
    'preview',
    'develop',
    'staging',
    'Production', // case matters - this is not the value
    'production ish',
    'prod',
    'true',
  ].forEach((raw) => {
    assert.equal(deploymentOf(raw), 'preview', `${JSON.stringify(raw)} must not be indexable`);
  });
});

test('the production deploy marks itself indexable', () => {
  // This line is load-bearing for the whole site's search presence: removing it
  // does not break the build, it silently de-lists sleekdrops.com.
  assert.match(
    readWorkflow('deploy-production.yml'),
    /^\s*PUBLIC_SITE_ENV:\s*production\s*$/m,
    'deploy-production.yml must set PUBLIC_SITE_ENV: production, or the live site noindexes itself',
  );
});

test('the develop deploy does not', () => {
  const assignment = workflowEnv('deploy-develop.yml', 'PUBLIC_SITE_ENV');
  assert.ok(assignment, 'deploy-develop.yml no longer sets PUBLIC_SITE_ENV at all');
  assert.equal(
    deploymentOf(assignment),
    'preview',
    'develop must not be marked production - it renders the same pages as the live site',
  );
});

// Cloudflare also serves the production build at sleekdrops.pages.dev and at a
// <hash>.sleekdrops.pages.dev per deploy, and develop at
// develop.sleekdrops.pages.dev. public/_headers noindexes every response on
// those hosts, images, feeds and text files included, and must never reach the
// custom domain.
const PAGES_DEV_PATTERNS = ['https://:project.pages.dev/*', 'https://:version.:project.pages.dev/*'];
const isPagesDevHost = (hostname: string): boolean => hostname === 'pages.dev' || hostname.endsWith('.pages.dev');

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
      isPagesDevHost(host),
      `public/_headers sets X-Robots-Tag on ${rule.pattern}, which reaches sleekdrops.com; only pages.dev hosts may carry it`,
    );
  }
});

test('the production deploy never builds for a pages.dev origin, which the noindex header would de-list', () => {
  const assignments = readWorkflow('deploy-production.yml')
    .split(/^\s*- name: /m)
    .map((step) => envAssignment(step, 'SITE_URL'))
    .filter((value) => value !== undefined);
  assert.ok(assignments.length > 0, 'deploy-production.yml no longer sets SITE_URL');
  for (const value of assignments) {
    const origin = URL.parse(value);
    assert.ok(origin, `deploy-production.yml sets SITE_URL to ${value}; write the origin out so this test can check its host`);
    assert.ok(
      !isPagesDevHost(origin.hostname),
      `deploy-production.yml sets SITE_URL to ${value}, a pages.dev host: public/_headers noindexes every pages.dev host, so the live site would be de-listed`,
    );
  }
});
