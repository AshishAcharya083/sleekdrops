import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FUNCTION_ANALYTICS_MARKER,
  functionAnalyticsConfig,
  functionAnalyticsModule,
  type FunctionAnalyticsBuildEnv,
} from './function-analytics-config.ts';

const ANALYTICS_VALUES: FunctionAnalyticsBuildEnv = {
  PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: ' dtp_dev ',
  PUBLIC_DEVTEAM_ANALYTICS_HOST: 'https://ingest.test',
  PUBLIC_DEVTEAM_RELEASE_VERSION: 'v0.35.0',
  PUBLIC_DEVTEAM_COMMIT_SHA: '0123456789abcdef0123456789abcdef01234567',
};

test('a preview build with a key and host gives its Functions that key, host and release', () => {
  assert.deepEqual(functionAnalyticsConfig({ ...ANALYTICS_VALUES, PUBLIC_SITE_ENV: 'preview' }), {
    key: 'dtp_dev',
    host: 'https://ingest.test',
    release: { version: 'v0.35.0', commit: '0123456789abcdef0123456789abcdef01234567' },
  });
});

test('a preview build without a key or host leaves its Functions silent', () => {
  assert.deepEqual(functionAnalyticsConfig({ PUBLIC_SITE_ENV: 'preview' }), { key: '', host: '' });
  assert.deepEqual(
    functionAnalyticsConfig({ ...ANALYTICS_VALUES, PUBLIC_SITE_ENV: 'preview', PUBLIC_DEVTEAM_ANALYTICS_HOST: '  ' }),
    { key: '', host: '' },
  );
});

test('a production build leaves its Functions silent even when handed analytics values', () => {
  assert.deepEqual(functionAnalyticsConfig({ ...ANALYTICS_VALUES, PUBLIC_SITE_ENV: 'production' }), { key: '', host: '' });
  assert.deepEqual(functionAnalyticsModule({ ...ANALYTICS_VALUES, PUBLIC_SITE_ENV: 'production' }).sending, false);
});

test('the generated module starts with its marker and exports the settings', async () => {
  const { source, sending } = functionAnalyticsModule({ ...ANALYTICS_VALUES, PUBLIC_SITE_ENV: 'preview' });

  assert.equal(sending, true);
  assert.equal(source.split('\n')[0], FUNCTION_ANALYTICS_MARKER);
  const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  assert.deepEqual(module.analyticsConfig, functionAnalyticsConfig({ ...ANALYTICS_VALUES, PUBLIC_SITE_ENV: 'preview' }));
  assert.ok(Object.isFrozen(module.analyticsConfig));
});

test('a module the build wrote is replaced, and a file placed by hand stops the build', () => {
  const previous = functionAnalyticsModule({}).source;
  assert.doesNotThrow(() => functionAnalyticsModule({}, previous));
  assert.throws(
    () => functionAnalyticsModule({}, "export const analyticsConfig = { key: 'dtp_by_hand', host: 'https://ingest.test' };\n"),
    /functions\/_data\/analytics-config\.mjs was not written by scripts\/generate-function-analytics\.mjs/,
  );
});
