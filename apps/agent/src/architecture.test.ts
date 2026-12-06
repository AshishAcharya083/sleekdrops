// Machine checks for the agent's project rules. Each check walks the agent's
// source with sourceFiles and is paired with a test proving it catches a
// known-bad example, so a check that silently matches nothing cannot pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ciFilePaths, readRepoFile, repoFilePaths, repoFolders } from './lib/workflowSource.js';

const SOURCE_ROOT = dirname(fileURLToPath(import.meta.url));
const SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.js', '.mjs']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist']);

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

/** Every source file, tests included, as paths relative to src/, with their text. */
async function agentSources(): Promise<Array<{ path: string; source: string }>> {
  const files = await sourceFiles(SOURCE_ROOT);
  return Promise.all(
    files.map(async (file) => ({
      path: relative(SOURCE_ROOT, file).split('\\').join('/'),
      source: await readFile(file, 'utf8'),
    })),
  );
}

/** Non-test source files, as paths relative to src/, with their text. */
async function productionSources(): Promise<Array<{ path: string; source: string }>> {
  return (await agentSources()).filter(({ path }) => !/\.test\.[cm]?[jt]s$/.test(path));
}

// [agent.hero-object-names] ---------------------------------------------------

const HERO_NAMING_MODULE = 'tools/heroImages.ts';

/**
 * A quoted or template string that reaches a `heroes/` path segment before it
 * closes. Quoted strings end at the line; a template may span lines.
 */
const HERO_PATH_LITERAL =
  /'(?:[^'\\\n]|\\.)*?(?<![\w-])heroes\/|"(?:[^"\\\n]|\\.)*?(?<![\w-])heroes\/|`(?:[^`\\]|\\.)*?(?<![\w-])heroes\//g;

function heroPathLiterals(source: string): string[] {
  return [...source.matchAll(HERO_PATH_LITERAL)].map((match) => match[0]);
}

test('only the hero naming module writes a heroes/ object path', async () => {
  const sources = await productionSources();
  assert.ok(sources.some(({ path }) => path === HERO_NAMING_MODULE), 'found no hero naming module to exempt');

  const offenders = sources
    .filter(({ path }) => path !== HERO_NAMING_MODULE)
    .flatMap(({ path, source }) =>
      heroPathLiterals(source).map(
        (literal) =>
          `[agent.hero-object-names] ${path} writes ${JSON.stringify(literal)} - build hero object names with the functions in ${HERO_NAMING_MODULE}`,
      ),
    );
  assert.deepEqual(offenders, []);
});

test('a heroes/ path literal is caught however it is quoted', () => {
  const caught = heroPathLiterals(
    [
      'const a = `heroes/${slug}.${ext}`;',
      "const b = 'heroes/uploads/' + name;",
      'const c = "heroes/" + slug;',
      'const d = `${base}/heroes/${slug}.png`;',
      "const e = `${flag ? 'a' : 'b'}heroes/x`;",
      'const f = `',
      '  heroes/${slug}`;',
    ].join('\n'),
  );
  assert.equal(caught.length, 6);

  assert.deepEqual(
    heroPathLiterals(
      [
        '// Old heroes/<slug>.jpg URLs keep loading.',
        "const g = `social/${slug}.png`;",
        "const h = 'superheroes/list';",
        "const i = 'heroes';",
      ].join('\n'),
    ),
    [],
  );
});

// [agent.telemetry] -----------------------------------------------------------

/** The telemetry modules, and the logger's bridge to the OpenTelemetry logs pipeline. */
const TELEMETRY_MODULE = /^lib\/telemetry[^/]*\.ts$/;
const LOG_BRIDGE = 'lib/log.ts';
const OTEL_SCOPE = '@opentelemetry';
/** A static or dynamic import, a side-effect import or a require of an @opentelemetry package. */
const OTEL_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"`]@opentelemetry\/[^'"`]*/g;

function telemetryImports({ path, source }: RepoFile): string[] {
  if (TELEMETRY_MODULE.test(path) || path === LOG_BRIDGE) return [];
  return [...source.matchAll(OTEL_IMPORT)].map(
    (match) =>
      `[agent.telemetry] ${path} imports ${match[0].replace(/^.*?['"`]/, '')}` +
      ' - start, configure and use OpenTelemetry only through lib/telemetry.ts (withJobSpan for background work)',
  );
}

test('only the telemetry modules and the logger bridge import an @opentelemetry package', async () => {
  const sources = await agentSources();
  assert.ok(sources.some(({ path }) => path === 'lib/telemetry.ts'), 'found no telemetry module to exempt');
  assert.ok(sources.some(({ path }) => path.endsWith('.test.ts')), 'found no test files to check');

  assert.deepEqual(sources.flatMap(telemetryImports), []);
});

test('an @opentelemetry import is caught however it is written, outside the telemetry modules', () => {
  const imports = [
    `import { trace } from '${OTEL_SCOPE}/api';`,
    `import type { Span } from "${OTEL_SCOPE}/api";`,
    `const sdk = await import('${OTEL_SCOPE}/sdk-node');`,
    `import '${OTEL_SCOPE}/instrumentation-pg';`,
    `export { context } from '${OTEL_SCOPE}/api';`,
    `const { NodeSDK } = require('${OTEL_SCOPE}/sdk-node');`,
  ].join('\n');
  const caught = telemetryImports({ path: 'pipeline/runner.ts', source: imports });
  assert.equal(caught.length, 6);
  assert.equal(
    caught[0],
    `[agent.telemetry] pipeline/runner.ts imports ${OTEL_SCOPE}/api` +
      ' - start, configure and use OpenTelemetry only through lib/telemetry.ts (withJobSpan for background work)',
  );
  assert.equal(telemetryImports({ path: 'distribution/worker.test.ts', source: imports }).length, 6);

  for (const exempt of ['lib/telemetry.ts', 'lib/telemetryTesting.ts', 'lib/log.ts']) {
    assert.deepEqual(telemetryImports({ path: exempt, source: imports }), [], exempt);
  }
  assert.deepEqual(
    telemetryImports({
      path: 'pipeline/runner.ts',
      source: `import { withJobSpan } from '../lib/telemetry.js';\n// spans come from ${OTEL_SCOPE} packages`,
    }),
    [],
  );
});

// [naming.workspace-packages] ------------------------------------------------

const ROOT_PACKAGE = 'package.json';
const RETIRED_SCOPE = '@sleekdrops/';
/** Files outside CI that run or filter workspace packages by name. */
const TOOLING_FILES = [ROOT_PACKAGE, 'Dockerfile', 'up.sh', '.claude/launch.json'];

interface RepoFile {
  path: string;
  source: string;
}

function expectedPackageName(manifestPath: string): string {
  if (manifestPath === ROOT_PACKAGE) return 'hulaki';
  const folder = /^apps\/([^/]+)\/package\.json$/.exec(manifestPath)?.[1];
  if (folder === undefined) throw new Error(`[naming.workspace-packages] ${manifestPath} is not a workspace manifest`);
  return `@hulaki/${folder}`;
}

function packageNameProblems({ path, source }: RepoFile): string[] {
  const name: unknown = JSON.parse(source).name;
  const expected = expectedPackageName(path);
  if (name === expected) return [];
  return [`[naming.workspace-packages] ${path} is named ${JSON.stringify(name)} - name it ${expected}`];
}

function retiredScopeLines({ path, source }: RepoFile): string[] {
  return source
    .split('\n')
    .flatMap((line, index) =>
      line.includes(RETIRED_SCOPE)
        ? [
            `[naming.workspace-packages] ${path}:${index + 1} names ${RETIRED_SCOPE} in "${line.trim()}"` +
              ' - use the @hulaki/ package name',
          ]
        : [],
    );
}

function workspaceManifests(): RepoFile[] {
  const appManifests = repoFolders('apps').map((app) => `apps/${app}/package.json`);
  return [ROOT_PACKAGE, ...appManifests].flatMap((path) => {
    try {
      return [{ path, source: readRepoFile(path) }];
    } catch (error) {
      // A folder under apps/ with no manifest is not a workspace package.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    }
  });
}

test('the root project is named hulaki and each app is named @hulaki/<its folder>', () => {
  const manifests = workspaceManifests();
  assert.ok(manifests.some(({ path }) => path.startsWith('apps/')), '[naming.workspace-packages] found no app manifests to check');

  assert.deepEqual(manifests.flatMap(packageNameProblems), []);
});

test('no script, workflow, Docker build or launch config names an @sleekdrops/ package', () => {
  const paths = [...TOOLING_FILES, ...ciFilePaths()];
  assert.ok(paths.includes('.github/workflows/pr-checks.yml'), '[naming.workspace-packages] found no workflows to check');
  const files = paths.map((path) => ({ path, source: readRepoFile(path) }));

  assert.deepEqual(files.flatMap(retiredScopeLines), []);
});

test('an old package name, a name unlike its folder and an @sleekdrops/ filter are all caught', () => {
  assert.deepEqual(
    [
      { path: 'package.json', source: '{ "name": "sleekdrops-monorepo" }' },
      { path: 'apps/peakodds/package.json', source: '{ "name": "@sleekdrops/peakodds" }' },
      { path: 'apps/example/package.json', source: '{ "name": "@hulaki/site" }' },
      { path: 'apps/admin/package.json', source: '{ "private": true }' },
      { path: 'apps/agent/package.json', source: '{ "name": "@hulaki/agent" }' },
    ].flatMap(packageNameProblems),
    [
      '[naming.workspace-packages] package.json is named "sleekdrops-monorepo" - name it hulaki',
      '[naming.workspace-packages] apps/peakodds/package.json is named "@sleekdrops/peakodds" - name it @hulaki/peakodds',
      '[naming.workspace-packages] apps/example/package.json is named "@hulaki/site" - name it @hulaki/example',
      '[naming.workspace-packages] apps/admin/package.json is named undefined - name it @hulaki/admin',
    ],
  );

  const workflow = [
    '      - name: Build',
    '        run: pnpm --filter @sleekdrops/peakodds build',
    '          project-name: sleekdrops-admin',
    '        run: pnpm --filter @hulaki/agent build',
    '          AMAZON_TAG: sleekdrops-20',
  ].join('\n');
  assert.deepEqual(retiredScopeLines({ path: '.github/workflows/deploy-peakodds.yml', source: workflow }), [
    '[naming.workspace-packages] .github/workflows/deploy-peakodds.yml:2 names @sleekdrops/ in "run: pnpm --filter @sleekdrops/peakodds build" - use the @hulaki/ package name',
  ]);
});

// [repo.site-folders] ---------------------------------------------------------

const GENERIC_SITE_FOLDER = 'apps/web';
const GENERIC_SITE_FOLDER_TEXT = /(?<![\w-])apps\/web(?![\w-])/;
/** This file is left out: its known-bad examples below name the generic folder. */
const SITE_FOLDERS_TEST = 'apps/agent/src/architecture.test.ts';
const ROOT_FILES_NAMING_APP_FOLDERS = new Set([
  ROOT_PACKAGE,
  'pnpm-lock.yaml',
  '.gitignore',
  '.dockerignore',
  'Dockerfile',
  'up.sh',
  '.claude/launch.json',
  'README.md',
]);

function mayNameAppFolders(path: string): boolean {
  if (path === SITE_FOLDERS_TEST) return false;
  return (
    ROOT_FILES_NAMING_APP_FOLDERS.has(path) ||
    path.startsWith('.github/') ||
    path.startsWith('apps/') ||
    path.endsWith('/README.md')
  );
}

function genericSiteFolderFiles(paths: string[]): string[] {
  const inFolder = paths.filter((path) => path.startsWith(`${GENERIC_SITE_FOLDER}/`));
  if (inFolder.length === 0) return [];
  const others = inFolder.length > 1 ? ` and ${inFolder.length - 1} more` : '';
  return [
    `[repo.site-folders] an ${GENERIC_SITE_FOLDER} folder exists (it holds ${inFolder[0]}${others})` +
      ' - keep each site in the folder named after its site id, such as apps/sleekdrops',
  ];
}

function genericSiteFolderLines({ path, source }: RepoFile): string[] {
  return source
    .split('\n')
    .flatMap((line, index) =>
      GENERIC_SITE_FOLDER_TEXT.test(line)
        ? [
            `[repo.site-folders] ${path}:${index + 1} names ${GENERIC_SITE_FOLDER} in "${line.trim()}"` +
              ' - name the site folder, such as apps/sleekdrops',
          ]
        : [],
    );
}

test('no apps/web folder exists and no config, workflow, doc or app file names one', () => {
  const paths = repoFilePaths();
  assert.ok(paths.includes('.github/workflows/pr-checks.yml'), 'found no workflows to check');
  assert.ok(paths.includes('apps/agent/package.json'), 'found no app files to check');
  const files = paths.filter(mayNameAppFolders).map((path) => ({ path, source: readRepoFile(path) }));

  assert.deepEqual([...genericSiteFolderFiles(paths), ...files.flatMap(genericSiteFolderLines)], []);
});

test('an apps/web folder and an apps/web path are caught wherever they appear', () => {
  assert.deepEqual(
    genericSiteFolderFiles(['apps/web/package.json', 'apps/web/src/pages/index.astro', 'apps/webhooks/x.ts']),
    [
      '[repo.site-folders] an apps/web folder exists (it holds apps/web/package.json and 1 more)' +
        ' - keep each site in the folder named after its site id, such as apps/sleekdrops',
    ],
  );
  assert.deepEqual(genericSiteFolderFiles(['apps/sleekdrops/package.json', 'apps/webhooks/x.ts']), []);

  assert.ok(
    ['package.json', 'pnpm-lock.yaml', '.claude/launch.json', '.github/dependabot.yml', 'supabase/README.md'].every(
      mayNameAppFolders,
    ),
  );
  assert.ok(!mayNameAppFolders(SITE_FOLDERS_TEST));

  const workflow = [
    "      - 'apps/web/**'",
    '          workingDirectory: apps/sleekdrops',
    '# Mirrors apps/web.',
    "import { trust } from '../../../apps/webhooks/trust.ts';",
    '          project-name: sleekdrops',
  ].join('\n');
  assert.deepEqual(genericSiteFolderLines({ path: '.github/workflows/deploy-develop.yml', source: workflow }), [
    `[repo.site-folders] .github/workflows/deploy-develop.yml:1 names apps/web in "- 'apps/web/**'" - name the site folder, such as apps/sleekdrops`,
    '[repo.site-folders] .github/workflows/deploy-develop.yml:3 names apps/web in "# Mirrors apps/web." - name the site folder, such as apps/sleekdrops',
  ]);
});
