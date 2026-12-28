// Machine checks for the agent's project rules. Each check walks the agent's
// source with sourceFiles and is paired with a test proving it catches a
// known-bad example, so a check that silently matches nothing cannot pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { ciFilePaths, readRepoFile, repoFilePaths, repoFolders } from './lib/workflowSource.js';
import { DEVELOPMENT_BRANCH, PRODUCTION_BRANCH } from './platform/siteBranches.js';
import { graphicTypesOn, type GraphicPlatform } from './content/graphics.js';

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

// [agent.image-conversion] ----------------------------------------------------

const JPEG_MODULE = 'distribution/render/jpeg.ts';

/** An import of sharp, or of a second image library doing its job, however it is written. */
const IMAGE_LIBRARY_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"`](?:sharp|jimp|@jimp\/[^'"`]*|gm|canvas|@napi-rs\/canvas|imagemagick)['"`]/g;

function imageLibraryImports({ path, source }: RepoFile): string[] {
  return [...source.matchAll(IMAGE_LIBRARY_IMPORT)].map(
    (match) =>
      `[agent.image-conversion] ${path} imports ${match[0].replace(/^.*?['"`]/, '').replace(/['"`]$/, '')}` +
      ` - convert or resize images only through toJpeg in ${JPEG_MODULE}`,
  );
}

test('only the JPEG module imports an image library', async () => {
  const sources = await productionSources();
  const wrapper = sources.find(({ path }) => path === JPEG_MODULE);
  assert.ok(wrapper && imageLibraryImports(wrapper).length > 0, `${JPEG_MODULE} no longer imports sharp`);
  assert.deepEqual(sources.filter(({ path }) => path !== JPEG_MODULE).flatMap(imageLibraryImports), []);
});

test('an image library import is caught however it is written, outside the JPEG module', () => {
  const caught = [
    "import sharp from 'sharp';",
    'const { default: sharp } = await import("sharp");',
    "const Jimp = require('jimp');",
    "import { Jimp } from '@jimp/core';",
    'import "sharp";',
  ].flatMap((source) => imageLibraryImports({ path: 'distribution/render/image.ts', source }));
  assert.equal(caught.length, 5);
  assert.equal(
    caught[0],
    `[agent.image-conversion] distribution/render/image.ts imports sharp - convert or resize images only through toJpeg in ${JPEG_MODULE}`,
  );
  assert.deepEqual(
    imageLibraryImports({ path: 'tools/heroImages.ts', source: "// sharp edges\nimport { sharpen } from './sharpen.js';" }),
    [],
  );
});

// [agent.operator-auth] -------------------------------------------------------

const OPERATOR_AUTH_MODULE = 'api/operatorAuth.ts';
/** A route reading the Authorization header itself, however the header is named or read. */
const AUTHORIZATION_HEADER_READ = /\.(?:header|get)\(\s*['"`]authorization['"`]/gi;
/** The shared admin token sign-in replaced, read or compared anywhere in the API. */
const SHARED_ADMIN_TOKEN = /\b(?:ADMIN_TOKEN|adminToken)\b/g;

function operatorAuthBypasses({ path, source }: RepoFile): string[] {
  if (!path.startsWith('api/') || /\.test\.[cm]?[jt]s$/.test(path) || path === OPERATOR_AUTH_MODULE) return [];
  return [
    ...[...source.matchAll(AUTHORIZATION_HEADER_READ)].map(
      () => `[agent.operator-auth] ${path} reads the Authorization header - only ${OPERATOR_AUTH_MODULE} checks a request's sign-in`,
    ),
    ...[...source.matchAll(SHARED_ADMIN_TOKEN)].map(
      (match) => `[agent.operator-auth] ${path} uses ${match[0]} - operators sign in through ${OPERATOR_AUTH_MODULE}, never a shared token`,
    ),
  ];
}

test('only the operator-auth middleware reads a request\'s Authorization header in the admin API', async () => {
  const sources = await productionSources();
  assert.ok(sources.some(({ path }) => path === OPERATOR_AUTH_MODULE), `found no ${OPERATOR_AUTH_MODULE} to exempt`);
  assert.deepEqual(sources.flatMap(operatorAuthBypasses), []);
});

test('an Authorization header read or a shared admin token in an API module is caught however it is written', () => {
  const bypass = [
    "const auth = c.req.header('Authorization') ?? '';",
    'if (c.req.header("authorization") !== expected) return c.json({ error: "no" }, 401);',
    'const raw = c.req.raw.headers.get(`Authorization`);',
    'if (!config.adminToken) return next();',
  ].join('\n');
  assert.deepEqual(operatorAuthBypasses({ path: 'api/server.ts', source: bypass }), [
    `[agent.operator-auth] api/server.ts reads the Authorization header - only ${OPERATOR_AUTH_MODULE} checks a request's sign-in`,
    `[agent.operator-auth] api/server.ts reads the Authorization header - only ${OPERATOR_AUTH_MODULE} checks a request's sign-in`,
    `[agent.operator-auth] api/server.ts reads the Authorization header - only ${OPERATOR_AUTH_MODULE} checks a request's sign-in`,
    `[agent.operator-auth] api/server.ts uses adminToken - operators sign in through ${OPERATOR_AUTH_MODULE}, never a shared token`,
  ]);
  assert.deepEqual(operatorAuthBypasses({ path: OPERATOR_AUTH_MODULE, source: bypass }), []);
  assert.deepEqual(operatorAuthBypasses({ path: 'api/server.test.ts', source: bypass }), []);
  assert.deepEqual(
    operatorAuthBypasses({ path: 'api/server.ts', source: "allowHeaders: ['Content-Type', 'Authorization']," }),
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

// [agent.analytics-events] ----------------------------------------------------

const EVENTS_MODULE = 'lib/productEvents.ts';

/**
 * What only the events module may write: the events ingest path, an event's
 * wire `distinct_id` field, and an import of a Hera Analytics SDK, which would
 * open a second way to post events.
 */
const EVENT_REQUEST_MARKERS: ReadonlyArray<[pattern: RegExp, what: string]> = [
  [/ingest\/events/, 'refers to the events ingest path'],
  [/['"`]?\bdistinct_id['"`]?\s*:/, 'builds an analytics event request'],
  [/['"`]@getdevteam\/analytics[^'"`]*['"`]/, 'imports a Hera Analytics SDK'],
];

function eventRequestsOutsideEventsModule({ path, source }: RepoFile): string[] {
  if (path === EVENTS_MODULE) return [];
  return EVENT_REQUEST_MARKERS.filter(([pattern]) => pattern.test(source)).map(
    ([, what]) =>
      `[agent.analytics-events] ${path} ${what} - send product events only through trackAgentEvent in ${EVENTS_MODULE}`,
  );
}

test('only the events module posts product events to Hera Analytics', async () => {
  const sources = await productionSources();
  assert.ok(sources.some(({ path }) => path === EVENTS_MODULE), 'found no events module to exempt');

  assert.deepEqual(sources.flatMap(eventRequestsOutsideEventsModule), []);
});

test('an events ingest path, an event body or an analytics SDK import outside the events module is caught', () => {
  const offender = (source: string) => eventRequestsOutsideEventsModule({ path: 'pipeline/runner.ts', source });

  assert.deepEqual(offender("await fetch(`${host}/v1/ingest/events`, { method: 'POST' });"), [
    `[agent.analytics-events] pipeline/runner.ts refers to the events ingest path - send product events only through trackAgentEvent in ${EVENTS_MODULE}`,
  ]);
  assert.equal(offender("const EVENTS = '/v1/ingest/events';").length, 1);
  assert.equal(offender("const body = { events: [{ name: 'x', distinct_id: article.id }] };").length, 1);
  assert.equal(offender("const body = { 'distinct_id': id };").length, 1);
  assert.equal(offender("import { createAnalytics } from '@getdevteam/analytics-web';").length, 1);

  assert.deepEqual(offender(`import { trackAgentEvent } from '../lib/productEvents.js';`), []);
  assert.deepEqual(offender("const path = '/v1/ingest/otlp/v1/logs';"), []);
  assert.deepEqual(eventRequestsOutsideEventsModule({ path: EVENTS_MODULE, source: "'/v1/ingest/events'" }), []);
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

// [ci.site-deploys] -----------------------------------------------------------

/**
 * Every app published to Cloudflare Pages. A merge to develop publishes its dev
 * copy and a merge to main its production copy; a public site's dev copy is a
 * preview build that search engines may not index. The admin panel is not one:
 * the agent serves it, and nothing else may ([repo.one-admin-portal]).
 */
const PAGES_SITES = [
  { app: 'apps/sleekdrops', public: true },
  { app: 'apps/peakodds', public: true },
] as const;
const RELEASE_BRANCHES = [
  { branch: DEVELOPMENT_BRANCH, siteEnv: 'preview' },
  { branch: PRODUCTION_BRANCH, siteEnv: 'production' },
] as const;
const PAGES_DEPLOY_ACTION = './.github/actions/pages-deploy';
/** Where a workflow writes a folder of its own, outside the checkout. */
const RUNNER_TEMP = '${{ runner.temp }}/';
const WRANGLER_ACTION = /^cloudflare\/wrangler-action@/;

/** One Pages upload in a workflow job, and what starts that workflow. */
interface PagesDeploy {
  workflow: string;
  app: string;
  branch: string;
  pushBranches: string[];
  /** Every PUBLIC_SITE_ENV the job sets, at workflow, job or step level. */
  siteEnvs: string[];
}

type YamlMap = Record<string, unknown>;

function isMap(value: unknown): value is YamlMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mapAt(map: YamlMap, key: string): YamlMap {
  const value = map[key];
  return isMap(value) ? value : {};
}

function stringAt(map: YamlMap, key: string): string | undefined {
  const value = map[key];
  return typeof value === 'string' ? value : undefined;
}

function workflowTriggers(workflow: YamlMap): { pushBranches: string[]; dispatch: boolean } {
  const on = workflow.on;
  if (typeof on === 'string') return { pushBranches: [], dispatch: on === 'repository_dispatch' };
  if (Array.isArray(on)) return { pushBranches: [], dispatch: on.includes('repository_dispatch') };
  if (!isMap(on)) return { pushBranches: [], dispatch: false };
  const branches = mapAt(on, 'push').branches;
  return {
    pushBranches: Array.isArray(branches) ? branches.filter((branch) => typeof branch === 'string') : [],
    dispatch: 'repository_dispatch' in on,
  };
}

/** The app folder and branch of a step that uploads to Cloudflare Pages, or null for any other step. */
function pagesUpload(step: YamlMap): { app: string; branch: string } | null {
  const uses = stringAt(step, 'uses') ?? '';
  const inputs = mapAt(step, 'with');
  if (uses === PAGES_DEPLOY_ACTION) {
    return { app: stringAt(inputs, 'working-directory') ?? '.', branch: stringAt(inputs, 'branch') ?? '' };
  }
  const command = stringAt(inputs, 'command') ?? '';
  if (WRANGLER_ACTION.test(uses) && /\bpages deploy\b/.test(command)) {
    return { app: stringAt(inputs, 'workingDirectory') ?? '.', branch: /--branch="?([^"\s]+)/.exec(command)?.[1] ?? '' };
  }
  return null;
}

function siteEnvsOf(...envs: YamlMap[]): string[] {
  return envs.flatMap((env) => (env.PUBLIC_SITE_ENV === undefined ? [] : [String(env.PUBLIC_SITE_ENV).trim()]));
}

function pagesDeploys({ path, source }: RepoFile): PagesDeploy[] {
  const workflow: unknown = parseYaml(source);
  if (!isMap(workflow)) return [];
  const { pushBranches } = workflowTriggers(workflow);
  return Object.values(mapAt(workflow, 'jobs')).flatMap((job) => {
    if (!isMap(job)) return [];
    const steps = (Array.isArray(job.steps) ? job.steps : []).filter(isMap);
    const siteEnvs = siteEnvsOf(mapAt(workflow, 'env'), mapAt(job, 'env'), ...steps.map((step) => mapAt(step, 'env')));
    return steps.flatMap((step) => {
      const upload = pagesUpload(step);
      return upload ? [{ workflow: path, ...upload, pushBranches, siteEnvs }] : [];
    });
  });
}

function siteDeployProblems(workflows: RepoFile[]): string[] {
  const deploys = workflows.flatMap(pagesDeploys);
  const missing = PAGES_SITES.flatMap(({ app }) =>
    RELEASE_BRANCHES.filter(
      ({ branch }) => !deploys.some((deploy) => deploy.app === app && deploy.branch === branch && deploy.pushBranches.includes(branch)),
    ).map(
      ({ branch }) =>
        `[ci.site-deploys] no workflow deploys ${app} with --branch=${branch} on a push to ${branch}` +
        ' - every Pages site publishes develop to its dev copy and main to production',
    ),
  );
  // Every upload goes out under the branch that started it, wherever in the
  // checkout it is made from. The one exception is a folder written outside
  // the checkout, under the runner's temp directory, which no branch built: the
  // admin portal redirect sends both old admin addresses to the one portal from
  // a single run on main.
  const mismatched = deploys.flatMap((deploy) =>
    !deploy.app.startsWith(RUNNER_TEMP) && deploy.pushBranches.length > 0 && !deploy.pushBranches.includes(deploy.branch)
      ? [
          `[ci.site-deploys] ${deploy.workflow} deploys ${deploy.app} with --branch=${deploy.branch} on a push to ${deploy.pushBranches.join(', ')}` +
            ' - deploy each branch under its own name',
        ]
      : [],
  );
  const wrongSiteEnv = deploys.flatMap((deploy) => {
    const site = PAGES_SITES.find(({ app }) => app === deploy.app);
    const expected = RELEASE_BRANCHES.find(({ branch }) => branch === deploy.branch)?.siteEnv;
    if (!site?.public || expected === undefined) return [];
    if (deploy.siteEnvs.length > 0 && deploy.siteEnvs.every((value) => value === expected)) return [];
    const found = deploy.siteEnvs.length > 0 ? deploy.siteEnvs.join(', ') : 'nothing';
    return [
      `[ci.site-deploys] ${deploy.workflow} builds ${deploy.app} for --branch=${deploy.branch} with PUBLIC_SITE_ENV ${found}` +
        ` - set PUBLIC_SITE_ENV: ${expected}, since only the production build may be indexed`,
    ];
  });
  const developRebuilds = workflows.flatMap(({ path, source }) => {
    const workflow: unknown = parseYaml(source);
    if (!isMap(workflow)) return [];
    const { pushBranches, dispatch } = workflowTriggers(workflow);
    return pushBranches.includes('develop') && dispatch
      ? [`[ci.site-deploys] ${path} runs on a push to develop and on repository_dispatch - content rebuilds reach production only`]
      : [];
  });
  return [...missing, ...mismatched, ...wrongSiteEnv, ...developRebuilds];
}

test('every Pages site deploys develop as a preview and main as production, and no develop deploy rebuilds on content', () => {
  const workflows = ciFilePaths()
    .filter((path) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path))
    .map((path) => ({ path, source: readRepoFile(path) }));
  assert.ok(workflows.length > 0, '[ci.site-deploys] found no workflows to check');

  assert.deepEqual(siteDeployProblems(workflows), []);
});

test('a lost deploy, a misnamed branch, a dev build marked production and a develop content rebuild are all caught', () => {
  const workflow = (branch: string, body: string[]): string =>
    [`on:`, `  push:`, `    branches: [${branch}]`, ...body].join('\n');
  const pagesDeploy = (app: string, branch: string): string[] => [
    `      - uses: ${PAGES_DEPLOY_ACTION}`,
    `        with:`,
    `          branch: ${branch}`,
    `          working-directory: ${app}`,
  ];
  const wranglerDeploy = (app: string, branch: string): string[] => [
    `      - uses: cloudflare/wrangler-action@v3`,
    `        with:`,
    `          workingDirectory: ${app}`,
    `          command: pages deploy dist --project-name=site --branch=${branch}`,
  ];
  const job = (siteEnv: string | null, steps: string[]): string[] => [
    'jobs:',
    '  deploy:',
    ...(siteEnv === null ? [] : ['    env:', `      PUBLIC_SITE_ENV: ${siteEnv}`]),
    '    steps:',
    ...steps,
  ];
  const redirectFolder = '${{ runner.temp }}/admin-portal-redirect';
  const healthy: RepoFile[] = [
    { path: 'sleekdrops-develop.yml', source: workflow('develop', job('preview', wranglerDeploy('apps/sleekdrops', 'develop'))) },
    { path: 'sleekdrops-main.yml', source: workflow('main', job('production', wranglerDeploy('apps/sleekdrops', 'main'))) },
    { path: 'peakodds-develop.yml', source: workflow('develop', job('preview', pagesDeploy('apps/peakodds', 'develop'))) },
    {
      path: 'peakodds-main.yml',
      source: workflow('main', ['  repository_dispatch:', ...job('production', pagesDeploy('apps/peakodds', 'main'))]),
    },
    // No app's build: one run on main points both old admin addresses at the portal.
    {
      path: 'admin-portal-redirect.yml',
      source: workflow('main', job(null, [...pagesDeploy(redirectFolder, 'main'), ...pagesDeploy(redirectFolder, 'develop')])),
    },
  ];
  assert.deepEqual(siteDeployProblems(healthy), []);

  const broken: RepoFile[] = [
    { path: 'sleekdrops-develop.yml', source: workflow('develop', job('production', wranglerDeploy('apps/sleekdrops', 'develop'))) },
    { path: 'sleekdrops-main.yml', source: workflow('main', job(null, wranglerDeploy('apps/sleekdrops', 'main'))) },
    {
      path: 'peakodds-develop.yml',
      source: workflow('develop', ['  repository_dispatch:', ...job('preview', pagesDeploy('apps/peakodds', 'develop'))]),
    },
    { path: 'peakodds-main.yml', source: workflow('main', job('preview', pagesDeploy('apps/peakodds', 'develop'))) },
    // A develop push that would overwrite production, written two more ways.
    { path: 'stray-dot.yml', source: workflow('develop', job(null, pagesDeploy('./apps/peakodds', 'main'))) },
    {
      path: 'stray-root.yml',
      source: workflow('develop', job(null, [
        `      - uses: cloudflare/wrangler-action@v3`,
        `        with:`,
        `          command: pages deploy apps/peakodds/dist --project-name=site --branch=main`,
      ])),
    },
  ];
  assert.deepEqual(siteDeployProblems(broken), [
    '[ci.site-deploys] no workflow deploys apps/peakodds with --branch=main on a push to main' +
      ' - every Pages site publishes develop to its dev copy and main to production',
    '[ci.site-deploys] peakodds-main.yml deploys apps/peakodds with --branch=develop on a push to main - deploy each branch under its own name',
    '[ci.site-deploys] stray-dot.yml deploys ./apps/peakodds with --branch=main on a push to develop - deploy each branch under its own name',
    '[ci.site-deploys] stray-root.yml deploys . with --branch=main on a push to develop - deploy each branch under its own name',
    '[ci.site-deploys] sleekdrops-develop.yml builds apps/sleekdrops for --branch=develop with PUBLIC_SITE_ENV production' +
      ' - set PUBLIC_SITE_ENV: preview, since only the production build may be indexed',
    '[ci.site-deploys] sleekdrops-main.yml builds apps/sleekdrops for --branch=main with PUBLIC_SITE_ENV nothing' +
      ' - set PUBLIC_SITE_ENV: production, since only the production build may be indexed',
    '[ci.site-deploys] peakodds-develop.yml runs on a push to develop and on repository_dispatch - content rebuilds reach production only',
  ]);
});

// [ci.release-promotion] -------------------------------------------------------

/**
 * A released version reaches main only through the promotion workflow, which
 * pushes with the workflow token. Such a push starts no push-triggered
 * workflow, so every production Pages deploy has to be started by the
 * promotion itself, and take the release it promoted.
 */
const PROMOTION_WORKFLOW = '.github/workflows/promote-release.yml';
const PROMOTE_ACTION = './.github/actions/promote-release';
const WORKFLOW_DISPATCH_RUN = /\bgh workflow run\b/;
const PUSH_TO_MAIN = new RegExp(`\\bgit push\\b[^\\n]*\\b${PRODUCTION_BRANCH}\\b`);

function stepsOf(workflow: YamlMap): YamlMap[] {
  return Object.values(mapAt(workflow, 'jobs')).flatMap((job) =>
    isMap(job) && Array.isArray(job.steps) ? job.steps.filter(isMap) : [],
  );
}

function releasePromotionProblems(workflows: RepoFile[]): string[] {
  const parsed = workflows.flatMap(({ path, source }) => {
    const workflow: unknown = parseYaml(source);
    return isMap(workflow) ? [{ path, workflow }] : [];
  });
  const promotion = parsed.find(({ path }) => path === PROMOTION_WORKFLOW)?.workflow;
  if (!promotion) return [`[ci.release-promotion] ${PROMOTION_WORKFLOW} is missing - a released version reaches main only through it`];

  const on = mapAt(promotion, 'on');
  const releaseTypes = mapAt(on, 'release').types;
  const trigger =
    Array.isArray(releaseTypes) && releaseTypes.some((type) => type === 'released' || type === 'published') && 'workflow_dispatch' in on
      ? []
      : [`[ci.release-promotion] ${PROMOTION_WORKFLOW} must run on a published release and on workflow_dispatch`];
  const steps = stepsOf(promotion);
  const promotes = steps.some((step) => stringAt(step, 'uses') === PROMOTE_ACTION)
    ? []
    : [`[ci.release-promotion] ${PROMOTION_WORKFLOW} does not move main through ${PROMOTE_ACTION}`];
  const dispatchScript = steps
    .map((step) => stringAt(step, 'run') ?? '')
    .filter((run) => WORKFLOW_DISPATCH_RUN.test(run))
    .join('\n');

  const mainDeploys = [
    ...new Set(
      workflows
        .filter(({ path }) => path !== PROMOTION_WORKFLOW)
        .flatMap(pagesDeploys)
        .filter((deploy) => deploy.branch === PRODUCTION_BRANCH && PAGES_SITES.some(({ app }) => app === deploy.app))
        .map((deploy) => deploy.workflow),
    ),
  ];
  const undispatched = mainDeploys.flatMap((path) => {
    const file = posix.basename(path);
    return dispatchScript.includes(file)
      ? []
      : [`[ci.release-promotion] ${PROMOTION_WORKFLOW} does not start ${file} - a release promoted to main would never deploy it`];
  });
  const noReleaseInput = mainDeploys.flatMap((path) => {
    const workflow = parsed.find((entry) => entry.path === path)?.workflow ?? {};
    const inputs = mapAt(mapAt(mapAt(workflow, 'on'), 'workflow_dispatch'), 'inputs');
    return 'release_version' in inputs
      ? []
      : [`[ci.release-promotion] ${path} takes no release_version input on workflow_dispatch - the promotion names the release it deploys`];
  });
  const otherPushers = parsed.flatMap(({ path, workflow }) =>
    path !== PROMOTION_WORKFLOW && stepsOf(workflow).some((step) => PUSH_TO_MAIN.test(stringAt(step, 'run') ?? ''))
      ? [`[ci.release-promotion] ${path} pushes to ${PRODUCTION_BRANCH} - only ${PROMOTION_WORKFLOW} moves main`]
      : [],
  );
  return [...trigger, ...promotes, ...undispatched, ...noReleaseInput, ...otherPushers];
}

test('only the promotion moves main, and it starts every production Pages deploy with the release it promoted', () => {
  const workflows = ciFilePaths()
    .filter((path) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path))
    .map((path) => ({ path, source: readRepoFile(path) }));

  assert.deepEqual(releasePromotionProblems(workflows), []);
});

test('a production deploy the promotion does not start or name a release for, and a second push to main, are caught', () => {
  const promotion = (deploys: string): string =>
    [
      'on:',
      '  release:',
      '    types: [released]',
      '  workflow_dispatch:',
      'jobs:',
      '  promote:',
      '    steps:',
      `      - uses: ${PROMOTE_ACTION}`,
      `      - run: for workflow in ${deploys}; do gh workflow run "$workflow" --ref main; done`,
    ].join('\n');
  const mainDeploy = (app: string, dispatch: string): string =>
    [
      'on:',
      '  push:',
      '    branches: [main]',
      ...dispatch.split('\n'),
      'jobs:',
      '  deploy:',
      '    steps:',
      `      - uses: ${PAGES_DEPLOY_ACTION}`,
      '        with:',
      '          branch: main',
      `          working-directory: ${app}`,
    ].join('\n');
  const takesRelease = '  workflow_dispatch:\n    inputs:\n      release_version:\n        type: string';
  const sleekdrops = '.github/workflows/sleekdrops-main.yml';
  const peakodds = '.github/workflows/peakodds-main.yml';

  assert.deepEqual(
    releasePromotionProblems([
      { path: PROMOTION_WORKFLOW, source: promotion('sleekdrops-main.yml peakodds-main.yml') },
      { path: sleekdrops, source: mainDeploy('apps/sleekdrops', takesRelease) },
      { path: peakodds, source: mainDeploy('apps/peakodds', takesRelease) },
    ]),
    [],
  );
  assert.deepEqual(
    releasePromotionProblems([
      { path: PROMOTION_WORKFLOW, source: promotion('sleekdrops-main.yml') },
      { path: sleekdrops, source: mainDeploy('apps/sleekdrops', '  workflow_dispatch:') },
      { path: peakodds, source: mainDeploy('apps/peakodds', takesRelease) },
      {
        path: '.github/workflows/merge-develop.yml',
        source: 'on: release\njobs:\n  merge:\n    steps:\n      - run: git push origin HEAD:main',
      },
    ]),
    [
      `[ci.release-promotion] ${PROMOTION_WORKFLOW} does not start peakodds-main.yml - a release promoted to main would never deploy it`,
      `[ci.release-promotion] ${sleekdrops} takes no release_version input on workflow_dispatch - the promotion names the release it deploys`,
      `[ci.release-promotion] .github/workflows/merge-develop.yml pushes to main - only ${PROMOTION_WORKFLOW} moves main`,
    ],
  );
  assert.deepEqual(releasePromotionProblems([{ path: sleekdrops, source: mainDeploy('apps/sleekdrops', takesRelease) }]), [
    `[ci.release-promotion] ${PROMOTION_WORKFLOW} is missing - a released version reaches main only through it`,
  ]);
});

// [repo.one-admin-portal] -----------------------------------------------------

/**
 * There is one admin portal: the panel the agent serves on Hera Cloud's Test
 * environment, built into its image by the root Dockerfile. A copy deployed
 * anywhere else is a second place articles get produced from, so only the
 * pull request checks build the panel in CI - with the source map upload,
 * which builds it only to send its maps to Test's analytics - and nothing
 * publishes it to Pages.
 */
const ADMIN_APP = 'apps/admin';
const PR_CHECKS_WORKFLOW = /^\.github\/workflows\/pr-checks[^/]*\.ya?ml$/;
const SOURCEMAP_UPLOAD_WORKFLOW = '.github/workflows/upload-admin-sourcemaps.yml';
/** A pnpm build of the admin panel, by filter or by the root script. */
const ADMIN_BUILD = /(?:--filter[=\s]+|-F\s*)["']?@hulaki\/admin(?:\.\.\.)?["']?\s+(?:run\s+)?build\b|\bbuild:admin\b/;
/** A `pages deploy`, with the folder it names when it names one. */
const PAGES_DEPLOY_FOLDER = /\bpages\s+deploy(?:\s+(?!-)["']?([^"'\s]+))?/;
/** The folder a script changes into, as in `cd apps/admin && ...`. */
const CHANGED_INTO = /(?:^|[\s;&|(])cd\s+["']?(?:\.\/)?([^"'\s;&|)]+)/;

function adminBuildLines({ path, source }: RepoFile): string[] {
  if (PR_CHECKS_WORKFLOW.test(path) || path === SOURCEMAP_UPLOAD_WORKFLOW) return [];
  return source.split('\n').flatMap((line, index) =>
    !line.trim().startsWith('#') && ADMIN_BUILD.test(line)
      ? [
          `[repo.one-admin-portal] ${path}:${index + 1} builds the admin panel in "${line.trim()}"` +
            ` - the agent serves the one admin portal; only the pull request checks (pr-checks*.yml) and ${SOURCEMAP_UPLOAD_WORKFLOW} build the panel`,
        ]
      : [],
  );
}

/** Every step of a workflow's jobs, or of a composite action. */
function ciSteps(source: string): YamlMap[] {
  const file: unknown = parseYaml(source);
  if (!isMap(file)) return [];
  const jobSteps = Object.values(mapAt(file, 'jobs')).flatMap((job) => (isMap(job) && Array.isArray(job.steps) ? job.steps : []));
  const actionSteps = mapAt(file, 'runs').steps;
  return [...jobSteps, ...(Array.isArray(actionSteps) ? actionSteps : [])].filter(isMap);
}

/** The folder a step uploads to Cloudflare Pages when it is the admin panel's, else null. */
function adminPagesUpload(step: YamlMap): string | null {
  const uses = stringAt(step, 'uses') ?? '';
  const inputs = mapAt(step, 'with');
  let base: string;
  let folder: string;
  if (uses === PAGES_DEPLOY_ACTION) {
    base = stringAt(inputs, 'working-directory') ?? '.';
    folder = stringAt(inputs, 'directory') ?? '.';
  } else {
    const viaAction = WRANGLER_ACTION.test(uses);
    const command = (viaAction ? stringAt(inputs, 'command') : stringAt(step, 'run')) ?? '';
    const deploy = PAGES_DEPLOY_FOLDER.exec(command);
    if (!deploy) return null;
    const directory = (viaAction ? stringAt(inputs, 'workingDirectory') : stringAt(step, 'working-directory')) ?? '.';
    const changedInto = viaAction ? undefined : CHANGED_INTO.exec(command)?.[1];
    base = changedInto === undefined ? directory : posix.join(directory, changedInto);
    folder = deploy[1] ?? '.';
  }
  const uploaded = posix.isAbsolute(folder) ? posix.normalize(folder) : posix.join(base, folder);
  return uploaded === ADMIN_APP || uploaded.startsWith(`${ADMIN_APP}/`) ? uploaded : null;
}

function adminPagesDeploys({ path, source }: RepoFile): string[] {
  return ciSteps(source).flatMap((step) => {
    const uploaded = adminPagesUpload(step);
    return uploaded === null
      ? []
      : [
          `[repo.one-admin-portal] ${path} deploys ${uploaded} to Cloudflare Pages` +
            ' - the agent serves the one admin portal; never publish another copy of the panel',
        ];
  });
}

function adminPortalProblems(files: RepoFile[]): string[] {
  return [...files.flatMap(adminBuildLines), ...files.flatMap(adminPagesDeploys)];
}

test('only the pull request checks and the source map upload build the admin panel, and no workflow deploys it to Pages', () => {
  const paths = ciFilePaths().filter((path) => /\.ya?ml$/.test(path));
  assert.ok(paths.includes('.github/workflows/pr-checks.yml'), '[repo.one-admin-portal] found no workflows to check');
  const files = paths.map((path) => ({ path, source: readRepoFile(path) }));
  assert.ok(
    files.some(({ path, source }) => PR_CHECKS_WORKFLOW.test(path) && ADMIN_BUILD.test(source)),
    '[repo.one-admin-portal] no pull request check builds the panel - the build pattern matches nothing',
  );

  assert.deepEqual(adminPortalProblems(files), []);
});

test('a pnpm build of the admin panel or a Pages upload of apps/admin is caught, and the pull request checks, the source map upload and the redirect are not', () => {
  const workflow = (...steps: string[][]): string => ['on: push', 'jobs:', '  deploy:', '    steps:', ...steps.flat()].join('\n');
  const build = 'run: pnpm --filter @hulaki/admin build';
  assert.deepEqual(
    adminPortalProblems([
      { path: '.github/workflows/pr-checks.yml', source: workflow([`      - ${build}`]) },
      { path: '.github/workflows/pr-checks-admin.yml', source: workflow([`      - ${build}`]) },
      { path: SOURCEMAP_UPLOAD_WORKFLOW, source: workflow([`      - ${build}`]) },
      {
        path: '.github/workflows/deploy-develop.yml',
        source: workflow(
          ['      # Only the website deploys here; pnpm --filter @hulaki/admin build never runs.'],
          [
            '      - uses: cloudflare/wrangler-action@v3',
            '        with:',
            '          workingDirectory: apps/sleekdrops',
            '          command: pages deploy dist --project-name=sleekdrops --branch=develop',
          ],
        ),
      },
      {
        path: '.github/workflows/admin-portal-redirect.yml',
        source: workflow([
          `      - uses: ${PAGES_DEPLOY_ACTION}`,
          '        with:',
          '          directory: site',
          '          working-directory: ${{ runner.temp }}/admin-portal-redirect',
        ]),
      },
    ]),
    [],
  );

  const builds = (path: string, line: number, step: string): string =>
    `[repo.one-admin-portal] ${path}:${line} builds the admin panel in "- ${step}"` +
    ` - the agent serves the one admin portal; only the pull request checks (pr-checks*.yml) and ${SOURCEMAP_UPLOAD_WORKFLOW} build the panel`;
  const deploys = (path: string, folder: string): string =>
    `[repo.one-admin-portal] ${path} deploys ${folder} to Cloudflare Pages` +
    ' - the agent serves the one admin portal; never publish another copy of the panel';
  assert.deepEqual(
    adminPortalProblems([
      {
        path: '.github/workflows/deploy-admin.yml',
        source: workflow(
          [`      - ${build}`],
          [`      - uses: ${PAGES_DEPLOY_ACTION}`, '        with:', '          directory: dist', '          working-directory: apps/admin'],
        ),
      },
      {
        path: '.github/workflows/admin-preview.yml',
        source: workflow(
          ["      - run: pnpm -F '@hulaki/admin' build"],
          [
            '      - uses: cloudflare/wrangler-action@v3',
            '        with:',
            '          workingDirectory: apps/admin',
            '          command: pages deploy dist --project-name=admin --branch=preview',
          ],
        ),
      },
      {
        path: '.github/workflows/release.yml',
        source: workflow(
          ['      - run: pnpm build:admin'],
          ['      - run: npx wrangler pages deploy apps/admin/dist --project-name=admin'],
          ['      - run: cd apps/admin && npx wrangler pages deploy dist --project-name=admin'],
        ),
      },
      {
        path: SOURCEMAP_UPLOAD_WORKFLOW,
        source: workflow(
          [`      - ${build}`],
          [`      - uses: ${PAGES_DEPLOY_ACTION}`, '        with:', '          directory: dist', '          working-directory: apps/admin'],
        ),
      },
      {
        path: '.github/actions/admin/action.yml',
        source: ['runs:', '  using: composite', '  steps:', '    - run: pnpm --filter=@hulaki/admin... build', '      shell: bash'].join('\n'),
      },
    ]),
    [
      builds('.github/workflows/deploy-admin.yml', 5, build),
      builds('.github/workflows/admin-preview.yml', 5, "run: pnpm -F '@hulaki/admin' build"),
      builds('.github/workflows/release.yml', 5, 'run: pnpm build:admin'),
      builds('.github/actions/admin/action.yml', 4, 'run: pnpm --filter=@hulaki/admin... build'),
      deploys('.github/workflows/deploy-admin.yml', 'apps/admin/dist'),
      deploys('.github/workflows/admin-preview.yml', 'apps/admin/dist'),
      deploys('.github/workflows/release.yml', 'apps/admin/dist'),
      deploys('.github/workflows/release.yml', 'apps/admin/dist'),
      deploys(SOURCEMAP_UPLOAD_WORKFLOW, 'apps/admin/dist'),
    ],
  );
});

// [repo.hosting-spec] ---------------------------------------------------------

const HOSTING_SPEC = '.devteam/app.yml';
const DATABASE_URL_NAME = 'DATABASE_URL';
const HOSTED_DOCKERFILE = 'Dockerfile';
/** The one other Dockerfile: the agent's private SearXNG service, built from upstream's image. */
const SEARCH_DOCKERFILE = 'apps/searxng/Dockerfile';
const SEARCH_SERVICE = 'searxng';
const HOSTING_SPEC_FILE = /(?:^|\/)\.devteam\/app\.ya?ml$/;
const DOCKERFILE = /(?:^|\/)(?:Dockerfile[^/]*|[^/]+\.[Dd]ockerfile)$/;
/** The release identity Hera sets on every deploy; a value declared for one would shadow it. */
const RELEASE_IDENTITY_NAMES = ['DEVTEAM_RELEASE_VERSION', 'DEVTEAM_COMMIT_SHA', 'DEVTEAM_ENVIRONMENT'];
/** The Supabase project the admin API checks operators' Google sign-ins against: without both, no one gets in. */
const OPERATOR_SIGN_IN_NAMES = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY'];
/** The shared admin token sign-in replaced. */
const RETIRED_ADMIN_TOKEN_NAME = 'ADMIN_TOKEN';
/** The agent exports with the server key, and hands the admin panel the ingest key and host it runs with. */
const REQUIRED_ANALYTICS_NAMES = ['DEVTEAM_ANALYTICS_HOST', 'DEVTEAM_ANALYTICS_INGEST_KEY', 'DEVTEAM_ANALYTICS_SERVER_KEY'];
/** The admin panel's feedback settings: without them the widget stays hidden and nothing else changes. */
const OPTIONAL_ANALYTICS_NAMES = ['DEVTEAM_FLAGS_HOST', 'DEVTEAM_FEEDBACK_IDENTITY_SECRET'];
/** Uploads source maps when the panel is built; the running container never needs it. */
const SOURCEMAP_KEY_NAME = 'DEVTEAM_ANALYTICS_SOURCEMAP_KEY';

function hostingFileProblems(paths: string[]): string[] {
  return paths.flatMap((path) => {
    if (HOSTING_SPEC_FILE.test(path) && path !== HOSTING_SPEC) {
      return [`[repo.hosting-spec] ${path} is a second hosting manifest - declare every hosted service in ${HOSTING_SPEC}`];
    }
    if (DOCKERFILE.test(path) && path !== HOSTED_DOCKERFILE && path !== SEARCH_DOCKERFILE) {
      return [
        `[repo.hosting-spec] ${path} is another Dockerfile - build every hosted service from the root ${HOSTED_DOCKERFILE}, and only the search service from ${SEARCH_DOCKERFILE}`,
      ];
    }
    return [];
  });
}

/** Every key and string anywhere in a parsed YAML value. */
function yamlWords(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(yamlWords);
  if (isMap(value)) return Object.entries(value).flatMap(([key, nested]) => [key, ...yamlWords(nested)]);
  return [];
}

function namesAt(map: YamlMap, key: string): string[] {
  const value = map[key];
  return Array.isArray(value) ? value.filter((name) => typeof name === 'string') : [];
}

function hostingSpecProblems(source: string): string[] {
  const spec: unknown = parseYaml(source);
  if (!isMap(spec)) return [`[repo.hosting-spec] ${HOSTING_SPEC} is not a YAML mapping`];
  const words = new Set(yamlWords(spec));
  const releaseNames = RELEASE_IDENTITY_NAMES.filter((name) => words.has(name)).map(
    (name) => `[repo.hosting-spec] ${HOSTING_SPEC} declares ${name} - Hera sets the release identity itself at run time`,
  );
  const services = Object.entries(mapAt(spec, 'services')).filter((entry): entry is [string, YamlMap] => isMap(entry[1]));
  const buildEnv = services.flatMap(([name, service]) =>
    namesAt(service, 'buildEnv').length > 0
      ? [`[repo.hosting-spec] service ${name} compiles ${namesAt(service, 'buildEnv').join(', ')} into its image - keep buildEnv empty`]
      : [],
  );
  const agent = services.find(([name]) => name === 'agent')?.[1];
  const operatorSignIn = !agent
    ? [`[repo.hosting-spec] ${HOSTING_SPEC} declares no agent service`]
    : [
        ...OPERATOR_SIGN_IN_NAMES.flatMap((name) =>
          !namesAt(agent, 'env').includes(name)
            ? [`[repo.hosting-spec] the agent service's env does not list ${name} - without it no operator can sign in to the admin`]
            : namesAt(agent, 'optionalEnv').includes(name)
              ? [`[repo.hosting-spec] the agent service lists ${name} as optional - a deploy must wait for it rather than serve an admin no one can sign in to`]
              : [],
        ),
        ...(words.has(RETIRED_ADMIN_TOKEN_NAME)
          ? [`[repo.hosting-spec] ${HOSTING_SPEC} declares ${RETIRED_ADMIN_TOKEN_NAME} - operators sign in with Google through Supabase, not a shared token`]
          : []),
      ];
  const managedPostgres = mapAt(mapAt(spec, 'data'), 'postgres').enabled === true;
  const sharedDatabase = !agent
    ? []
    : [
        ...(managedPostgres
          ? [`[repo.hosting-spec] ${HOSTING_SPEC} enables data.postgres - the agent publishes into the shared Supabase database the sites build from, so it gets no database of its own`]
          : []),
        ...(!namesAt(agent, 'env').includes(DATABASE_URL_NAME)
          ? [`[repo.hosting-spec] the agent service's env does not list ${DATABASE_URL_NAME} - a deploy must wait for the shared database's address`]
          : namesAt(agent, 'optionalEnv').includes(DATABASE_URL_NAME)
            ? [`[repo.hosting-spec] the agent service lists ${DATABASE_URL_NAME} as optional - it cannot run without the shared database`]
            : []),
      ];
  const analytics = !agent ? [] : analyticsNameProblems(namesAt(agent, 'env'), namesAt(agent, 'optionalEnv'));
  const search = searchServiceProblems(services.find(([name]) => name === SEARCH_SERVICE)?.[1]);
  const external = externalServiceProblems(mapAt(spec, 'external'), services);
  const sourcemapKey = words.has(SOURCEMAP_KEY_NAME)
    ? [`[repo.hosting-spec] ${HOSTING_SPEC} declares ${SOURCEMAP_KEY_NAME} - it uploads source maps at build time and never belongs in the running agent`]
    : [];
  return [...releaseNames, ...buildEnv, ...operatorSignIn, ...sharedDatabase, ...analytics, ...search, ...external, ...sourcemapKey];
}

/** Hera refuses a deploy while an external service has no value or does not answer, so one the app runs without is never declared as one. */
function externalServiceProblems(external: YamlMap, services: Array<[string, YamlMap]>): string[] {
  return Object.entries(external).flatMap(([name, entry]) => {
    if (!isMap(entry)) return [];
    // Hera also gives an entry's names to every service the entry lists.
    const isRequired = (key: string) =>
      services.some(
        ([service, spec]) =>
          (namesAt(spec, 'env').includes(key) || namesAt(entry, 'services').includes(service)) &&
          !namesAt(spec, 'optionalEnv').includes(key),
      );
    const urlEnv = stringAt(entry, 'urlEnv');
    const optional = [...(urlEnv ? [urlEnv] : []), ...namesAt(entry, 'credentials')].filter((key) => !isRequired(key));
    return optional.length > 0
      ? [`[repo.hosting-spec] external.${name} makes Hera refuse a deploy while that service is off or unset, but no service requires ${optional.join(', ')} - keep an optional service to env and optionalEnv`]
      : [];
  });
}

/** The search service is private, built from its own Dockerfile, and compiles nothing into its image. */
function searchServiceProblems(service: YamlMap | undefined): string[] {
  if (!service) return [`[repo.hosting-spec] ${HOSTING_SPEC} declares no ${SEARCH_SERVICE} service - the agent's web search has nowhere to go`];
  return [
    ...(stringAt(service, 'dockerfile') === SEARCH_DOCKERFILE
      ? []
      : [`[repo.hosting-spec] the ${SEARCH_SERVICE} service is not built from ${SEARCH_DOCKERFILE}`]),
    ...(service.public === false ? [] : [`[repo.hosting-spec] the ${SEARCH_SERVICE} service is not declared public: false - only the agent may reach it`]),
    ...(Array.isArray(service.buildEnv) && service.buildEnv.length === 0
      ? []
      : [`[repo.hosting-spec] the ${SEARCH_SERVICE} service does not declare buildEnv: [] - nothing is compiled into its image`]),
  ];
}

function analyticsNameProblems(env: string[], optionalEnv: string[]): string[] {
  const required = REQUIRED_ANALYTICS_NAMES.flatMap((name) =>
    !env.includes(name)
      ? [`[repo.hosting-spec] the agent service's env does not list ${name} - a deploy must wait for Hera Analytics' values`]
      : optionalEnv.includes(name)
        ? [`[repo.hosting-spec] the agent service lists ${name} as optional - a deploy must wait for it rather than run without telemetry`]
        : [],
  );
  const optional = OPTIONAL_ANALYTICS_NAMES.flatMap((name) =>
    env.includes(name) && optionalEnv.includes(name)
      ? []
      : [`[repo.hosting-spec] the agent service must list ${name} in both env and optionalEnv - the admin panel serves without it`],
  );
  return [...required, ...optional];
}

interface DockerStage {
  name: string | undefined;
  base: string;
  users: string[];
}

/** The Dockerfile's stages in order, each with its base image or stage and its USER lines. */
function dockerStages(source: string): DockerStage[] {
  const stages: DockerStage[] = [];
  for (const line of source.split('\n').map((raw) => raw.trim())) {
    const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (from) stages.push({ base: from[1], name: from[2]?.toLowerCase(), users: [] });
    const user = /^USER\s+(\S+)/i.exec(line);
    if (user) stages.at(-1)?.users.push(user[1]);
  }
  return stages;
}

/** The user a stage runs as: its own last USER, else the one of the stage it builds on. */
function stageUser(stages: DockerStage[], stage: DockerStage): string | undefined {
  const own = stage.users.at(-1);
  if (own !== undefined) return own;
  const parent = stages.find((candidate) => candidate.name === stage.base.toLowerCase() && candidate !== stage);
  return parent ? stageUser(stages, parent) : undefined;
}

function dockerfileProblems(source: string): string[] {
  const copiesPrebuiltAdmin = source
    .split('\n')
    .filter((line) => /^\s*(?:COPY|ADD)\s/i.test(line) && !/--from=/i.test(line) && /(?:^|[\s"'./])apps\/admin\/dist\b/.test(line))
    .map((line) => `[repo.hosting-spec] ${HOSTED_DOCKERFILE} copies the admin dist from the build context ("${line.trim()}") - build it in a stage and copy it --from that stage`);
  return [...copiesPrebuiltAdmin, ...finalUserProblems(HOSTED_DOCKERFILE, source)];
}

/** The final stage of `dockerfile` runs as a numeric uid other than 0, as Hera Cloud requires. */
function finalUserProblems(dockerfile: string, source: string): string[] {
  const stages = dockerStages(source);
  const finalStage = stages.at(-1);
  const user = finalStage ? stageUser(stages, finalStage) : undefined;
  const uid = /^(\d+)(?::\d+)?$/.exec(user ?? '')?.[1];
  return uid !== undefined && Number(uid) !== 0
    ? []
    : [`[repo.hosting-spec] ${dockerfile}'s final stage runs as ${user ?? 'no USER'} - set a numeric non-root USER such as USER 1000`];
}

/**
 * The final stage, or a stage it builds on, installs the system CA bundle. The
 * slim base image has none, and the Codex CLI reads it for every HTTPS call.
 */
function caCertificateProblems(source: string): string[] {
  const stages: Array<{ name: string | undefined; base: string; installs: boolean }> = [];
  for (const line of source.replace(/\\\n/g, ' ').split('\n').map((raw) => raw.trim())) {
    const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (from) stages.push({ base: from[1].toLowerCase(), name: from[2]?.toLowerCase(), installs: false });
    else if (/^RUN\s.*\bapt-get install\b.*\bca-certificates\b/i.test(line)) {
      const current = stages.at(-1);
      if (current) current.installs = true;
    }
  }
  const chain: typeof stages = [];
  for (let stage = stages.at(-1); stage && !chain.includes(stage); stage = stages.find((s) => s.name === stage?.base)) {
    chain.push(stage);
  }
  return chain.some((stage) => stage.installs)
    ? []
    : [`[repo.hosting-spec] ${HOSTED_DOCKERFILE}'s final stage installs no ca-certificates - the Codex CLI needs the system CA bundle for HTTPS`];
}

test('the one hosting spec and its two Dockerfiles keep secrets and the release identity out of the image and run as non-root', () => {
  const paths = repoFilePaths();
  assert.ok(paths.includes(HOSTING_SPEC), `[repo.hosting-spec] found no ${HOSTING_SPEC} to check`);
  assert.ok(paths.includes(HOSTED_DOCKERFILE), `[repo.hosting-spec] found no ${HOSTED_DOCKERFILE} to check`);
  assert.ok(paths.includes(SEARCH_DOCKERFILE), `[repo.hosting-spec] found no ${SEARCH_DOCKERFILE} to check`);

  assert.deepEqual(
    [
      ...hostingFileProblems(paths),
      ...hostingSpecProblems(readRepoFile(HOSTING_SPEC)),
      ...dockerfileProblems(readRepoFile(HOSTED_DOCKERFILE)),
      ...caCertificateProblems(readRepoFile(HOSTED_DOCKERFILE)),
      ...finalUserProblems(SEARCH_DOCKERFILE, readRepoFile(SEARCH_DOCKERFILE)),
    ],
    [],
  );
});

test('a second hosting manifest, or a Dockerfile other than the root and search ones, is caught wherever it sits', () => {
  assert.deepEqual(
    hostingFileProblems([
      '.devteam/app.yml',
      'Dockerfile',
      'apps/searxng/Dockerfile',
      'apps/searxng/Dockerfile.dev',
      '.devteam/app.yaml',
      'apps/agent/.devteam/app.yml',
      'apps/agent/Dockerfile',
      'Dockerfile.production',
      'deploy/agent.dockerfile',
      'apps/agent/src/dockerfile.ts',
    ]),
    [
      '[repo.hosting-spec] apps/searxng/Dockerfile.dev is another Dockerfile - build every hosted service from the root Dockerfile, and only the search service from apps/searxng/Dockerfile',
      '[repo.hosting-spec] .devteam/app.yaml is a second hosting manifest - declare every hosted service in .devteam/app.yml',
      '[repo.hosting-spec] apps/agent/.devteam/app.yml is a second hosting manifest - declare every hosted service in .devteam/app.yml',
      '[repo.hosting-spec] apps/agent/Dockerfile is another Dockerfile - build every hosted service from the root Dockerfile, and only the search service from apps/searxng/Dockerfile',
      '[repo.hosting-spec] Dockerfile.production is another Dockerfile - build every hosted service from the root Dockerfile, and only the search service from apps/searxng/Dockerfile',
      '[repo.hosting-spec] deploy/agent.dockerfile is another Dockerfile - build every hosted service from the root Dockerfile, and only the search service from apps/searxng/Dockerfile',
    ],
  );
});

const GOOD_SPEC = [
  '# Hera sets DEVTEAM_RELEASE_VERSION itself.',
  'version: 1',
  'services:',
  '  agent:',
  '    kind: api',
  '    env:',
  '      [DATABASE_URL, DEVTEAM_ANALYTICS_HOST, DEVTEAM_ANALYTICS_INGEST_KEY, DEVTEAM_ANALYTICS_SERVER_KEY, DEVTEAM_FLAGS_HOST, DEVTEAM_FEEDBACK_IDENTITY_SECRET, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY]',
  '    optionalEnv: [DEVTEAM_FLAGS_HOST, DEVTEAM_FEEDBACK_IDENTITY_SECRET]',
  '    buildEnv: []',
  '  searxng:',
  '    kind: api',
  '    public: false',
  '    dockerfile: apps/searxng/Dockerfile',
  '    env: [SEARXNG_SECRET]',
  '    buildEnv: []',
];

/** GOOD_SPEC with `name` also listed as optional. */
function withOptional(name: string): string {
  return GOOD_SPEC.join('\n').replace('optionalEnv: [', `optionalEnv: [${name}, `);
}

test('a release identity name declared anywhere in the spec is caught, and one in a comment is not', () => {
  assert.deepEqual(hostingSpecProblems(GOOD_SPEC.join('\n')), []);
  assert.deepEqual(
    hostingSpecProblems(
      [
        ...GOOD_SPEC,
        '    envDefaults: { DEVTEAM_ENVIRONMENT: dev }',
        '  nightly:',
        '    kind: cron',
        '    env: [DEVTEAM_COMMIT_SHA]',
        '    optionalEnv: [DEVTEAM_RELEASE_VERSION]',
      ].join('\n'),
    ),
    RELEASE_IDENTITY_NAMES.map(
      (name) => `[repo.hosting-spec] .devteam/app.yml declares ${name} - Hera sets the release identity itself at run time`,
    ),
  );
});

test('a name compiled into an image through buildEnv is caught', () => {
  assert.deepEqual(
    hostingSpecProblems(GOOD_SPEC.join('\n').replace('buildEnv: []', 'buildEnv: [DEVTEAM_ANALYTICS_INGEST_KEY]')),
    ['[repo.hosting-spec] service agent compiles DEVTEAM_ANALYTICS_INGEST_KEY into its image - keep buildEnv empty'],
  );
});

test('an agent service without the Supabase sign-in names required, or still declaring ADMIN_TOKEN, is caught', () => {
  assert.deepEqual(hostingSpecProblems(GOOD_SPEC.join('\n').replace(', SUPABASE_PUBLISHABLE_KEY', '')), [
    "[repo.hosting-spec] the agent service's env does not list SUPABASE_PUBLISHABLE_KEY - without it no operator can sign in to the admin",
  ]);
  assert.deepEqual(hostingSpecProblems(withOptional('SUPABASE_URL')), [
    '[repo.hosting-spec] the agent service lists SUPABASE_URL as optional - a deploy must wait for it rather than serve an admin no one can sign in to',
  ]);
  assert.deepEqual(hostingSpecProblems(GOOD_SPEC.join('\n').replace('[DATABASE_URL, ', '[ADMIN_TOKEN, DATABASE_URL, ')), [
    '[repo.hosting-spec] .devteam/app.yml declares ADMIN_TOKEN - operators sign in with Google through Supabase, not a shared token',
  ]);
  assert.deepEqual(hostingSpecProblems(GOOD_SPEC.join('\n').replace('  agent:', '  api:')), [
    '[repo.hosting-spec] .devteam/app.yml declares no agent service',
  ]);
});

test('an agent with a managed database, or without the shared one required, is caught', () => {
  assert.deepEqual(hostingSpecProblems([...GOOD_SPEC, 'data:', '  postgres: { enabled: true, urlEnv: DATABASE_URL }'].join('\n')), [
    '[repo.hosting-spec] .devteam/app.yml enables data.postgres - the agent publishes into the shared Supabase database the sites build from, so it gets no database of its own',
  ]);
  assert.deepEqual(hostingSpecProblems([...GOOD_SPEC, 'data:', '  postgres: { enabled: false }'].join('\n')), []);
  assert.deepEqual(hostingSpecProblems(GOOD_SPEC.join('\n').replace('DATABASE_URL, ', '')), [
    "[repo.hosting-spec] the agent service's env does not list DATABASE_URL - a deploy must wait for the shared database's address",
  ]);
  assert.deepEqual(hostingSpecProblems(withOptional('DATABASE_URL')), [
    '[repo.hosting-spec] the agent service lists DATABASE_URL as optional - it cannot run without the shared database',
  ]);
});

test('an agent without the analytics server key required, or with the source map key, is caught', () => {
  assert.deepEqual(hostingSpecProblems(GOOD_SPEC.join('\n').replace(' DEVTEAM_ANALYTICS_SERVER_KEY,', '')), [
    "[repo.hosting-spec] the agent service's env does not list DEVTEAM_ANALYTICS_SERVER_KEY - a deploy must wait for Hera Analytics' values",
  ]);
  assert.deepEqual(hostingSpecProblems(withOptional('DEVTEAM_ANALYTICS_SERVER_KEY')), [
    '[repo.hosting-spec] the agent service lists DEVTEAM_ANALYTICS_SERVER_KEY as optional - a deploy must wait for it rather than run without telemetry',
  ]);
  assert.deepEqual(hostingSpecProblems(GOOD_SPEC.join('\n').replace('optionalEnv: [DEVTEAM_FLAGS_HOST, ', 'optionalEnv: [')), [
    '[repo.hosting-spec] the agent service must list DEVTEAM_FLAGS_HOST in both env and optionalEnv - the admin panel serves without it',
  ]);
  assert.deepEqual(hostingSpecProblems(withOptional('DEVTEAM_ANALYTICS_SOURCEMAP_KEY')), [
    '[repo.hosting-spec] .devteam/app.yml declares DEVTEAM_ANALYTICS_SOURCEMAP_KEY - it uploads source maps at build time and never belongs in the running agent',
  ]);
});

test('an external service no service requires is caught, and one a service requires is not', () => {
  const external = ['external:', '  web-access:', '    urlEnv: WEB_ACCESS_URL', '    credentials: [WEB_ACCESS_TOKEN]', '    services: [agent]'].join('\n');
  const problemsOf = (spec: string) => hostingSpecProblems(`${spec}\n${external}`);
  const caught = (names: string) => [
    `[repo.hosting-spec] external.web-access makes Hera refuse a deploy while that service is off or unset, but no service requires ${names} - keep an optional service to env and optionalEnv`,
  ];
  const required = GOOD_SPEC.join('\n').replace('[DATABASE_URL, ', '[WEB_ACCESS_URL, WEB_ACCESS_TOKEN, DATABASE_URL, ');
  const optional = (names: string) => required.replace('optionalEnv: [', `optionalEnv: [${names}, `);

  assert.deepEqual(problemsOf(required), []);
  assert.deepEqual(problemsOf(GOOD_SPEC.join('\n')), []);
  assert.deepEqual(problemsOf(optional('WEB_ACCESS_URL, WEB_ACCESS_TOKEN')), caught('WEB_ACCESS_URL, WEB_ACCESS_TOKEN'));
  assert.deepEqual(problemsOf(optional('WEB_ACCESS_TOKEN')), caught('WEB_ACCESS_TOKEN'));

  const worker = '  worker:\n    env: [WEB_ACCESS_URL, WEB_ACCESS_TOKEN]';
  assert.deepEqual(problemsOf(`${optional('WEB_ACCESS_URL, WEB_ACCESS_TOKEN')}\n${worker}`), []);
});

test('a search service that is missing, public, built elsewhere or compiling names into its image is caught', () => {
  const spec = GOOD_SPEC.join('\n');
  const searchService = spec.slice(spec.indexOf('  searxng:'));
  const withSearch = (service: string) => spec.replace(searchService, service);

  assert.deepEqual(hostingSpecProblems(withSearch('')), [
    "[repo.hosting-spec] .devteam/app.yml declares no searxng service - the agent's web search has nowhere to go",
  ]);
  const notPrivate = ['[repo.hosting-spec] the searxng service is not declared public: false - only the agent may reach it'];
  assert.deepEqual(hostingSpecProblems(withSearch(searchService.replace('public: false', 'public: true'))), notPrivate);
  assert.deepEqual(hostingSpecProblems(withSearch(searchService.replace('    public: false\n', ''))), notPrivate);
  assert.deepEqual(hostingSpecProblems(withSearch(searchService.replace('apps/searxng/Dockerfile', 'Dockerfile'))), [
    '[repo.hosting-spec] the searxng service is not built from apps/searxng/Dockerfile',
  ]);
  const noEmptyBuildEnv = '[repo.hosting-spec] the searxng service does not declare buildEnv: [] - nothing is compiled into its image';
  assert.deepEqual(hostingSpecProblems(withSearch(searchService.replace('buildEnv: []', 'buildEnv: [SEARXNG_SECRET]'))), [
    '[repo.hosting-spec] service searxng compiles SEARXNG_SECRET into its image - keep buildEnv empty',
    noEmptyBuildEnv,
  ]);
  assert.deepEqual(hostingSpecProblems(withSearch(searchService.replace('    buildEnv: []', ''))), [noEmptyBuildEnv]);
});

test("the search Dockerfile's final stage must run as a numeric non-root user", () => {
  const upstream = 'FROM docker.io/searxng/searxng:2026.12.12@sha256:0000';
  const message = (user: string) =>
    `[repo.hosting-spec] apps/searxng/Dockerfile's final stage runs as ${user} - set a numeric non-root USER such as USER 1000`;

  assert.deepEqual(finalUserProblems(SEARCH_DOCKERFILE, [upstream, 'USER 977:977'].join('\n')), []);
  assert.deepEqual(finalUserProblems(SEARCH_DOCKERFILE, upstream), [message('no USER')]);
  assert.deepEqual(finalUserProblems(SEARCH_DOCKERFILE, [upstream, 'USER searxng'].join('\n')), [message('searxng')]);
  assert.deepEqual(finalUserProblems(SEARCH_DOCKERFILE, [upstream, 'USER 0:0'].join('\n')), [message('0:0')]);
});

const GOOD_DOCKERFILE = [
  'FROM node:22-slim AS workspace',
  'FROM workspace AS admin',
  'RUN pnpm --filter @hulaki/admin build',
  'FROM workspace AS runtime',
  'COPY --from=admin /app/apps/admin/dist apps/admin/dist',
  'USER 1000',
];

test('a Dockerfile copying the admin dist from the build context is caught', () => {
  assert.deepEqual(dockerfileProblems(GOOD_DOCKERFILE.join('\n')), []);
  const prebuilt = GOOD_DOCKERFILE.join('\n').replace(
    'COPY --from=admin /app/apps/admin/dist apps/admin/dist',
    'COPY apps/admin/dist apps/admin/dist\nADD ./apps/admin/dist/ /app/public',
  );
  assert.deepEqual(dockerfileProblems(prebuilt), [
    '[repo.hosting-spec] Dockerfile copies the admin dist from the build context ("COPY apps/admin/dist apps/admin/dist") - build it in a stage and copy it --from that stage',
    '[repo.hosting-spec] Dockerfile copies the admin dist from the build context ("ADD ./apps/admin/dist/ /app/public") - build it in a stage and copy it --from that stage',
  ]);
});

test('a final stage without the system CA bundle is caught, and one that builds on a stage with it passes', () => {
  const install = 'RUN apt-get update \\\n  && apt-get install -y --no-install-recommends ca-certificates';
  const missing = [
    "[repo.hosting-spec] Dockerfile's final stage installs no ca-certificates - the Codex CLI needs the system CA bundle for HTTPS",
  ];
  assert.deepEqual(caCertificateProblems(GOOD_DOCKERFILE.join('\n')), missing);
  assert.deepEqual(caCertificateProblems([...GOOD_DOCKERFILE, install].join('\n')), []);
  assert.deepEqual(caCertificateProblems([GOOD_DOCKERFILE[0], install, ...GOOD_DOCKERFILE.slice(1)].join('\n')), []);
  assert.deepEqual(caCertificateProblems(['FROM node:22-slim AS admin', install, 'FROM node:22-slim AS runtime'].join('\n')), missing);
});

test('a final stage with no USER, a named user or root is caught, and a USER inherited from its base stage passes', () => {
  const withUser = (lines: string[]) => dockerfileProblems(lines.join('\n'));
  const message = (user: string) =>
    `[repo.hosting-spec] Dockerfile's final stage runs as ${user} - set a numeric non-root USER such as USER 1000`;

  assert.deepEqual(withUser(GOOD_DOCKERFILE.slice(0, -1)), [message('no USER')]);
  assert.deepEqual(withUser([...GOOD_DOCKERFILE.slice(0, -1), 'USER node']), [message('node')]);
  assert.deepEqual(withUser([...GOOD_DOCKERFILE.slice(0, -1), 'USER 0']), [message('0')]);
  assert.deepEqual(withUser(['FROM node:22-slim', 'USER 1000', 'FROM node:22-slim AS runtime']), [message('no USER')]);
  assert.deepEqual(withUser(['FROM node:22-slim AS base', 'USER 1000:1000', 'FROM base AS runtime']), []);
});

// [agent.web-search] ----------------------------------------------------------

const WEB_SEARCH_MODULE = 'tools/webSearch.ts';
const WEB_ACCESS_MODULE = 'tools/webAccess.ts';
const WEB_SERVICES = [
  {
    module: WEB_SEARCH_MODULE,
    setting: /\bSEARXNG_URL\b|\bconfig\s*\.\s*searxngUrl\b|\bsearxngUrl\b[^}]*\}\s*=\s*config\b/,
    problem: `reads the search service's address - search only through ${WEB_SEARCH_MODULE}`,
  },
  {
    module: WEB_ACCESS_MODULE,
    setting: /\bWEB_ACCESS_(?:URL|TOKEN)\b|\bconfig\s*\.\s*webAccess\b|\bwebAccess\b[^}]*\}\s*=\s*config\b/,
    problem: `reads the web access address or token - reach the service only through ${WEB_ACCESS_MODULE}`,
  },
];
/**
 * Each service's settings appear in two more places, neither a search:
 * config.ts, where every variable is read ([agent.config]), and the offline
 * test guard that clears them.
 */
const SETTINGS_FILES = new Set(['config.ts', 'lib/testOffline.ts']);

function webServiceSettingLines({ path, source }: RepoFile): string[] {
  if (SETTINGS_FILES.has(path)) return [];
  const others = WEB_SERVICES.filter(({ module }) => module !== path);
  return source
    .split('\n')
    .flatMap((line, index) =>
      others.filter(({ setting }) => setting.test(line)).map(({ problem }) => `[agent.web-search] ${path}:${index + 1} ${problem}`),
    );
}

const WEB_ACCESS_CALLERS = new Set([WEB_SEARCH_MODULE, 'tools/webpage.ts']);
const WEB_ACCESS_IMPORT = /\bfrom\s*['"][^'"]*\/webAccess\.js['"]|\bimport\(\s*['"][^'"]*\/webAccess\.js['"]/;

function webAccessImports({ path, source }: RepoFile): string[] {
  return !WEB_ACCESS_CALLERS.has(path) && WEB_ACCESS_IMPORT.test(source)
    ? [`[agent.web-search] ${path} imports the web access client - search through ${WEB_SEARCH_MODULE} and read pages through tools/webpage.ts`]
    : [];
}

test('only search and page reading use the web access client', async () => {
  assert.deepEqual((await productionSources()).flatMap(webAccessImports), []);
});

test('a module that goes to the web access client directly is caught', () => {
  assert.deepEqual(
    [
      { path: 'agents/researcher.ts', source: "import { webAccess } from '../tools/webAccess.js';" },
      { path: 'llm/searchTools.ts', source: "const { webAccess } = await import('../tools/webAccess.js');" },
      { path: 'tools/webpage.ts', source: "import { webAccess } from './webAccess.js';" },
    ].flatMap(webAccessImports),
    ['agents/researcher.ts', 'llm/searchTools.ts'].map(
      (path) =>
        `[agent.web-search] ${path} imports the web access client - search through tools/webSearch.ts and read pages through tools/webpage.ts`,
    ),
  );
});

test("only each web service's own module reads its address", async () => {
  const sources = await productionSources();
  for (const { module } of WEB_SERVICES) {
    assert.ok(sources.some(({ path }) => path === module), `[agent.web-search] found no ${module} to check`);
  }

  assert.deepEqual(sources.flatMap(webServiceSettingLines), []);
});

test('the search service address is caught however another module reaches it', () => {
  assert.deepEqual(
    [
      { path: 'agents/researcher.ts', source: 'const res = await fetch(`${config.searxngUrl}/search?q=${query}`);' },
      { path: 'tools/searx.ts', source: "import 'x';\nconst base = process.env.SEARXNG_URL ?? '';" },
      { path: 'llm/searchTools.ts', source: 'const base = config .searxngUrl;' },
      { path: WEB_SEARCH_MODULE, source: "const base = config.searxngUrl;\nthrow new MissingConfigError('SEARXNG_URL', '');" },
      { path: 'config.ts', source: "searxngUrl: baseUrl(env('SEARXNG_URL'))," },
    ].flatMap(webServiceSettingLines),
    [
      "[agent.web-search] agents/researcher.ts:1 reads the search service's address - search only through tools/webSearch.ts",
      "[agent.web-search] tools/searx.ts:2 reads the search service's address - search only through tools/webSearch.ts",
      "[agent.web-search] llm/searchTools.ts:1 reads the search service's address - search only through tools/webSearch.ts",
    ],
  );
});

test('the web access address and token are caught however another module reaches them', () => {
  const problem = 'reads the web access address or token - reach the service only through tools/webAccess.ts';
  assert.deepEqual(
    [
      { path: 'agents/researcher.ts', source: 'const res = await fetch(`${config.webAccess.url}/v1/search`);' },
      { path: 'llm/searchTools.ts', source: "import 'x';\nconst token = process.env.WEB_ACCESS_TOKEN ?? '';" },
      { path: 'agents/topicScout.ts', source: 'const { webAccess } = config;' },
      { path: WEB_SEARCH_MODULE, source: 'const base = config .webAccess.url;' },
      { path: 'tools/webpage.ts', source: 'const client = deps.webAccess ?? webAccess;' },
      { path: WEB_ACCESS_MODULE, source: 'const url = deps.url ?? config.webAccess.url;' },
      { path: 'config.ts', source: "url: baseUrl(env('WEB_ACCESS_URL'))," },
    ].flatMap(webServiceSettingLines),
    [
      `[agent.web-search] agents/researcher.ts:1 ${problem}`,
      `[agent.web-search] llm/searchTools.ts:2 ${problem}`,
      `[agent.web-search] agents/topicScout.ts:1 ${problem}`,
      `[agent.web-search] tools/webSearch.ts:1 ${problem}`,
    ],
  );
});

// [agent.public-addresses] ----------------------------------------------------

const PUBLIC_ADDRESS_MODULE = 'tools/publicAddress.ts';
/** The guard, and a test fake that reads the port its own server listens on. */
const NETWORK_IMPORTERS = new Set([PUBLIC_ADDRESS_MODULE, 'lib/telemetryIngestFake.ts']);
const GUARDED_READERS = ['tools/webpage.ts', 'tools/webPhotos.ts'];

/** An import of node:net or node:dns, however it is written. */
const NETWORK_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"`](?:node:)?(?:net|dns)(?:\/promises)?['"`]/g;
const GUARD_IMPORT = /\bfrom\s*['"][^'"]*\/publicAddress\.js['"]/;

function publicAddressProblems({ path, source }: RepoFile): string[] {
  const imports = NETWORK_IMPORTERS.has(path)
    ? []
    : [...source.matchAll(NETWORK_IMPORT)].map(
        (match) =>
          `[agent.public-addresses] ${path} imports ${match[0].replace(/^.*?['"`]/, '').replace(/['"`]$/, '')}` +
          ` - decide which addresses may be fetched only in ${PUBLIC_ADDRESS_MODULE}`,
      );
  const unguarded =
    GUARDED_READERS.includes(path) && !GUARD_IMPORT.test(source)
      ? [`[agent.public-addresses] ${path} fetches addresses from the web without the guard in ${PUBLIC_ADDRESS_MODULE}`]
      : [];
  return [...imports, ...unguarded];
}

test('only the public address guard resolves names or reads IP addresses, and the page and photo readers use it', async () => {
  const sources = await productionSources();
  for (const module of [PUBLIC_ADDRESS_MODULE, ...GUARDED_READERS]) {
    assert.ok(sources.some(({ path }) => path === module), `[agent.public-addresses] found no ${module} to check`);
  }
  assert.deepEqual(sources.flatMap(publicAddressProblems), []);
});

test('a network import outside the guard, and a reader without the guard, are caught', () => {
  const caught = [
    { path: 'tools/webPhotos.ts', source: "import { isIP } from 'node:net';\nimport { fetchPublic } from './publicAddress.js';" },
    { path: 'agents/researcher.ts', source: "const { lookup } = await import('node:dns/promises');" },
    { path: 'llm/searchTools.ts', source: "import dns from 'dns';\nconst net = require(\"net\");" },
    { path: 'tools/webpage.ts', source: "import { BOT_USER_AGENT } from '../lib/botUserAgent.js';" },
  ].flatMap(publicAddressProblems);
  const guard = `decide which addresses may be fetched only in ${PUBLIC_ADDRESS_MODULE}`;
  assert.deepEqual(caught, [
    `[agent.public-addresses] tools/webPhotos.ts imports node:net - ${guard}`,
    `[agent.public-addresses] agents/researcher.ts imports node:dns/promises - ${guard}`,
    `[agent.public-addresses] llm/searchTools.ts imports dns - ${guard}`,
    `[agent.public-addresses] llm/searchTools.ts imports net - ${guard}`,
    `[agent.public-addresses] tools/webpage.ts fetches addresses from the web without the guard in ${PUBLIC_ADDRESS_MODULE}`,
  ]);
  assert.deepEqual(
    [
      { path: PUBLIC_ADDRESS_MODULE, source: "import { BlockList, isIP } from 'node:net';\nimport { lookup } from 'node:dns/promises';" },
      { path: 'lib/telemetryIngestFake.ts', source: "import type { AddressInfo } from 'node:net';" },
      { path: 'tools/webpage.ts', source: "import { fetchPublic } from './publicAddress.js';\n// node:net is not imported" },
    ].flatMap(publicAddressProblems),
    [],
  );
});

// [repo.post-graphics] --------------------------------------------------------

const GRAPHICS_MODULE = 'apps/agent/src/content/graphics.ts';
const GRAPHIC_SITES: ReadonlyArray<{ app: string; platform: GraphicPlatform }> = [
  { app: 'apps/peakodds', platform: 'peakodds' },
  { app: 'apps/sleekdrops', platform: 'sleekdrops' },
];
const graphicSpecOf = (app: string): string => `${app}/src/lib/graphic-spec.ts`;
const graphicRendererOf = (app: string): string => `${app}/src/components/graphics/`;
const GRAPHIC_SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.js', '.mjs', '.astro']);

/** A ```graphic fence written out, in a string, a template or a regular expression. */
const GRAPHIC_FENCE_LITERAL = /(?:```|\\`\\`\\`)[ \t]*graphic\b/;
const GRAPHIC_SPEC_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"`][^'"`]*\/graphic-spec(?:\.[cm]?[jt]s)?['"`]/;
const SITE_GRAPHIC_TYPES = /export const GRAPHIC_TYPES\b[^=]*=\s*\[([^\]]*)\]/;

/** Production source in the agent and the two sites, by repository path. */
function graphicCodeFiles(): RepoFile[] {
  const roots = ['apps/agent/src/', ...GRAPHIC_SITES.map(({ app }) => `${app}/src/`)];
  return repoFilePaths()
    .filter((path) => roots.some((root) => path.startsWith(root)))
    .filter((path) => GRAPHIC_SOURCE_EXTENSIONS.has(extname(path)) && !/\.test\.[cm]?[jt]s$/.test(path))
    .map((path) => ({ path, source: readRepoFile(path) }));
}

function postGraphicsProblems(files: RepoFile[]): string[] {
  const specs = new Set(GRAPHIC_SITES.map(({ app }) => graphicSpecOf(app)));
  const fenceWriters = files
    .filter(({ path }) => path !== GRAPHICS_MODULE && !specs.has(path))
    .flatMap(({ path, source }) =>
      source.split('\n').flatMap((line, index) =>
        GRAPHIC_FENCE_LITERAL.test(line)
          ? [`[repo.post-graphics] ${path}:${index + 1} writes the graphic fence - read graphic blocks through GRAPHIC_FENCE from ${GRAPHICS_MODULE} or the site's lib/graphic-spec.ts`]
          : [],
      ),
    );
  return [...fenceWriters, ...GRAPHIC_SITES.flatMap((site) => siteGraphicProblems(site, files))];
}

function siteGraphicProblems({ app, platform }: (typeof GRAPHIC_SITES)[number], files: RepoFile[]): string[] {
  const specPath = graphicSpecOf(app);
  const spec = files.find(({ path }) => path === specPath);
  if (!spec) return [`[repo.post-graphics] ${app} has no ${specPath} mirroring ${GRAPHICS_MODULE}`];

  const problems: string[] = [];
  if (!spec.source.includes(`Mirrors ${GRAPHICS_MODULE}`)) {
    problems.push(`[repo.post-graphics] ${specPath} does not say it mirrors ${GRAPHICS_MODULE}`);
  }
  const listed = SITE_GRAPHIC_TYPES.exec(spec.source)?.[1];
  if (listed === undefined) {
    problems.push(`[repo.post-graphics] ${specPath} declares no GRAPHIC_TYPES array`);
  } else {
    const drawn = [...listed.matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1]);
    const offered: string[] = graphicTypesOn(platform);
    problems.push(
      ...drawn
        .filter((type) => !offered.includes(type))
        .map((type) => `[repo.post-graphics] ${specPath} defines ${type}, which the agent catalogue does not offer ${platform}`),
      ...offered
        .filter((type) => !drawn.includes(type))
        .map((type) => `[repo.post-graphics] ${specPath} does not define ${type}, which the agent catalogue offers ${platform}`),
    );
  }
  const renderer = graphicRendererOf(app);
  problems.push(
    ...files
      .filter(({ path }) => path.startsWith(`${app}/src/`) && !path.startsWith(`${app}/src/lib/`) && !path.startsWith(renderer))
      .filter(({ source }) => GRAPHIC_SPEC_IMPORT.test(source))
      .map(({ path }) => `[repo.post-graphics] ${path} imports graphic-spec - draw graphics only in the site's renderer, ${renderer}`),
  );
  return problems;
}

test('graphics are defined once in the agent catalogue, mirrored by each site and drawn only by its renderer', () => {
  const files = graphicCodeFiles();
  assert.ok(files.some(({ path }) => path === GRAPHICS_MODULE), `[repo.post-graphics] found no ${GRAPHICS_MODULE} to check`);
  assert.deepEqual(postGraphicsProblems(files), []);
});

test('a second fence parser, a drifted or unmarked site mirror and a second renderer are all caught', () => {
  const goodSpec = (types: string[], marker = `Mirrors ${GRAPHICS_MODULE}`) =>
    `// ${marker}\nexport const GRAPHIC_TYPES = [\n${types.map((type) => `  '${type}',`).join('\n')}\n] as const;`;
  const peakodds = graphicTypesOn('peakodds');
  const sleekdrops = graphicTypesOn('sleekdrops');
  const good: RepoFile[] = [
    { path: GRAPHICS_MODULE, source: "const OPEN = /^```graphic$/;" },
    { path: 'apps/peakodds/src/lib/graphic-spec.ts', source: goodSpec(peakodds) },
    { path: 'apps/sleekdrops/src/lib/graphic-spec.ts', source: goodSpec(sleekdrops) },
    { path: 'apps/peakodds/src/components/graphics/BarChart.astro', source: "import type { Graphic } from '@lib/graphic-spec';" },
    { path: 'apps/peakodds/src/lib/markdown.ts', source: "import { GRAPHIC_FENCE } from './graphic-spec.ts';" },
  ];
  assert.deepEqual(postGraphicsProblems(good), []);

  const bad: RepoFile[] = [
    { path: GRAPHICS_MODULE, source: '' },
    { path: 'apps/agent/src/agents/writer.ts', source: 'const block = `\\`\\`\\`graphic\\n${json}`;' },
    { path: 'apps/sleekdrops/src/lib/posts.ts', source: "if (line.startsWith('```graphic')) blocks.push(line);" },
    { path: 'apps/peakodds/src/lib/graphic-spec.ts', source: goodSpec([...peakodds.filter((type) => type !== 'callout'), 'pie-chart']) },
    { path: 'apps/sleekdrops/src/lib/graphic-spec.ts', source: goodSpec(sleekdrops, 'Mirrors the agent') },
    { path: 'apps/sleekdrops/src/components/article/Chart.astro', source: "import { type Graphic } from '../../lib/graphic-spec.ts';" },
  ];
  assert.deepEqual(postGraphicsProblems(bad), [
    `[repo.post-graphics] apps/agent/src/agents/writer.ts:1 writes the graphic fence - read graphic blocks through GRAPHIC_FENCE from ${GRAPHICS_MODULE} or the site's lib/graphic-spec.ts`,
    `[repo.post-graphics] apps/sleekdrops/src/lib/posts.ts:1 writes the graphic fence - read graphic blocks through GRAPHIC_FENCE from ${GRAPHICS_MODULE} or the site's lib/graphic-spec.ts`,
    '[repo.post-graphics] apps/peakodds/src/lib/graphic-spec.ts defines pie-chart, which the agent catalogue does not offer peakodds',
    '[repo.post-graphics] apps/peakodds/src/lib/graphic-spec.ts does not define callout, which the agent catalogue offers peakodds',
    `[repo.post-graphics] apps/sleekdrops/src/lib/graphic-spec.ts does not say it mirrors ${GRAPHICS_MODULE}`,
    "[repo.post-graphics] apps/sleekdrops/src/components/article/Chart.astro imports graphic-spec - draw graphics only in the site's renderer, apps/sleekdrops/src/components/graphics/",
  ]);

  assert.deepEqual(postGraphicsProblems([{ path: GRAPHICS_MODULE, source: '' }]), [
    `[repo.post-graphics] apps/peakodds has no apps/peakodds/src/lib/graphic-spec.ts mirroring ${GRAPHICS_MODULE}`,
    `[repo.post-graphics] apps/sleekdrops has no apps/sleekdrops/src/lib/graphic-spec.ts mirroring ${GRAPHICS_MODULE}`,
  ]);
});

// [agent.deal-store] ----------------------------------------------------------

const DEAL_STORE_MODULE = 'db/deals.ts';

/** A SQL keyword that names a table, followed by one of the deals tables. */
const DEAL_TABLE_SQL = /\b(?:FROM|INTO|UPDATE|JOIN|TABLE)\s+(?:ONLY\s+)?(?:public\.)?(deals|deal_price_checks|deal_watch_items|deal_scout_leases|deal_retailer_reads|deal_scouted_pages)\b/g;

function dealTableStatements({ path, source }: RepoFile): string[] {
  if (path === DEAL_STORE_MODULE) return [];
  return [...source.matchAll(DEAL_TABLE_SQL)].map(
    (match) =>
      `[agent.deal-store] ${path} names the ${match[1]} table in SQL (${JSON.stringify(match[0])})` +
      ` - read and write deals only through ${DEAL_STORE_MODULE}`,
  );
}

test('only the deal store has SQL on the deals tables', async () => {
  const sources = await productionSources();
  assert.ok(sources.some(({ path }) => path === DEAL_STORE_MODULE), `[agent.deal-store] found no ${DEAL_STORE_MODULE} to exempt`);
  assert.deepEqual(sources.flatMap(dealTableStatements), []);
});

test('SQL on a deals table is caught outside the deal store however it is written, and prose is not', () => {
  const caught = dealTableStatements({
    path: 'api/server.ts',
    source: [
      "await q('SELECT slug FROM deals WHERE platform_id = $1', [id]);",
      'await q(`INSERT INTO deal_price_checks (platform_id) VALUES ($1)`);',
      "await q('UPDATE public.deal_watch_items SET retailer = $2');",
      'const sql = `SELECT a.id FROM articles a\n  JOIN deals d ON d.slug = a.slug`;',
      "await q('DELETE FROM ONLY deals');",
      "await q('UPDATE deal_scout_leases SET claimed_by = NULL');",
      "await q('INSERT INTO deal_retailer_reads (retailer_id) VALUES ($1)');",
    ].join('\n'),
  });
  assert.equal(caught.length, 7);
  assert.match(caught[0], /^\[agent\.deal-store\] api\/server\.ts names the deals table/);

  assert.deepEqual(
    dealTableStatements({
      path: 'pipeline/scheduler.ts',
      source: "// Apart from deals, the scheduler picks topics.\nconst dealsSettingKey = 'deals';",
    }),
    [],
  );
  assert.deepEqual(dealTableStatements({ path: DEAL_STORE_MODULE, source: 'SELECT slug FROM deals' }), []);
});

// [agent.deal-checks] ---------------------------------------------------------

/** The deal store's calls that put a deal live or keep one live with a fresh price. */
const DEAL_GO_LIVE_CALL = /\b(publishDeal|upsertDeal|recordDealCheck)\s*\(/g;

/** What a module putting a deal live must also call: the one checks function and the one was-price rule. */
const DEAL_CHECK_CALLS = ['dealGoLiveProblems', 'backedWasPrice'] as const;

function dealCheckProblems({ path, source }: RepoFile): string[] {
  if (path === DEAL_STORE_MODULE) return [];
  const writes = [...new Set([...source.matchAll(DEAL_GO_LIVE_CALL)].map((match) => match[1]))];
  if (writes.length === 0) return [];
  return DEAL_CHECK_CALLS.filter((check) => !new RegExp(`\\b${check}\\s*\\(`).test(source)).map(
    (check) =>
      `[agent.deal-checks] ${path} calls ${writes.join(', ')} but never ${check}` +
      ' - decide a deal and its was-price through content/dealChecks.ts',
  );
}

test('every module that puts a deal live decides it through the deal checks and the was-price rule', async () => {
  const sources = await productionSources();
  const writers = sources.filter(({ source }) => source.match(DEAL_GO_LIVE_CALL) !== null).map(({ path }) => path);
  assert.ok(writers.includes('pipeline/dealScout.ts'), '[agent.deal-checks] the deal scout no longer publishes deals');
  assert.deepEqual(sources.flatMap(dealCheckProblems), []);
});

test('a module that publishes a deal without the deal checks is caught, and one that only reads deals is not', () => {
  assert.deepEqual(
    dealCheckProblems({
      path: 'pipeline/dealShortcut.ts',
      source: 'const wasPrice = backedWasPrice(checks, cents, zone);\nawait publishDeal(id, deal, zone, client);',
    }),
    [
      '[agent.deal-checks] pipeline/dealShortcut.ts calls publishDeal but never dealGoLiveProblems' +
        ' - decide a deal and its was-price through content/dealChecks.ts',
    ],
  );
  assert.equal(
    dealCheckProblems({ path: 'api/deals.ts', source: 'await recordDealCheck(id, slug, check);' }).length,
    2,
  );
  assert.deepEqual(dealCheckProblems({ path: 'api/deals.ts', source: 'await listLiveDeals(id);' }), []);
  assert.deepEqual(dealCheckProblems({ path: DEAL_STORE_MODULE, source: 'await upsertDeal(id, deal);' }), []);
});

// [agent.claude-token-pool] ---------------------------------------------------

const CLAUDE_POOL_MODULE = 'llm/claudePool.ts';

/** SQL that reaches Supabase Vault: a table or function of the vault schema, however it is spaced or quoted. */
const VAULT_SQL =
  /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|SELECT)\s+"?vault"?\s*\.|\bvault\s*\.\s*"?(?:decrypted_secrets|secrets|create_secret|update_secret)\b/gi;

/** The pool setting named outside the pool module: its key as a string, or the constant that holds it. */
const POOL_SETTING_READ = /['"`]claude_token_pool['"`]|\bCLAUDE_TOKEN_POOL_SETTING\b/g;

function claudePoolBypasses({ path, source }: RepoFile): string[] {
  if (path === CLAUDE_POOL_MODULE) return [];
  const vault = [...source.matchAll(VAULT_SQL)].map(
    (match) =>
      `[agent.claude-token-pool] ${path} reaches Vault in SQL (${JSON.stringify(match[0])})` +
      ` - read and write pool token secrets only through ${CLAUDE_POOL_MODULE}`,
  );
  const setting = [...source.matchAll(POOL_SETTING_READ)].map(
    (match) =>
      `[agent.claude-token-pool] ${path} names the claude_token_pool setting (${match[0]})` +
      ` - read and change the pool only through ${CLAUDE_POOL_MODULE}`,
  );
  return [...vault, ...setting];
}

test('only the token pool module queries Vault or reads the claude_token_pool setting', async () => {
  const sources = await productionSources();
  const poolModule = sources.find(({ path }) => path === CLAUDE_POOL_MODULE);
  assert.ok(
    poolModule && claudePoolBypasses({ path: 'llm/other.ts', source: poolModule.source }).length > 0,
    `[agent.claude-token-pool] ${CLAUDE_POOL_MODULE} no longer reads Vault and the pool setting`,
  );
  assert.deepEqual(sources.flatMap(claudePoolBypasses), []);
});

test('Vault SQL or a pool setting read outside the pool module is caught however it is written, and prose is not', () => {
  const caught = claudePoolBypasses({
    path: 'api/server.ts',
    source: [
      "await q('SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = $1', [name]);",
      'await q(`select vault.create_secret($1, $2)`, [value, name]);',
      "await q('SELECT vault.update_secret(id, $2) FROM vault.secrets WHERE name = $1');",
      'await q(\'SELECT * FROM "vault"."secrets"\');',
      "const pool = await getSharedSetting('claude_token_pool', null);",
      'await q(`UPDATE shared_settings SET value = $1 WHERE key = "claude_token_pool"`);',
      'const pool = await getSharedSetting(CLAUDE_TOKEN_POOL_SETTING, null);',
    ].join('\n'),
  });
  assert.equal(caught.length, 8);
  assert.match(caught[0], /^\[agent\.claude-token-pool\] api\/server\.ts reaches Vault in SQL/);
  assert.match(caught.at(-1) ?? '', /^\[agent\.claude-token-pool\] api\/server\.ts names the claude_token_pool setting/);

  assert.deepEqual(
    claudePoolBypasses({
      path: 'llm/index.ts',
      source: "// The pool's tokens live in Vault.\nconst vault = deps.vault; await vault.read(names);\nconst key = 'claude_token';",
    }),
    [],
  );
  assert.deepEqual(
    claudePoolBypasses({ path: CLAUDE_POOL_MODULE, source: "SELECT name FROM vault.decrypted_secrets; 'claude_token_pool'" }),
    [],
  );
});
