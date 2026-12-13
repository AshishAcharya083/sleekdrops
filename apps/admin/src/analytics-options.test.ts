import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { feedbackControlOption, releaseOption } from './analytics-options.ts';
import { readSource } from './source-test.ts';
import { workflowEnv } from './workflow-source.ts';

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

// The panel the agent serves is the one the Dockerfile builds, and nothing in
// that build or any workflow hands it deploy values: the agent writes them into
// the page at request time (runtime-env.ts).

const dockerfile = readSource('../../../Dockerfile');

test('the panel the agent serves is the one the Dockerfile builds', () => {
  assert.match(dockerfile, /^RUN pnpm --filter @hulaki\/admin build$/m);
  assert.match(dockerfile, /^COPY --from=admin \/app\/apps\/admin\/dist apps\/admin\/dist$/m);
});

test('no build of the panel is handed analytics or release values', () => {
  assert.doesNotMatch(dockerfile, /VITE_DEVTEAM_/);
  const workflows = readdirSync(fileURLToPath(new URL('../../../.github/workflows/', import.meta.url))).filter((name) =>
    /\.ya?ml$/.test(name),
  );
  assert.ok(workflows.includes('pr-checks.yml'), 'found no workflows to check');
  for (const name of workflows) {
    assert.equal(workflowEnv(name, 'VITE_DEVTEAM_ANALYTICS_INGEST_KEY'), undefined, `${name} hands a panel build the ingest key`);
    assert.equal(workflowEnv(name, 'VITE_DEVTEAM_ANALYTICS_HOST'), undefined, `${name} hands a panel build the ingest host`);
  }
});
