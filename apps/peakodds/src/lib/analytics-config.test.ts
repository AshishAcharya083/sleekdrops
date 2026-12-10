import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyticsConfig } from './analytics-config.ts';

test('a build with an ingest key and host reports to that project', () => {
  assert.deepEqual(
    analyticsConfig({ PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: ' dtp_abc ', PUBLIC_DEVTEAM_ANALYTICS_HOST: 'https://ingest.example' }),
    { key: 'dtp_abc', host: 'https://ingest.example' },
  );
});

test('a build missing either value has no analytics', () => {
  assert.equal(analyticsConfig({}), null);
  assert.equal(analyticsConfig({ PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: 'dtp_abc', PUBLIC_DEVTEAM_ANALYTICS_HOST: '' }), null);
  assert.equal(analyticsConfig({ PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: '  ', PUBLIC_DEVTEAM_ANALYTICS_HOST: 'https://ingest.example' }), null);
});

test('a host that is not a URL fails the build rather than sending nowhere', () => {
  assert.throws(
    () => analyticsConfig({ PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: 'dtp_abc', PUBLIC_DEVTEAM_ANALYTICS_HOST: 'ingest.example' }),
    /PUBLIC_DEVTEAM_ANALYTICS_HOST must be an absolute URL/,
  );
});

const CONFIGURED = { PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: 'dtp_abc', PUBLIC_DEVTEAM_ANALYTICS_HOST: 'https://ingest.example' };
const COMMIT = '0123456789abcdef0123456789abcdef01234567';

test('a build given a flags host and release values creates the client with both', () => {
  assert.deepEqual(
    analyticsConfig({
      ...CONFIGURED,
      PUBLIC_DEVTEAM_FLAGS_HOST: ' https://flags.example ',
      PUBLIC_DEVTEAM_RELEASE_VERSION: 'v0.24.0-3-gabc1234',
      PUBLIC_DEVTEAM_COMMIT_SHA: COMMIT,
    }),
    {
      key: 'dtp_abc',
      host: 'https://ingest.example',
      release: { version: 'v0.24.0-3-gabc1234', commit: COMMIT },
      feedbackControl: { host: 'https://flags.example' },
    },
  );
});

test('an empty flags host or release value is left out, and analytics still runs', () => {
  assert.deepEqual(
    analyticsConfig({
      ...CONFIGURED,
      PUBLIC_DEVTEAM_FLAGS_HOST: '',
      PUBLIC_DEVTEAM_RELEASE_VERSION: '',
      PUBLIC_DEVTEAM_COMMIT_SHA: COMMIT,
    }),
    { key: 'dtp_abc', host: 'https://ingest.example', release: { commit: COMMIT } },
  );
  assert.deepEqual(analyticsConfig({ ...CONFIGURED, PUBLIC_DEVTEAM_RELEASE_VERSION: ' ', PUBLIC_DEVTEAM_COMMIT_SHA: '' }), {
    key: 'dtp_abc',
    host: 'https://ingest.example',
  });
});

test('a flags host that is not a URL fails the build, naming the variable', () => {
  assert.throws(
    () => analyticsConfig({ ...CONFIGURED, PUBLIC_DEVTEAM_FLAGS_HOST: 'flags.example' }),
    /PUBLIC_DEVTEAM_FLAGS_HOST must be an absolute URL, such as https:\/\/flags\.example\.com; got 'flags\.example'/,
  );
});
