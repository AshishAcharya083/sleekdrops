// Machine checks for the admin panel's project rules, each naming its rule.
//
// [admin.runtime-env]: the panel reads its Hera deploy values (analytics key
// and host, release version and commit, feedback host) only through
// runtime-env.ts, which alone reads the window.__DEVTEAM_ENV__ object the
// agent writes into the page. A VITE_DEVTEAM_* build value would be empty on
// every hosted environment, since the panel is built with none.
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
