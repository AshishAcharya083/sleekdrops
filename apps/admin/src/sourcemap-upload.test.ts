/**
 * The admin portal's source maps: built hidden, kept out of the image the
 * agent serves, and uploaded to Test's analytics by
 * .github/workflows/upload-admin-sourcemaps.yml under the release the portal
 * reports, so a portal error's stack maps back to its original lines.
 */
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runtimeEnv } from './runtime-env.ts';
import { readSource } from './source-test.ts';
import { envAssignment, readWorkflow, workflowEnv } from './workflow-source.ts';

const WORKFLOW_NAME = 'upload-admin-sourcemaps.yml';
const workflow = readWorkflow(WORKFLOW_NAME);
const dockerfile = readSource('../../../Dockerfile');
const appSpec = readSource('../../../.devteam/app.yml');
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const TAG = 'v0.37.0';

/** The workflow's text from the step named `name` up to the next step. */
function stepText(name: string): string {
  const start = workflow.indexOf(`- name: ${name}\n`);
  assert.notEqual(start, -1, `${WORKFLOW_NAME} has no step named "${name}"`);
  const next = workflow.indexOf('\n      - name: ', start + 1);
  return workflow.slice(start, next === -1 ? undefined : next);
}

test('the panel builds hidden source maps, which no bundle links to', () => {
  assert.match(readSource('../vite.config.ts'), /^\s*sourcemap: 'hidden',$/m);
});

test('the image deletes every map after the panel is built and before its dist is copied in', () => {
  const build = dockerfile.indexOf('RUN pnpm --filter @hulaki/admin build\n');
  const deletion = dockerfile.indexOf("RUN find apps/admin/dist -name '*.map' -type f -delete\n");
  const runtime = dockerfile.indexOf('FROM workspace AS runtime');
  assert.ok(build !== -1 && deletion > build && deletion < runtime, 'the admin stage builds, then deletes its maps');
});

test('every develop push and release tag uploads its maps from the test environment, since Test deploys both', () => {
  assert.match(workflow, /^on:\n {2}push:\n {4}branches: \[develop\]\n {4}tags: \['v\*'\]\n {2}workflow_dispatch:\n/m);
  assert.doesNotMatch(workflow, /^ {4}paths(?:-ignore)?:/m, 'a paths filter skips releases Test still deploys');
  assert.match(workflow, /^ {4}environment: test$/m);
});

test('the job runs with read-only permissions, one run per ref and commit that no other push cancels, and a time limit', () => {
  assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m);
  // Keyed on the ref too, so a tag run and the develop run of the same commit both upload.
  assert.match(
    workflow,
    /^concurrency:\n {2}group: upload-admin-sourcemaps-\$\{\{ github\.ref \}\}-\$\{\{ github\.sha \}\}\n {2}cancel-in-progress: false\n/m,
  );
  assert.match(workflow, /^ {4}timeout-minutes: \d+$/m);
});

test('a manual run uploads only from develop or a release tag', () => {
  assert.match(workflow, /^ {4}if: github\.ref == 'refs\/heads\/develop' \|\| startsWith\(github\.ref, 'refs\/tags\/v'\)$/m);
});

test('it builds the panel the way the image does, through the shared setup', () => {
  const actions = [...workflow.matchAll(/^\s*(?:- )?uses: (\S+)(.*)$/gm)].map(([, action, rest]) => `${action}${rest}`);
  assert.deepEqual(actions, [
    'actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0',
    './.github/actions/deploy-settings',
    './.github/actions/setup',
    './.github/actions/release-values',
  ]);
  assert.match(stepText('Build the admin panel'), /^ {8}run: pnpm --filter @hulaki\/admin build$/m);
  assert.match(dockerfile, /^RUN pnpm --filter @hulaki\/admin build$/m);
});

/** The release the upload step names for a run with this tag (empty off a tag), by running its own line. */
function uploadedRelease(releaseTag: string): string {
  const line = /^ {10}(release=.*)$/m.exec(stepText('Upload the source maps'))?.[1];
  assert.ok(line, 'the upload step names no release');
  return execFileSync('bash', ['-c', `${line}\nprintf '%s' "$release"`], {
    env: { RELEASE_TAG: releaseTag, COMMIT_SHA: COMMIT },
    encoding: 'utf8',
  });
}

test('the maps are uploaded under the release the portal reports for the commit', () => {
  const upload = stepText('Upload the source maps');
  assert.equal(workflowEnv(WORKFLOW_NAME, 'COMMIT_SHA'), '${{ steps.release.outputs.commit }}');
  // A tag run is named after the tag it was started from, and any other run has no tag.
  assert.equal(workflowEnv(WORKFLOW_NAME, 'RELEASE_TAG'), "${{ github.ref_type == 'tag' && github.ref_name || '' }}");
  // Hera reports a tagged release under its tag, and an untagged develop commit under its first 7 characters.
  assert.equal(uploadedRelease(TAG), runtimeEnv({ DEVTEAM_RELEASE_VERSION: TAG, DEVTEAM_COMMIT_SHA: COMMIT }).releaseVersion);
  assert.equal(uploadedRelease(TAG), TAG);
  assert.equal(uploadedRelease(''), runtimeEnv({ DEVTEAM_COMMIT_SHA: COMMIT }).releaseVersion);
  assert.equal(uploadedRelease(''), COMMIT.slice(0, 7));
  assert.match(upload, /--form-string "release=\$release"/);
  assert.match(upload, /--form-string "commit=\$COMMIT_SHA"/);
  assert.match(upload, /--form-string platform=web/);
  assert.match(upload, /-F "files=@\$map;filename=\$\(basename "\$map"\);type=application\/json"/);
  assert.match(upload, /"\$\{host%\/\}\/v1\/sourcemaps"/);
});

test('the upload key reaches only the configuration check and the upload, on curl standard input', () => {
  const upload = stepText('Upload the source maps');
  for (const step of [stepText('Check the upload is configured'), upload]) {
    assert.equal(envAssignment(step, 'DEVTEAM_ANALYTICS_SOURCEMAP_KEY'), '${{ secrets.DEVTEAM_ANALYTICS_SOURCEMAP_KEY }}');
    assert.equal(envAssignment(step, 'DEVTEAM_ANALYTICS_HOST'), '${{ vars.DEVTEAM_ANALYTICS_HOST }}');
  }
  assert.equal(workflow.match(/secrets\./g)?.length, 2, 'the workflow hands a secret to more than the check and the upload');
  assert.match(upload, /printf 'X-DevTeam-Key: %s\\n' "\$DEVTEAM_ANALYTICS_SOURCEMAP_KEY" \| curl /);
  assert.match(upload, /-H @-/);
  assert.doesNotMatch(appSpec, /DEVTEAM_ANALYTICS_SOURCEMAP_KEY/);
});

test('a missing key or host skips the install, build and upload with a warning, and a failed upload only warns', () => {
  const config = stepText('Check the upload is configured');
  assert.match(config, /^ {8}id: config$/m);
  assert.match(config, /^ {10}required: DEVTEAM_ANALYTICS_SOURCEMAP_KEY DEVTEAM_ANALYTICS_HOST$/m);
  for (const name of ['Set up the workspace', 'Name the release', 'Build the admin panel', 'Upload the source maps']) {
    assert.match(stepText(name), /^ {8}if: steps\.config\.outputs\.ready == 'true'$/m, `"${name}" runs without the key and host`);
  }
  const upload = stepText('Upload the source maps');
  assert.doesNotMatch(upload, /exit [1-9]|::error::/);
  assert.match(upload, /::warning::Hera Analytics source map upload failed: HTTP \$status/);
  assert.match(upload, /::warning::Hera Analytics source map upload failed: no response within/);
  assert.equal(workflowEnv(WORKFLOW_NAME, 'ERROR_BODY_CHARS'), '300');
});

test('the admin stays on Test: no production deploy builds it or reads its values, and its workflow never reads the Hera production switch', () => {
  for (const name of ['deploy-production.yml', 'deploy-peakodds.yml']) {
    assert.doesNotMatch(readWorkflow(name), /@hulaki\/admin|apps\/admin/, `${name} does not build or deploy the admin`);
  }
  const upload = readWorkflow('upload-admin-sourcemaps.yml');
  assert.match(upload, /^ {4}environment: test$/m);
  assert.doesNotMatch(upload, /DEVTEAM_ANALYTICS_PRODUCTION_ENABLED|analytics-production-switch|environment: production/);
});
