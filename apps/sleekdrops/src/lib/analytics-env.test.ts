import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveAnalyticsEnv } from './analytics-env.ts';
import { readWorkflow, workflowEnv } from './workflow-source.ts';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';

test('a configured preview enables DevTeam analytics without a prompt', () => {
  assert.deepEqual(
    resolveAnalyticsEnv('preview', {
      key: ' dtp_develop ',
      host: ' https://ingest.test/ ',
      release: { version: ' v0.24.0-3-gabc1234 ', commit: COMMIT },
      feedbackHost: ' https://flags.test ',
    }),
    {
      key: 'dtp_develop',
      host: 'https://ingest.test/',
      release: { version: 'v0.24.0-3-gabc1234', commit: COMMIT },
      feedbackControl: { host: 'https://flags.test' },
      defaultConsent: 'granted',
    },
  );
});

test('a configured preview without release values or a flags host leaves both options out', () => {
  assert.deepEqual(
    resolveAnalyticsEnv('preview', {
      key: 'dtp_develop',
      host: 'https://ingest.test',
      release: { version: '', commit: '' },
      feedbackHost: '',
    }),
    { key: 'dtp_develop', host: 'https://ingest.test', defaultConsent: 'granted' },
  );
});

test('an unconfigured preview has no DevTeam sink, and analytics still defaults on', () => {
  // GA4 is configured separately (PUBLIC_GA4_ID); a preview without a DevTeam
  // key must not read as a preview without analytics.
  assert.deepEqual(
    resolveAnalyticsEnv('preview', { host: 'https://ingest.test', feedbackHost: 'https://flags.test' }),
    { key: '', host: '', defaultConsent: 'granted' },
  );
});

test('production refuses a DevTeam key and feedback control even when supplied', () => {
  assert.deepEqual(
    resolveAnalyticsEnv('production', {
      key: 'dtp_must_not_ship',
      host: 'https://ingest.test',
      feedbackHost: 'https://flags.test',
    }),
    { key: '', host: '', defaultConsent: 'granted' },
  );
});
test('REGRESSION: production defaults analytics on, so GA4 counts every visit', () => {
  // From 2026-09-12 to 2026-09-28 production resolved this to `denied`, which
  // loaded gtag.js only for a visitor who opened the footer dialog and switched
  // analytics on. The GA4 property reported "No data received" for the whole
  // period while every deploy was green, and the Mediavine application - which
  // reads sessions from that property - could not qualify. The default is the
  // site's policy (opt-out, Australian publisher), not a per-deployment
  // convenience, so it is asserted on the deployment that matters.
  assert.equal(resolveAnalyticsEnv('production', {}).defaultConsent, 'granted');
  assert.equal(resolveAnalyticsEnv('preview', {}).defaultConsent, 'granted');
});

test('the develop deploy supplies the configured analytics environment', () => {
  assert.equal(
    workflowEnv('deploy-develop.yml', 'PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY'),
    '${{ secrets.DEVTEAM_ANALYTICS_INGEST_KEY }}',
  );
  assert.equal(workflowEnv('deploy-develop.yml', 'PUBLIC_DEVTEAM_ANALYTICS_HOST'), '${{ vars.DEVTEAM_ANALYTICS_HOST }}');
  assert.equal(workflowEnv('deploy-develop.yml', 'PUBLIC_DEVTEAM_FLAGS_HOST'), '${{ vars.DEVTEAM_FLAGS_HOST }}');
  assert.equal(workflowEnv('deploy-develop.yml', 'PUBLIC_DEVTEAM_ANALYTICS_FEEDBACK'), undefined);
});

test('the develop deploy names the release it builds', () => {
  const develop = readWorkflow('deploy-develop.yml');
  assert.match(develop, /^\s*uses: \.\/\.github\/actions\/release-values\s*$/m);
  assert.equal(workflowEnv('deploy-develop.yml', 'PUBLIC_DEVTEAM_RELEASE_VERSION'), '${{ env.DEVTEAM_RELEASE_VERSION }}');
  assert.equal(workflowEnv('deploy-develop.yml', 'PUBLIC_DEVTEAM_COMMIT_SHA'), '${{ env.DEVTEAM_COMMIT_SHA }}');
  assert.ok(
    develop.indexOf('./.github/actions/release-values') < develop.indexOf('pnpm --filter @hulaki/sleekdrops build'),
    'the release has to be named before the build reads it',
  );
});

test('the develop deploy refuses to build without the analytics key or host', () => {
  const develop = readWorkflow('deploy-develop.yml');
  assert.match(develop, /^\s*uses: \.\/\.github\/actions\/require-analytics\s*$/m);
  assert.equal(workflowEnv('deploy-develop.yml', 'ingest-key'), '${{ secrets.DEVTEAM_ANALYTICS_INGEST_KEY }}');
  assert.equal(workflowEnv('deploy-develop.yml', 'host'), '${{ vars.DEVTEAM_ANALYTICS_HOST }}');
  assert.ok(
    develop.indexOf('./.github/actions/require-analytics') < develop.indexOf('pnpm --filter @hulaki/sleekdrops build'),
    'the guard has to run before the build',
  );
});

test('the production deploy supplies no DevTeam analytics configuration and no guard', () => {
  assert.equal(workflowEnv('deploy-production.yml', 'PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY'), "''");
  assert.equal(workflowEnv('deploy-production.yml', 'PUBLIC_DEVTEAM_ANALYTICS_HOST'), "''");
  const production = readWorkflow('deploy-production.yml');
  assert.doesNotMatch(production, /require-analytics|release-values/);
});
