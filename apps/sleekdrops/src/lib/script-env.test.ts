import { test } from 'node:test';
import assert from 'node:assert/strict';

import { scriptEnvFrom } from './script-env.mjs';

test('a value the build environment sets wins over .env', () => {
  const env = scriptEnvFrom({ PUBLIC_SITE_ENV: 'production' }, 'PUBLIC_SITE_ENV=preview\n');
  assert.equal(env.PUBLIC_SITE_ENV, 'production');
});

test('.env fills in what the build environment leaves unset or empty', () => {
  const env = scriptEnvFrom(
    { PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: '', PUBLIC_DEVTEAM_ANALYTICS_HOST: '   ' },
    'PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY=dtp_local\nPUBLIC_DEVTEAM_ANALYTICS_HOST=https://ingest.test\nSITE_URL=http://localhost:4321\n',
  );
  assert.equal(env.PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY, 'dtp_local');
  assert.equal(env.PUBLIC_DEVTEAM_ANALYTICS_HOST, 'https://ingest.test');
  assert.equal(env.SITE_URL, 'http://localhost:4321');
});

test('values are trimmed and an empty one is unset rather than an empty string', () => {
  const env = scriptEnvFrom({ SUPABASE_URL: ' https://project.supabase.co ', PUBLIC_DEVTEAM_COMMIT_SHA: '' }, 'PUBLIC_DEVTEAM_RELEASE_VERSION=\n');
  assert.equal(env.SUPABASE_URL, 'https://project.supabase.co');
  assert.equal(env.PUBLIC_DEVTEAM_COMMIT_SHA, undefined);
  assert.equal(env.PUBLIC_DEVTEAM_RELEASE_VERSION, undefined);
  assert.equal(Object.hasOwn(env, 'PUBLIC_DEVTEAM_COMMIT_SHA'), false);
});

test('.env comments and malformed lines are skipped and surrounding quotes dropped', () => {
  const env = scriptEnvFrom(
    {},
    '# PUBLIC_SITE_ENV=production\r\nnot a pair\r\nSUPABASE_PUBLISHABLE_KEY="sb_publishable_x"\r\nSITE_URL=\'https://sleekdrops.test\'\r\nNOTE="it\'s"\r\n',
  );
  assert.deepEqual(env, {
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
    SITE_URL: 'https://sleekdrops.test',
    NOTE: "it's",
  });
});
