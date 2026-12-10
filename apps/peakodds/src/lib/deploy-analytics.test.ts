// The analytics wiring of the two PeakOdds deploys: the develop deploy reports
// to the Development environment with release values and a guard, and the
// live deploy keeps its optional analytics with neither.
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

test('the develop deploy runs again when either analytics action changes', () => {
  const develop = readWorkflow(DEVELOP);
  assert.match(develop, /^\s*- '\.github\/actions\/release-values\/\*\*'$/m);
  assert.match(develop, /^\s*- '\.github\/actions\/require-analytics\/\*\*'$/m);
});

test('the live deploy keeps its optional analytics, with no release values and no guard', () => {
  assert.equal(workflowEnv(LIVE, 'PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY'), '${{ vars.PEAKODDS_DEVTEAM_ANALYTICS_INGEST_KEY }}');
  assert.equal(workflowEnv(LIVE, 'PUBLIC_DEVTEAM_ANALYTICS_HOST'), '${{ vars.DEVTEAM_ANALYTICS_HOST }}');
  assert.equal(workflowEnv(LIVE, 'PUBLIC_DEVTEAM_FLAGS_HOST'), undefined);
  assert.doesNotMatch(readWorkflow(LIVE), /require-analytics|release-values|DEVTEAM_RELEASE_VERSION|DEVTEAM_COMMIT_SHA/);
});
