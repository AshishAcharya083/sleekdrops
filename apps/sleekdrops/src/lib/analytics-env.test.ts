import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveAnalyticsEnv } from './analytics-env.ts';
import { envAssignment, readWorkflow, workflowEnv } from './workflow-source.ts';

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
      functionTelemetry: true,
      experiments: true,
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
    {
      key: 'dtp_develop',
      host: 'https://ingest.test',
      functionTelemetry: true,
      experiments: true,
      defaultConsent: 'granted',
    },
  );
});

test('an unconfigured preview has no DevTeam sink, and analytics still defaults on', () => {
  // GA4 is configured separately (PUBLIC_GA4_ID); a preview without a DevTeam
  // key must not read as a preview without analytics.
  assert.deepEqual(
    resolveAnalyticsEnv('preview', { host: 'https://ingest.test', feedbackHost: 'https://flags.test' }),
    { key: '', host: '', functionTelemetry: false, experiments: false, defaultConsent: 'granted' },
  );
});

const PRODUCTION_INPUT = {
  key: ' dtp_production ',
  host: ' https://ingest.test ',
  feedbackHost: 'https://flags.test',
};

test('production refuses a Hera key while the production switch is off', () => {
  const off = { key: '', host: '', functionTelemetry: false, experiments: false, defaultConsent: 'granted' };
  assert.deepEqual(resolveAnalyticsEnv('production', PRODUCTION_INPUT), off);
  for (const productionSwitch of ['', 'false', 'TRUE', 'True', ' true', 'yes', '1']) {
    assert.deepEqual(resolveAnalyticsEnv('production', { ...PRODUCTION_INPUT, productionSwitch }), off, productionSwitch);
  }
});

test('production keeps its Hera key and host only when the switch is exactly true', () => {
  assert.deepEqual(resolveAnalyticsEnv('production', { ...PRODUCTION_INPUT, productionSwitch: 'true' }), {
    key: 'dtp_production',
    host: 'https://ingest.test',
    functionTelemetry: false,
    experiments: false,
    defaultConsent: 'granted',
  });
});

test('production with the switch on still has no Hera sink without both the key and the host', () => {
  const on = { ...PRODUCTION_INPUT, productionSwitch: 'true' };
  assert.equal(resolveAnalyticsEnv('production', { ...on, key: ' ' }).key, '');
  // No local default in production: a missing host must not send to localhost.
  assert.deepEqual(resolveAnalyticsEnv('production', { ...on, host: '' }), {
    key: '',
    host: '',
    functionTelemetry: false,
    experiments: false,
    defaultConsent: 'granted',
  });
});

test('production never shows the feedback widget, runs experiments or sends /go telemetry, whatever the switch says', () => {
  const resolved = resolveAnalyticsEnv('production', { ...PRODUCTION_INPUT, productionSwitch: 'true' });
  assert.equal(resolved.feedbackControl, undefined);
  assert.equal(resolved.functionTelemetry, false);
  assert.equal(resolved.experiments, false);
});

test('a preview ignores the production switch', () => {
  const preview = { key: 'dtp_develop', host: 'https://ingest.test' };
  assert.deepEqual(
    resolveAnalyticsEnv('preview', { ...preview, productionSwitch: 'false' }),
    resolveAnalyticsEnv('preview', preview),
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

const PRODUCTION = 'deploy-production.yml';
const SWITCH_ON = "steps.hera.outputs.enabled == 'true'";
const PRODUCTION_BUILD = 'run: pnpm --filter @hulaki/sleekdrops build';

/** The text of the step in `workflow` that uses the composite action `action`. */
function stepUsing(workflow: string, action: string): string {
  const step = workflow.split(/^\s*- name: /m).find((text) => text.includes(`uses: ./.github/actions/${action}\n`));
  assert.ok(step, `no step uses ./.github/actions/${action}`);
  return step;
}

test('the production deploy runs in the production environment and reads the Hera switch before it builds', () => {
  const production = readWorkflow(PRODUCTION);
  assert.match(production, /^ {4}environment:\n {6}name: production$/m);
  const reader = stepUsing(production, 'analytics-production-switch');
  assert.match(reader, /^ {8}id: hera$/m);
  assert.equal(envAssignment(reader, 'switch'), '${{ vars.DEVTEAM_ANALYTICS_PRODUCTION_ENABLED }}');
  assert.equal(envAssignment(reader, 'site'), 'SleekDrops');
  assert.doesNotMatch(reader, /^\s+if:/m, 'the switch is read, and the notice written, on every run');
  assert.ok(production.indexOf(reader) < production.indexOf(PRODUCTION_BUILD));
});

test('the production build gets the Production key, host and switch only while the switch is on', () => {
  assert.equal(
    workflowEnv(PRODUCTION, 'PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY'),
    `\${{ ${SWITCH_ON} && secrets.DEVTEAM_ANALYTICS_INGEST_KEY || '' }}`,
  );
  assert.equal(workflowEnv(PRODUCTION, 'PUBLIC_DEVTEAM_ANALYTICS_HOST'), `\${{ ${SWITCH_ON} && vars.DEVTEAM_ANALYTICS_HOST || '' }}`);
  assert.equal(workflowEnv(PRODUCTION, 'PUBLIC_DEVTEAM_ANALYTICS_PRODUCTION_ENABLED'), '${{ steps.hera.outputs.enabled }}');
  assert.equal(workflowEnv(PRODUCTION, 'PUBLIC_DEVTEAM_RELEASE_VERSION'), '${{ env.DEVTEAM_RELEASE_VERSION }}');
  assert.equal(workflowEnv(PRODUCTION, 'PUBLIC_DEVTEAM_COMMIT_SHA'), '${{ env.DEVTEAM_COMMIT_SHA }}');
  assert.doesNotMatch(readWorkflow(PRODUCTION), /PEAKODDS_DEVTEAM_ANALYTICS_INGEST_KEY/);
});

test('with the switch on the production deploy names the release and requires the key and host before it builds', () => {
  const production = readWorkflow(PRODUCTION);
  const release = stepUsing(production, 'release-values');
  assert.ok(release.includes(`if: ${SWITCH_ON}`));
  assert.equal(envAssignment(release, 'environment'), 'production');
  const guard = stepUsing(production, 'require-analytics');
  assert.ok(guard.includes(`if: ${SWITCH_ON}`));
  assert.equal(envAssignment(guard, 'ingest-key'), '${{ secrets.DEVTEAM_ANALYTICS_INGEST_KEY }}');
  assert.equal(envAssignment(guard, 'host'), '${{ vars.DEVTEAM_ANALYTICS_HOST }}');
  assert.equal(envAssignment(guard, 'environment'), 'production');
  assert.ok(production.indexOf(release) < production.indexOf(PRODUCTION_BUILD));
  assert.ok(production.indexOf(guard) < production.indexOf(PRODUCTION_BUILD));
});

test('the develop deploy keeps the Development values and never reads the production switch', () => {
  const develop = readWorkflow('deploy-develop.yml');
  assert.doesNotMatch(develop, /DEVTEAM_ANALYTICS_PRODUCTION_ENABLED|analytics-production-switch/);
  assert.equal(envAssignment(stepUsing(develop, 'require-analytics'), 'environment'), undefined, 'it reports the develop environment');
});
