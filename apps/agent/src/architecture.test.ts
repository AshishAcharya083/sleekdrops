// Machine checks for the agent's project rules. Each check walks the agent's
// source with sourceFiles and is paired with a test proving it catches a
// known-bad example, so a check that silently matches nothing cannot pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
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

// [ci.site-deploys] -----------------------------------------------------------

/**
 * Every app published to Cloudflare Pages. A merge to develop publishes its dev
 * copy and a merge to main its production copy; a public site's dev copy is a
 * preview build that search engines may not index.
 */
const PAGES_SITES = [
  { app: 'apps/sleekdrops', public: true },
  { app: 'apps/peakodds', public: true },
  { app: 'apps/admin', public: false },
] as const;
const RELEASE_BRANCHES = [
  { branch: 'develop', siteEnv: 'preview' },
  { branch: 'main', siteEnv: 'production' },
] as const;
const PAGES_DEPLOY_ACTION = './.github/actions/pages-deploy';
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
  const mismatched = deploys.flatMap((deploy) =>
    deploy.pushBranches.length > 0 && !deploy.pushBranches.includes(deploy.branch)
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
  const healthy: RepoFile[] = [
    { path: 'sleekdrops-develop.yml', source: workflow('develop', job('preview', wranglerDeploy('apps/sleekdrops', 'develop'))) },
    { path: 'sleekdrops-main.yml', source: workflow('main', job('production', wranglerDeploy('apps/sleekdrops', 'main'))) },
    { path: 'peakodds-develop.yml', source: workflow('develop', job('preview', pagesDeploy('apps/peakodds', 'develop'))) },
    {
      path: 'peakodds-main.yml',
      source: workflow('main', ['  repository_dispatch:', ...job('production', pagesDeploy('apps/peakodds', 'main'))]),
    },
    { path: 'admin-develop.yml', source: workflow('develop', job(null, pagesDeploy('apps/admin', 'develop'))) },
    { path: 'admin-main.yml', source: workflow('main', job(null, pagesDeploy('apps/admin', 'main'))) },
  ];
  assert.deepEqual(siteDeployProblems(healthy), []);

  const broken: RepoFile[] = [
    { path: 'sleekdrops-develop.yml', source: workflow('develop', job('production', wranglerDeploy('apps/sleekdrops', 'develop'))) },
    { path: 'sleekdrops-main.yml', source: workflow('main', job(null, wranglerDeploy('apps/sleekdrops', 'main'))) },
    {
      path: 'peakodds-develop.yml',
      source: workflow('develop', ['  repository_dispatch:', ...job('preview', pagesDeploy('apps/peakodds', 'develop'))]),
    },
    { path: 'peakodds-main.yml', source: workflow('main', job('production', pagesDeploy('apps/peakodds', 'main'))) },
    { path: 'admin-develop.yml', source: workflow('develop', job(null, pagesDeploy('apps/admin', 'main'))) },
  ];
  assert.deepEqual(siteDeployProblems(broken), [
    '[ci.site-deploys] no workflow deploys apps/admin with --branch=develop on a push to develop' +
      ' - every Pages site publishes develop to its dev copy and main to production',
    '[ci.site-deploys] no workflow deploys apps/admin with --branch=main on a push to main' +
      ' - every Pages site publishes develop to its dev copy and main to production',
    '[ci.site-deploys] admin-develop.yml deploys apps/admin with --branch=main on a push to develop - deploy each branch under its own name',
    '[ci.site-deploys] sleekdrops-develop.yml builds apps/sleekdrops for --branch=develop with PUBLIC_SITE_ENV production' +
      ' - set PUBLIC_SITE_ENV: preview, since only the production build may be indexed',
    '[ci.site-deploys] sleekdrops-main.yml builds apps/sleekdrops for --branch=main with PUBLIC_SITE_ENV nothing' +
      ' - set PUBLIC_SITE_ENV: production, since only the production build may be indexed',
    '[ci.site-deploys] peakodds-develop.yml runs on a push to develop and on repository_dispatch - content rebuilds reach production only',
  ]);
});
