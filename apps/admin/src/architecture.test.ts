// Machine checks for the admin panel's project rules, each naming its rule.
//
// [admin.runtime-env]: the panel reads its Hera deploy values (analytics key
// and host, release version and commit, feedback host) only through
// runtime-env.ts, which alone reads the window.__DEVTEAM_ENV__ object the
// agent writes into the page. A VITE_DEVTEAM_* build value would be empty on
// every hosted environment, since the panel is built with none.
//
// [repo.analytics-app-source]: every event the panel sends carries app_source
// from the one APP_SOURCE constant in analytics.ts. No module writes the value
// inline or declares its own constant, and no module resets the analytics
// client except through resetKeepingSource, since the SDK's reset() drops the
// label with every other global property.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('.', import.meta.url));
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx']);
const RUNTIME_ENV_MODULE = 'runtime-env.ts';
const BUILD_DEPLOY_VALUE = /\bVITE_DEVTEAM_\w*/;
const INJECTED_ENV = /__DEVTEAM_ENV__/;
const ANALYTICS_MODULE = 'analytics.ts';
const APP_SOURCE_MODULE = 'app-source.ts';
const INLINE_APP_SOURCE = /\bapp_source['"]?\s*:\s*['"`]/;
const APP_SOURCE_DECLARATION = /\bconst APP_SOURCE\b/;
const BARE_RESET = /\.reset\(\s*\)/;

/** The panel's source modules under `directory`, tests left out: they name what they check for. */
async function sourceFiles(directory: string = SRC_ROOT): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      const isSource = SOURCE_EXTENSIONS.has(extname(entry.name)) && !entry.name.endsWith('.test.ts');
      return isSource ? [path] : [];
    }),
  );
  return nested.flat();
}

/** The [admin.runtime-env] breaches in `source`, a module at `path` relative to src. */
function runtimeEnvBreaches(path: string, source: string): string[] {
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    const buildValue = BUILD_DEPLOY_VALUE.exec(line)?.[0];
    return [
      ...(buildValue ? [`[admin.runtime-env] ${at} reads ${buildValue} - read the value through runtimeEnv() in runtime-env.ts`] : []),
      ...(path !== RUNTIME_ENV_MODULE && INJECTED_ENV.test(line)
        ? [`[admin.runtime-env] ${at} reads window.__DEVTEAM_ENV__ - only runtime-env.ts may`]
        : []),
    ];
  });
}

test('deploy values are read only through runtime-env.ts', async () => {
  const files = await sourceFiles();
  assert.ok(files.some((file) => file.endsWith(RUNTIME_ENV_MODULE)), 'found no runtime-env.ts to check around');
  const breaches = (
    await Promise.all(
      files.map(async (file) => runtimeEnvBreaches(relative(SRC_ROOT, file).split('\\').join('/'), await readFile(file, 'utf8'))),
    )
  ).flat();
  assert.deepEqual(breaches, []);
});

test('a build-time deploy value or a stray read of the injected env is caught however it is written', () => {
  const bad = [
    "const key = import.meta.env.VITE_DEVTEAM_ANALYTICS_INGEST_KEY ?? '';",
    'const host = import.meta.env["VITE_DEVTEAM_FLAGS_HOST"];',
    'const env = window.__DEVTEAM_ENV__;',
    "const env = (globalThis as { __DEVTEAM_ENV__?: unknown }).__DEVTEAM_ENV__;",
    "const { DEVTEAM_ANALYTICS_HOST } = window['__DEVTEAM_ENV__'];",
  ];
  for (const line of bad) {
    assert.match(runtimeEnvBreaches('pages/Settings.tsx', line).join('\n'), /^\[admin\.runtime-env\] pages\/Settings\.tsx:1 /, line);
  }
  // runtime-env.ts reads the injected object, and still may not read a build value.
  assert.deepEqual(runtimeEnvBreaches(RUNTIME_ENV_MODULE, bad[2]), []);
  assert.equal(runtimeEnvBreaches(RUNTIME_ENV_MODULE, bad[0]).length, 1);
});

/** The [repo.analytics-app-source] breaches in `source`, a module at `path` relative to src. */
function appSourceBreaches(path: string, source: string): string[] {
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    return [
      ...(INLINE_APP_SOURCE.test(line)
        ? [`[repo.analytics-app-source] ${at} writes app_source inline - the client carries APP_SOURCE from analytics.ts`]
        : []),
      ...(path !== ANALYTICS_MODULE && APP_SOURCE_DECLARATION.test(line)
        ? [`[repo.analytics-app-source] ${at} declares APP_SOURCE - only analytics.ts may`]
        : []),
      ...(path !== APP_SOURCE_MODULE && BARE_RESET.test(line)
        ? [`[repo.analytics-app-source] ${at} resets the analytics client - use resetKeepingSource so app_source survives`]
        : []),
    ];
  });
}

test('every event carries app_source from the one APP_SOURCE constant', async () => {
  const files = await sourceFiles();
  const analytics = files.find((file) => relative(SRC_ROOT, file) === ANALYTICS_MODULE);
  assert.ok(analytics, 'found no analytics.ts to check');
  const analyticsSource = await readFile(analytics, 'utf8');
  assert.match(
    analyticsSource,
    /^export const APP_SOURCE = 'admin';$/m,
    '[repo.analytics-app-source] analytics.ts exports APP_SOURCE',
  );
  const created = analyticsSource.indexOf('client = createAnalytics(');
  const labelled = analyticsSource.indexOf('labelWithSource(client, APP_SOURCE);');
  assert.ok(created !== -1 && labelled > created, '[repo.analytics-app-source] analytics.ts labels the client as it creates it');
  assert.equal(
    analyticsSource.slice(created, labelled).match(/\bclient\??\.(track|log|captureError|page|identify)\(/g),
    null,
    '[repo.analytics-app-source] analytics.ts sends nothing between creating the client and labelling it',
  );
  const breaches = (
    await Promise.all(
      files.map(async (file) => appSourceBreaches(relative(SRC_ROOT, file).split('\\').join('/'), await readFile(file, 'utf8'))),
    )
  ).flat();
  assert.deepEqual(breaches, []);
});

test('an inline app_source, a second APP_SOURCE or a bare client reset is caught however it is written', () => {
  const bad = [
    "track(EVENTS.tabViewed, { app_source: 'admin' });",
    'client.setGlobalProperties({ "app_source": `admin` });',
    "const APP_SOURCE = 'admin';",
    'ensureClient()?.reset();',
    'client.reset( );',
  ];
  for (const line of bad) {
    assert.match(appSourceBreaches('pages/Settings.tsx', line).join('\n'), /^\[repo\.analytics-app-source\] pages\/Settings\.tsx:1 /, line);
  }
  // analytics.ts owns the constant and app-source.ts owns the one reset.
  assert.deepEqual(appSourceBreaches(ANALYTICS_MODULE, "export const APP_SOURCE = 'admin';"), []);
  assert.deepEqual(appSourceBreaches(APP_SOURCE_MODULE, 'client.reset();'), []);
  assert.deepEqual(appSourceBreaches(ANALYTICS_MODULE, 'labelWithSource(client, APP_SOURCE);'), []);
});
