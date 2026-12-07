// The machine checks for this app's project rules, one walker for all of them.
//
// [web.function-telemetry]: a Pages Function sends telemetry only through
// createTelemetry in functions/_lib/analytics.mjs, configured from the
// build-generated functions/_data/analytics-config.mjs. So no other Function
// file speaks the ingest wire format, and no Function reads analytics settings
// from the hosting runtime's env - where a value left in production's settings
// could switch telemetry on.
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
