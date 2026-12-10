import { test } from 'node:test';
import assert from 'node:assert/strict';

import { feedbackControlOption, releaseOption } from './analytics-options.ts';
import { readWorkflow, workflowEnv } from './workflow-source.ts';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';

test('a build given no release values creates the client without a release', () => {
  assert.equal(releaseOption({}), undefined);
  assert.equal(releaseOption({ version: '', commit: '' }), undefined);
  assert.equal(releaseOption({ version: '   ' }), undefined);
});

test('the release names only the values the build was given', () => {
  assert.deepEqual(releaseOption({ version: 'v0.24.0-3-gabc1234', commit: '' }), { version: 'v0.24.0-3-gabc1234' });
  assert.deepEqual(releaseOption({ commit: COMMIT }), { commit: COMMIT });
});

test('the release values are trimmed', () => {
  assert.deepEqual(releaseOption({ version: ' v0.24.0 ', commit: ` ${COMMIT} ` }), {
    version: 'v0.24.0',
    commit: COMMIT,
  });
});

test('feedback control is off when the build has no flags host', () => {
  assert.equal(feedbackControlOption(undefined), undefined);
  assert.equal(feedbackControlOption(''), undefined);
  assert.equal(feedbackControlOption('   '), undefined);
});

test('feedback control follows the flags host the build was given', () => {
  assert.deepEqual(feedbackControlOption('https://flags.example.test'), { host: 'https://flags.example.test' });
  assert.deepEqual(feedbackControlOption(' https://flags.example.test '), { host: 'https://flags.example.test' });
});

// The admin deploys that hand these options their values.

test('the admin develop deploy names the release it builds', () => {
  const develop = readWorkflow('deploy-admin-develop.yml');
  assert.match(develop, /^\s*uses: \.\/\.github\/actions\/release-values\s*$/m);
  assert.equal(workflowEnv('deploy-admin-develop.yml', 'VITE_DEVTEAM_RELEASE_VERSION'), '${{ env.DEVTEAM_RELEASE_VERSION }}');
  assert.equal(workflowEnv('deploy-admin-develop.yml', 'VITE_DEVTEAM_COMMIT_SHA'), '${{ env.DEVTEAM_COMMIT_SHA }}');
  assert.ok(
    develop.indexOf('./.github/actions/release-values') < develop.indexOf('pnpm --filter @hulaki/admin build'),
    'the release has to be named before the build reads it',
  );
});

test('the admin develop deploy reads the feedback audience from the flags host', () => {
  assert.equal(workflowEnv('deploy-admin-develop.yml', 'VITE_DEVTEAM_FLAGS_HOST'), '${{ vars.DEVTEAM_FLAGS_HOST }}');
});

test('the admin develop deploy refuses to build without the analytics key or host', () => {
  const develop = readWorkflow('deploy-admin-develop.yml');
  assert.match(develop, /^\s*uses: \.\/\.github\/actions\/require-analytics\s*$/m);
  assert.equal(workflowEnv('deploy-admin-develop.yml', 'ingest-key'), '${{ secrets.DEVTEAM_ANALYTICS_INGEST_KEY }}');
  assert.equal(workflowEnv('deploy-admin-develop.yml', 'host'), '${{ vars.DEVTEAM_ANALYTICS_HOST }}');
  assert.ok(
    develop.indexOf('./.github/actions/require-analytics') < develop.indexOf('pnpm --filter @hulaki/admin build'),
    'the guard has to run before the build',
  );
});

test('the admin production deploy keeps analytics off, with no guard and no release', () => {
  assert.equal(workflowEnv('deploy-admin-production.yml', 'VITE_DEVTEAM_ANALYTICS_INGEST_KEY'), "''");
  assert.equal(workflowEnv('deploy-admin-production.yml', 'VITE_DEVTEAM_ANALYTICS_HOST'), "''");
  assert.doesNotMatch(readWorkflow('deploy-admin-production.yml'), /require-analytics|release-values/);
});
