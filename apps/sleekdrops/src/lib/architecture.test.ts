// The machine checks for this app's project rules, one walker for all of them.
//
// [web.function-telemetry]: a Pages Function sends telemetry only through
// createTelemetry in functions/_lib/analytics.mjs, configured from the
// build-generated functions/_data/analytics-config.mjs. So no other Function
// file speaks the ingest wire format, and no Function reads analytics settings
// from the hosting runtime's env - where a value left in production's settings
// could switch telemetry on.
//
// [repo.analytics-app-source]: every Hera event the site sends carries
// app_source from the one APP_SOURCE constant in src/lib/analytics.ts. No
// module writes the value inline or declares a second constant; the /go
// Function gets it through the generated config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FUNCTIONS_ROOT = join(APP_ROOT, 'functions');
const SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.mjs', '.js', '.astro']);
// functions/_data holds the modules each build generates, which are data, not code.
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.astro', '.content-cache', '.wrangler', '_data']);

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sourceFiles(path);
      return SOURCE_EXTENSIONS.has(extname(entry.name)) ? [path] : [];
    }),
  );
  return nested.flat();
}

/** A path relative to the app root, with forward slashes on every platform. */
function appPath(file: string): string {
  return relative(APP_ROOT, file).split(sep).join('/');
}

const TELEMETRY_SINK = 'functions/_lib/analytics.mjs';
const INGEST_WIRE = /\/v1\/ingest\/|x-devteam-key/i;
const RUNTIME_ANALYTICS_SETTING = /\w*DEVTEAM_ANALYTICS_\w*/;

/**
 * The [web.function-telemetry] breaches in `source`, a file at `file` under
 * functions/: the ingest path or key header outside the sink, and an analytics
 * setting read from the runtime env anywhere.
 */
function functionTelemetryBreaches(file: string, source: string): string[] {
  const path = appPath(file);
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    const setting = RUNTIME_ANALYTICS_SETTING.exec(line)?.[0];
    return [
      ...(path !== TELEMETRY_SINK && INGEST_WIRE.test(line)
        ? [`[web.function-telemetry] ${at} speaks the ingest wire format - send through createTelemetry in ${TELEMETRY_SINK}`]
        : []),
      ...(setting
        ? [`[web.function-telemetry] ${at} reads ${setting} from the runtime - take the settings from functions/_data/analytics-config.mjs`]
        : []),
    ];
  });
}

test('Pages Functions send telemetry only through the one sink and the generated config', async () => {
  const files = await sourceFiles(FUNCTIONS_ROOT);
  assert.ok(files.map(appPath).includes(TELEMETRY_SINK), `found no ${TELEMETRY_SINK} to check against`);
  const breaches = (
    await Promise.all(files.map(async (file) => functionTelemetryBreaches(file, await readFile(file, 'utf8'))))
  ).flat();
  assert.deepEqual(breaches, []);
});

test('a second ingest client or a runtime analytics setting in a Function is caught however it is written', () => {
  const middleware = join(FUNCTIONS_ROOT, '_middleware.js');
  assert.deepEqual(
    functionTelemetryBreaches(
      middleware,
      [
        "await fetch(`${host}/v1/ingest/logs`, { method: 'POST' });",
        "headers: { 'x-devteam-key': key },",
        'const key = context.env.DEVTEAM_ANALYTICS_INGEST_KEY;',
        "const host = env['PUBLIC_DEVTEAM_ANALYTICS_HOST'];",
        "import { analyticsConfig } from './_data/analytics-config.mjs';",
        'return handleCanonicalRequest(context, analyticsConfig);',
      ].join('\n'),
    ),
    [
      '[web.function-telemetry] functions/_middleware.js:1 speaks the ingest wire format - send through createTelemetry in functions/_lib/analytics.mjs',
      '[web.function-telemetry] functions/_middleware.js:2 speaks the ingest wire format - send through createTelemetry in functions/_lib/analytics.mjs',
      '[web.function-telemetry] functions/_middleware.js:3 reads DEVTEAM_ANALYTICS_INGEST_KEY from the runtime - take the settings from functions/_data/analytics-config.mjs',
      '[web.function-telemetry] functions/_middleware.js:4 reads PUBLIC_DEVTEAM_ANALYTICS_HOST from the runtime - take the settings from functions/_data/analytics-config.mjs',
    ],
  );
});

test('the sink may speak the wire format but never read a runtime analytics setting', () => {
  const sink = join(FUNCTIONS_ROOT, '_lib/analytics.mjs');
  assert.deepEqual(
    functionTelemetryBreaches(
      sink,
      ["const LOGS_PATH = '/v1/ingest/logs';", "const key = env?.DEVTEAM_ANALYTICS_INGEST_KEY ?? '';"].join('\n'),
    ),
    [
      '[web.function-telemetry] functions/_lib/analytics.mjs:2 reads DEVTEAM_ANALYTICS_INGEST_KEY from the runtime - take the settings from functions/_data/analytics-config.mjs',
    ],
  );
});

const ANALYTICS_MODULE = 'src/lib/analytics.ts';
const INLINE_APP_SOURCE = /\bapp_source['"]?\s*:\s*['"`]/;
const APP_SOURCE_DECLARATION = /\bconst APP_SOURCE\b/;

/**
 * The [repo.analytics-app-source] breaches in `source`, a file at `file`: an
 * app_source value written inline, and an APP_SOURCE constant declared
 * anywhere but the analytics module. Tests are left out: their payloads are
 * examples, not call sites.
 */
function appSourceBreaches(file: string, source: string): string[] {
  const path = appPath(file);
  if (path.endsWith('.test.ts')) return [];
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    return [
      ...(INLINE_APP_SOURCE.test(line)
        ? [`[repo.analytics-app-source] ${at} writes app_source inline - take APP_SOURCE from ${ANALYTICS_MODULE}`]
        : []),
      ...(path !== ANALYTICS_MODULE && APP_SOURCE_DECLARATION.test(line)
        ? [`[repo.analytics-app-source] ${at} declares APP_SOURCE - only ${ANALYTICS_MODULE} may`]
        : []),
    ];
  });
}

test('every Hera event takes app_source from the one APP_SOURCE constant', async () => {
  const files = await sourceFiles(APP_ROOT);
  assert.ok(files.map(appPath).includes(ANALYTICS_MODULE), `found no ${ANALYTICS_MODULE} to check`);
  assert.match(
    await readFile(join(APP_ROOT, ANALYTICS_MODULE), 'utf8'),
    /^export const APP_SOURCE = 'sleekdrops';$/m,
    `[repo.analytics-app-source] ${ANALYTICS_MODULE} exports APP_SOURCE`,
  );
  const breaches = (await Promise.all(files.map(async (file) => appSourceBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('an inline app_source or a second APP_SOURCE is caught however it is written', () => {
  const chrome = join(APP_ROOT, 'src/scripts/chrome.ts');
  assert.deepEqual(
    appSourceBreaches(
      chrome,
      [
        "track(EVENTS.pageView, { app_source: 'sleekdrops' });",
        'client.setGlobalProperties({ "app_source": `sleekdrops` });',
        "const APP_SOURCE = 'sleekdrops';",
        'client.setGlobalProperties({ app_source: APP_SOURCE });',
      ].join('\n'),
    ),
    [
      '[repo.analytics-app-source] src/scripts/chrome.ts:1 writes app_source inline - take APP_SOURCE from src/lib/analytics.ts',
      '[repo.analytics-app-source] src/scripts/chrome.ts:2 writes app_source inline - take APP_SOURCE from src/lib/analytics.ts',
      '[repo.analytics-app-source] src/scripts/chrome.ts:3 declares APP_SOURCE - only src/lib/analytics.ts may',
    ],
  );
  assert.deepEqual(appSourceBreaches(join(APP_ROOT, 'functions/_lib/analytics.mjs'), "return { app_source: 'sleekdrops' };").length, 1);
  assert.deepEqual(appSourceBreaches(join(APP_ROOT, ANALYTICS_MODULE), "export const APP_SOURCE = 'sleekdrops';"), []);
});
