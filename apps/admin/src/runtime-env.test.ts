import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runtimeEnv } from './runtime-env.ts';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';

const INJECTED = {
  DEVTEAM_ANALYTICS_INGEST_KEY: 'dtp_browser-ingest-key',
  DEVTEAM_ANALYTICS_HOST: 'https://ingest.example.test',
  DEVTEAM_RELEASE_VERSION: 'v1.4.0',
  DEVTEAM_COMMIT_SHA: COMMIT,
  DEVTEAM_FLAGS_HOST: 'https://flags.example.test',
  SUPABASE_URL: 'https://project.supabase.example.test',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_example',
};

test('the panel runs with the values the agent injected into its page', () => {
  assert.deepEqual(runtimeEnv(INJECTED), {
    analyticsIngestKey: 'dtp_browser-ingest-key',
    analyticsHost: 'https://ingest.example.test',
    releaseVersion: 'v1.4.0',
    commitSha: COMMIT,
    flagsHost: 'https://flags.example.test',
    supabaseUrl: 'https://project.supabase.example.test',
    supabasePublishableKey: 'sb_publishable_example',
  });
});

test('with no release version the release is named by the commit\'s first 7 characters', () => {
  const env = runtimeEnv({ ...INJECTED, DEVTEAM_RELEASE_VERSION: '' });
  assert.equal(env.releaseVersion, '0123456');
  assert.equal(env.commitSha, COMMIT);
});

test('a page the agent did not serve, or an empty or malformed value, leaves every value empty', () => {
  const empty = {
    analyticsIngestKey: '',
    analyticsHost: '',
    releaseVersion: '',
    commitSha: '',
    flagsHost: '',
    supabaseUrl: '',
    supabasePublishableKey: '',
  };
  assert.deepEqual(runtimeEnv(undefined), empty);
  assert.deepEqual(runtimeEnv(null), empty);
  assert.deepEqual(runtimeEnv('not an object'), empty);
  assert.deepEqual(
    runtimeEnv({
      DEVTEAM_ANALYTICS_INGEST_KEY: '  ',
      DEVTEAM_ANALYTICS_HOST: 42,
      DEVTEAM_RELEASE_VERSION: null,
      DEVTEAM_COMMIT_SHA: '',
      DEVTEAM_FLAGS_HOST: { host: 'x' },
      SUPABASE_URL: 7,
      SUPABASE_PUBLISHABLE_KEY: ' ',
    }),
    empty,
  );
});
