import { test } from 'node:test';
import assert from 'node:assert/strict';

import { APP_SOURCE } from './analytics.ts';
import {
  FUNCTION_ANALYTICS_MARKER,
  functionAnalyticsConfig,
  functionAnalyticsModule,
} from './function-analytics-config.ts';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';

const DEVELOP_BUILD = {
  PUBLIC_SITE_ENV: 'preview',
  PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: ' dtp_develop ',
  PUBLIC_DEVTEAM_ANALYTICS_HOST: ' https://ingest.test ',
  PUBLIC_DEVTEAM_RELEASE_VERSION: 'v1.4.0-2-gabc1234',
  PUBLIC_DEVTEAM_COMMIT_SHA: COMMIT,
};

/** The generated module's export, loaded the way the Functions bundle loads it. */
async function load(source: string): Promise<unknown> {
  const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  return module.analyticsConfig;
}

test('a preview build with an ingest key gives the Functions its key, host and release', () => {
  assert.deepEqual(functionAnalyticsConfig(DEVELOP_BUILD), {
    key: 'dtp_develop',
    host: 'https://ingest.test',
    release: { version: 'v1.4.0-2-gabc1234', commit: COMMIT },
    appSource: APP_SOURCE,
  });
});

test('a production build gives an empty key and host whatever it is handed', () => {
  assert.deepEqual(
    functionAnalyticsConfig({
      ...DEVELOP_BUILD,
      PUBLIC_SITE_ENV: 'production',
      PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: 'dtp_must_not_ship',
    }),
    { key: '', host: '', release: { version: 'v1.4.0-2-gabc1234', commit: COMMIT }, appSource: APP_SOURCE },
  );
});

test('a build with no ingest key gives an empty key and host', () => {
  assert.deepEqual(functionAnalyticsConfig({ ...DEVELOP_BUILD, PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY: '' }), {
    key: '',
    host: '',
    release: { version: 'v1.4.0-2-gabc1234', commit: COMMIT },
    appSource: APP_SOURCE,
  });
});

test('empty release values are left out rather than written as empty strings', () => {
  assert.deepEqual(
    functionAnalyticsConfig({ ...DEVELOP_BUILD, PUBLIC_DEVTEAM_RELEASE_VERSION: '', PUBLIC_DEVTEAM_COMMIT_SHA: ' ' }),
    { key: 'dtp_develop', host: 'https://ingest.test', appSource: APP_SOURCE },
  );
  assert.deepEqual(functionAnalyticsConfig({ ...DEVELOP_BUILD, PUBLIC_DEVTEAM_RELEASE_VERSION: '' }).release, {
    commit: COMMIT,
  });
});

test('the generated module carries the marker and exports the resolved config', async () => {
  const generated = functionAnalyticsModule(DEVELOP_BUILD);

  assert.equal(generated.source.split('\n')[0], FUNCTION_ANALYTICS_MARKER);
  assert.equal(generated.sending, true);
  assert.deepEqual(await load(generated.source), functionAnalyticsConfig(DEVELOP_BUILD));
});

test('an unconfigured build still writes a loadable module that sends nothing', async () => {
  const generated = functionAnalyticsModule({});

  assert.equal(generated.sending, false);
  assert.deepEqual(await load(generated.source), { key: '', host: '', appSource: APP_SOURCE });
});

test('a previous build’s module is replaced', () => {
  const previous = functionAnalyticsModule({ PUBLIC_SITE_ENV: 'production' }).source;

  assert.equal(functionAnalyticsModule(DEVELOP_BUILD, previous).sending, true);
});

test('a hand-placed module is never replaced', () => {
  assert.throws(
    () =>
      functionAnalyticsModule(
        DEVELOP_BUILD,
        "export const analyticsConfig = { key: 'dtp_local', host: 'http://localhost:6080' };\n",
      ),
    /functions\/_data\/analytics-config\.mjs was not written by scripts\/generate-function-analytics\.mjs/,
  );
});

test('a production build gives the Functions no key even with the Hera production switch on', () => {
  // The /go Function runs on the server, where the visitor's consent cannot be
  // read, so turning Hera on in production must not turn it on there.
  const production = {
    ...DEVELOP_BUILD,
    PUBLIC_SITE_ENV: 'production',
    PUBLIC_DEVTEAM_ANALYTICS_PRODUCTION_ENABLED: 'true',
  };
  assert.deepEqual(functionAnalyticsConfig(production), {
    key: '',
    host: '',
    release: { version: 'v1.4.0-2-gabc1234', commit: COMMIT },
    appSource: APP_SOURCE,
  });
  assert.equal(functionAnalyticsModule(production).sending, false);
});
