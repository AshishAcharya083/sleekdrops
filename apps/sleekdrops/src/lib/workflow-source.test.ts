/**
 * The parser behind workflowEnv. Mirrors the other apps' copies: the same
 * literal examples sit in apps/admin/src/workflow-source.test.ts,
 * apps/sleekdrops/src/lib/workflow-source.test.ts and
 * apps/peakodds/src/lib/workflow-source.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envAssignment } from './workflow-source.ts';

const WORKFLOW = [
  'jobs:',
  '  deploy:',
  '    steps:',
  '      - uses: ./.github/actions/require-analytics',
  '        with:',
  '          ingest-key: ${{ secrets.DEVTEAM_ANALYTICS_INGEST_KEY }}',
  '      - run: pnpm build',
  '        env:',
  "          PUBLIC_DEVTEAM_ANALYTICS_KEY: ''",
  '          PUBLIC_DEVTEAM_RELEASE_VERSION:   ${{ env.DEVTEAM_RELEASE_VERSION }}  ',
  '          PUBLIC_DEVTEAM_FLAGS_HOST:',
].join('\n');

test('a step input or env entry reads as written after the colon, trimmed', () => {
  assert.equal(envAssignment(WORKFLOW, 'ingest-key'), '${{ secrets.DEVTEAM_ANALYTICS_INGEST_KEY }}');
  assert.equal(envAssignment(WORKFLOW, 'PUBLIC_DEVTEAM_RELEASE_VERSION'), '${{ env.DEVTEAM_RELEASE_VERSION }}');
  assert.equal(envAssignment(WORKFLOW, 'PUBLIC_DEVTEAM_ANALYTICS_KEY'), "''");
});

test('a key with nothing after the colon reads as empty, and a missing key as undefined', () => {
  assert.equal(envAssignment(WORKFLOW, 'PUBLIC_DEVTEAM_FLAGS_HOST'), '');
  assert.equal(envAssignment(WORKFLOW, 'PUBLIC_DEVTEAM_ANALYTICS_FEEDBACK'), undefined);
});

test('a key is matched whole, never as the end of a longer key', () => {
  assert.equal(envAssignment(WORKFLOW, 'DEVTEAM_ANALYTICS_KEY'), undefined);
});

test('a key assigned twice fails instead of picking one', () => {
  assert.throws(
    () => envAssignment(`${WORKFLOW}\n          PUBLIC_DEVTEAM_ANALYTICS_KEY: abc`, 'PUBLIC_DEVTEAM_ANALYTICS_KEY'),
    /PUBLIC_DEVTEAM_ANALYTICS_KEY is assigned 2 times/,
  );
});
