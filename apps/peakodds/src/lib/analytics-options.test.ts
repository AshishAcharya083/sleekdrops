import { test } from 'node:test';
import assert from 'node:assert/strict';

import { feedbackControlOption, releaseOption } from './analytics-options.ts';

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
