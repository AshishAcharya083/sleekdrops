// Machine checks for the agent's project rules. Each check walks the agent's
// source with sourceFiles and is paired with a test proving it catches a
// known-bad example, so a check that silently matches nothing cannot pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ciFilePaths, readRepoFile, repoFolders } from './lib/workflowSource.js';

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

/** Non-test source files, as paths relative to src/, with their text. */
async function productionSources(): Promise<Array<{ path: string; source: string }>> {
  const files = (await sourceFiles(SOURCE_ROOT)).filter((file) => !/\.test\.[cm]?[jt]s$/.test(file));
  return Promise.all(
    files.map(async (file) => ({
      path: relative(SOURCE_ROOT, file).split('\\').join('/'),
      source: await readFile(file, 'utf8'),
    })),
  );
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
  if (folder === undefined) throw new Error(`${manifestPath} is not a workspace manifest`);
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

async function workspaceManifests(): Promise<RepoFile[]> {
  const appManifests = (await repoFolders('apps')).map((app) => `apps/${app}/package.json`);
  const manifests = await Promise.all(
    [ROOT_PACKAGE, ...appManifests].map(async (path) => {
      try {
        return [{ path, source: await readRepoFile(path) }];
      } catch (error) {
        // A folder under apps/ with no manifest is not a workspace package.
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
        throw error;
      }
    }),
  );
  return manifests.flat();
}

test('the root project is named hulaki and each app is named @hulaki/<its folder>', async () => {
  const manifests = await workspaceManifests();
  assert.ok(manifests.some(({ path }) => path.startsWith('apps/')), 'found no app manifests to check');

  assert.deepEqual(manifests.flatMap(packageNameProblems), []);
});

test('no script, workflow, Docker build or launch config names an @sleekdrops/ package', async () => {
  const paths = [...TOOLING_FILES, ...(await ciFilePaths())];
  assert.ok(paths.includes('.github/workflows/pr-checks.yml'), 'found no workflows to check');
  const files = await Promise.all(paths.map(async (path) => ({ path, source: await readRepoFile(path) })));

  assert.deepEqual(files.flatMap(retiredScopeLines), []);
});

test('an old package name, a name unlike its folder and an @sleekdrops/ filter are all caught', () => {
  assert.deepEqual(
    [
      { path: 'package.json', source: '{ "name": "sleekdrops-monorepo" }' },
      { path: 'apps/peakodds/package.json', source: '{ "name": "@sleekdrops/peakodds" }' },
      { path: 'apps/web/package.json', source: '{ "name": "@hulaki/site" }' },
      { path: 'apps/admin/package.json', source: '{ "private": true }' },
      { path: 'apps/agent/package.json', source: '{ "name": "@hulaki/agent" }' },
    ].flatMap(packageNameProblems),
    [
      '[naming.workspace-packages] package.json is named "sleekdrops-monorepo" - name it hulaki',
      '[naming.workspace-packages] apps/peakodds/package.json is named "@sleekdrops/peakodds" - name it @hulaki/peakodds',
      '[naming.workspace-packages] apps/web/package.json is named "@hulaki/site" - name it @hulaki/web',
      '[naming.workspace-packages] apps/admin/package.json is named undefined - name it @hulaki/admin',
    ],
  );

  const workflow = [
    '      - name: Build',
    '        run: pnpm --filter @sleekdrops/peakodds build',
    '          project-name: sleekdrops-admin',
    '        run: pnpm --filter @hulaki/web build',
    '          AMAZON_TAG: sleekdrops-20',
  ].join('\n');
  assert.deepEqual(retiredScopeLines({ path: '.github/workflows/deploy-peakodds.yml', source: workflow }), [
    '[naming.workspace-packages] .github/workflows/deploy-peakodds.yml:2 names @sleekdrops/ in "run: pnpm --filter @sleekdrops/peakodds build" - use the @hulaki/ package name',
  ]);
});
