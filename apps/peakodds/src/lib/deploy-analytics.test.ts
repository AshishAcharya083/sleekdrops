// The analytics wiring of the two PeakOdds deploys: the develop deploy reports
// to the Development environment with release values and a guard, and the
// live deploy reports to the Production environment only behind the Hera
// production switch, with both once it is on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envAssignment, readWorkflow, workflowEnv } from './workflow-source.ts';

const DEVELOP = 'deploy-peakodds-develop.yml';
const LIVE = 'deploy-peakodds.yml';
const READY = "if: steps.config.outputs.ready == 'true'";
const BUILD = 'run: pnpm --filter @hulaki/peakodds build';

/** The text of the step in `workflow` that uses the composite action `action`. */
function stepUsing(workflow: string, action: string): string {
  const step = workflow.split(/^\s*- name: /m).find((text) => text.includes(`uses: ./.github/actions/${action}\n`));
  assert.ok(step, `no step uses ./.github/actions/${action}`);
  return step;
}

test('the develop deploy builds with the Development analytics key, host and flags host', () => {
  assert.equal(workflowEnv(DEVELOP, 'PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY'), '${{ secrets.DEVTEAM_ANALYTICS_INGEST_KEY }}');
  assert.equal(workflowEnv(DEVELOP, 'PUBLIC_DEVTEAM_ANALYTICS_HOST'), '${{ vars.DEVTEAM_ANALYTICS_HOST }}');
  assert.equal(workflowEnv(DEVELOP, 'PUBLIC_DEVTEAM_FLAGS_HOST'), '${{ vars.DEVTEAM_FLAGS_HOST }}');
  assert.doesNotMatch(readWorkflow(DEVELOP), /PEAKODDS_DEVTEAM_ANALYTICS_INGEST_KEY/);
});

test('the develop deploy names the release before it builds, once the deploy is configured', () => {
  const develop = readWorkflow(DEVELOP);
  const release = stepUsing(develop, 'release-values');
  assert.ok(release.includes(READY), 'the release is named only once the deploy is configured');
  assert.equal(envAssignment(release, 'environment'), 'dev');
  assert.equal(workflowEnv(DEVELOP, 'PUBLIC_DEVTEAM_RELEASE_VERSION'), '${{ env.DEVTEAM_RELEASE_VERSION }}');
  assert.equal(workflowEnv(DEVELOP, 'PUBLIC_DEVTEAM_COMMIT_SHA'), '${{ env.DEVTEAM_COMMIT_SHA }}');
  assert.ok(develop.indexOf(release) < develop.indexOf(BUILD), 'the release has to be named before the build reads it');
});

test('the develop deploy refuses to build without the analytics key, host or flags host, once it is configured', () => {
  const develop = readWorkflow(DEVELOP);
  const guard = stepUsing(develop, 'require-analytics');
  assert.ok(guard.includes(READY), 'an unconfigured deploy stops green without the analytics check');
  assert.equal(workflowEnv(DEVELOP, 'ingest-key'), '${{ secrets.DEVTEAM_ANALYTICS_INGEST_KEY }}');
  assert.equal(workflowEnv(DEVELOP, 'host'), '${{ vars.DEVTEAM_ANALYTICS_HOST }}');
  assert.equal(workflowEnv(DEVELOP, 'flags-host'), '${{ vars.DEVTEAM_FLAGS_HOST }}');
  assert.equal(workflowEnv(DEVELOP, 'require-flags-host'), "'true'");
  assert.ok(develop.indexOf(guard) < develop.indexOf(BUILD), 'the guard has to run before the build');
});

const SWITCH_ON = "steps.hera.outputs.enabled == 'true'";

test('the live deploy runs in the production environment and reads the Hera switch from it, once configured', () => {
  const live = readWorkflow(LIVE);
  assert.match(live, /^ {4}environment:\n {6}name: production$/m);
  const reader = stepUsing(live, 'analytics-production-switch');
  assert.match(reader, /^ {8}id: hera$/m);
  assert.ok(reader.includes(READY), 'an unconfigured deploy stops before the switch is read');
  assert.equal(envAssignment(reader, 'switch'), '${{ vars.DEVTEAM_ANALYTICS_PRODUCTION_ENABLED }}');
  assert.equal(envAssignment(reader, 'site'), 'PunterGang');
  assert.ok(live.indexOf(reader) < live.indexOf(BUILD), 'the switch has to be read before the build');
});

test('the live build gets the Production key and host only while the switch is on, and never a flags host', () => {
  const live = readWorkflow(LIVE);
  assert.equal(
    workflowEnv(LIVE, 'PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY'),
    `\${{ ${SWITCH_ON} && secrets.DEVTEAM_ANALYTICS_INGEST_KEY || '' }}`,
  );
  assert.equal(workflowEnv(LIVE, 'PUBLIC_DEVTEAM_ANALYTICS_HOST'), `\${{ ${SWITCH_ON} && vars.DEVTEAM_ANALYTICS_HOST || '' }}`);
  assert.equal(workflowEnv(LIVE, 'PUBLIC_DEVTEAM_FLAGS_HOST'), undefined, 'the feedback control stays off in production');
  assert.doesNotMatch(live, /PEAKODDS_DEVTEAM_ANALYTICS_INGEST_KEY/, 'the old repository-level key is gone');
  const jobEnv = live.slice(live.indexOf('    env:\n'), live.indexOf('    steps:\n'));
  assert.doesNotMatch(jobEnv, /DEVTEAM/, 'no analytics value is set for the whole job, outside the switch');
});

test('with the switch on the live deploy names the release and requires the Production values before it builds', () => {
  const live = readWorkflow(LIVE);
  const release = stepUsing(live, 'release-values');
  assert.ok(release.includes(`if: steps.config.outputs.ready == 'true' && ${SWITCH_ON}`));
  assert.equal(envAssignment(release, 'environment'), 'production');
  const guard = stepUsing(live, 'require-analytics');
  assert.ok(guard.includes(`if: steps.config.outputs.ready == 'true' && ${SWITCH_ON}`));
  assert.equal(envAssignment(guard, 'ingest-key'), '${{ secrets.DEVTEAM_ANALYTICS_INGEST_KEY }}');
  assert.equal(envAssignment(guard, 'host'), '${{ vars.DEVTEAM_ANALYTICS_HOST }}');
  assert.equal(envAssignment(guard, 'environment'), 'production');
  assert.equal(workflowEnv(LIVE, 'PUBLIC_DEVTEAM_RELEASE_VERSION'), '${{ env.DEVTEAM_RELEASE_VERSION }}');
  assert.equal(workflowEnv(LIVE, 'PUBLIC_DEVTEAM_COMMIT_SHA'), '${{ env.DEVTEAM_COMMIT_SHA }}');
  assert.ok(live.indexOf(release) < live.indexOf(BUILD), 'the release has to be named before the build reads it');
  assert.ok(live.indexOf(guard) < live.indexOf(BUILD), 'the guard has to run before the build');
});

test('the develop deploy keeps the Development values and never reads the production switch', () => {
  const develop = readWorkflow(DEVELOP);
  assert.doesNotMatch(develop, /DEVTEAM_ANALYTICS_PRODUCTION_ENABLED|analytics-production-switch/);
  assert.match(develop, /^ {4}environment:\n {6}name: develop$/m);
});

test('the live measurement ID never goes into a develop build', () => {
  assert.equal(workflowEnv(LIVE, 'PUBLIC_GA4_ID'), '${{ vars.PUNTERGANG_GA4_ID }}');
  assert.equal(workflowEnv(DEVELOP, 'PUBLIC_GA4_ID'), undefined);
});
