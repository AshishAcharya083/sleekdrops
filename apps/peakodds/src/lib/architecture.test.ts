// The PeakOdds site is a gambling site, so nothing from SleekDrops' apps - its
// affiliate links, go-links, ads and sponsored-link rules above all - may
// reach it. Apps share no code by import ([repo.app-boundaries]); this test
// holds apps/peakodds to that, and holds every read of a shared content table
// to the filters in content-source.ts ([peakodds.content-source]).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);
const APP_ROOT = resolve(dirname(THIS_FILE), '../..');
const WORKFLOWS_ROOT = resolve(APP_ROOT, '../../.github/workflows');
const SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.mjs', '.js', '.astro']);
const WORKFLOW_EXTENSIONS = new Set(['.yml', '.yaml']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.astro', '.content-cache', '.wrangler']);
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
const WORKSPACE_PACKAGE = /^@hulaki\//;

/** The import specifiers in `source` that reach outside apps/peakodds, for a file at `file`. */
function importsLeavingApp(file: string, source: string): string[] {
  return [...source.matchAll(SPECIFIER)]
    .map((match) => match[1])
    .filter((specifier) => {
      if (WORKSPACE_PACKAGE.test(specifier)) return true;
      if (/(?:^|\/)apps\//.test(specifier)) return true;
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) return false;
      const target = resolve(dirname(file), specifier);
      return target !== APP_ROOT && !target.startsWith(APP_ROOT + sep);
    });
}

// content-source.ts owns the platform id, and its sibling test pins the same
// literal the agent's PeakOdds platform test does.
const CONTENT_SOURCE_FILES = new Set(['src/lib/content-source.ts', 'src/lib/content-source.test.ts']);
const RETIRED_SUPABASE_SETTING = /\bPEAKODDS_SUPABASE_\w*/;
const PLATFORM_LITERAL = /(['"`])peakodds\1/;
const PLATFORM_FILTER = /\bplatform_id(?:=|['"`]?\s*[:,]\s*['"`]eq\.)/;

/**
 * The [peakodds.content-source] breaches in `source`, a file at `file`: a
 * retired PEAKODDS_SUPABASE_* setting anywhere, and a 'peakodds' platform
 * literal or a platform_id filter outside content-source.ts.
 */
function contentSourceBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file);
  const ownsPlatformId = CONTENT_SOURCE_FILES.has(path.split(sep).join('/'));
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    const setting = RETIRED_SUPABASE_SETTING.exec(line)?.[0];
    return [
      ...(setting ? [`[peakodds.content-source] ${at} names ${setting} - read SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY`] : []),
      ...(!ownsPlatformId && PLATFORM_LITERAL.test(line)
        ? [`[peakodds.content-source] ${at} writes the 'peakodds' platform id - import PEAKODDS_PLATFORM_ID from src/lib/content-source.ts`]
        : []),
      ...(!ownsPlatformId && PLATFORM_FILTER.test(line)
        ? [`[peakodds.content-source] ${at} writes a platform_id filter - take it from src/lib/content-source.ts`]
        : []),
    ];
  });
}

async function sourceFiles(directory: string, extensions: ReadonlySet<string> = SOURCE_EXTENSIONS): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sourceFiles(path, extensions);
      return extensions.has(extname(entry.name)) ? [path] : [];
    }),
  );
  return nested.flat();
}

test('no PeakOdds module imports from another app', async () => {
  // This file is left out: its examples below are imports of other apps.
  const files = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  assert.ok(files.length > 0, 'found no source files to check');
  const leaks = (
    await Promise.all(
      files.map(async (file) =>
        importsLeavingApp(file, await readFile(file, 'utf8')).map(
          (specifier) => `${relative(APP_ROOT, file)} imports ${specifier}`,
        ),
      ),
    )
  ).flat();
  assert.deepEqual(leaks, []);
});

test('an import of another app is caught however it is written', () => {
  const file = join(APP_ROOT, 'src/pages/[edition]/index.astro');
  assert.deepEqual(
    importsLeavingApp(
      file,
      [
        "import Verdict from '../../../../sleekdrops/src/components/article/Verdict.astro';",
        "import { goHref } from '@hulaki/sleekdrops/src/lib/affiliates';",
        "const ads = await import('../../../../sleekdrops/src/lib/ads.ts');",
        "import '/home/dev/sleekdrops/apps/sleekdrops/src/styles/global.css';",
        "import { getEditionPosts } from '@lib/posts';",
        "import { EDITIONS } from '../../data/editions.ts';",
        "import { createMarkdownProcessor } from '@astrojs/markdown-remark';",
      ].join('\n'),
    ),
    [
      '../../../../sleekdrops/src/components/article/Verdict.astro',
      '@hulaki/sleekdrops/src/lib/affiliates',
      '../../../../sleekdrops/src/lib/ads.ts',
      '/home/dev/sleekdrops/apps/sleekdrops/src/styles/global.css',
    ],
  );
});

test('every read of a shared content table takes its PeakOdds filter from content-source.ts', async () => {
  // This file is left out: its examples below are the breaches it looks for.
  const appFiles = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  const workflows = await sourceFiles(WORKFLOWS_ROOT, WORKFLOW_EXTENSIONS);
  assert.ok(appFiles.length > 0 && workflows.length > 0, 'found no source files or workflows to check');
  const breaches = (
    await Promise.all(
      [...appFiles, ...workflows].map(async (file) => contentSourceBreaches(file, await readFile(file, 'utf8'))),
    )
  ).flat();
  assert.deepEqual(breaches, []);
});

test('a stray platform filter, platform id or retired Supabase setting is caught however it is written', () => {
  const fetcher = join(APP_ROOT, 'src/lib/fetch-affiliate-links.ts');
  assert.deepEqual(
    contentSourceBreaches(
      fetcher,
      [
        "const url = `${base}/rest/v1/affiliate_links?platform_id=eq.peakodds`;",
        "const query = new URLSearchParams({ platform_id: 'eq.peakodds' });",
        "query.set('platform_id', `eq.${site}`);",
        'const site = "peakodds";',
        'const url = env.PEAKODDS_SUPABASE_URL;',
        "import { affiliateLinksFilter, PEAKODDS_PLATFORM_ID } from './content-source.ts';",
        "const row = { platform_id: PEAKODDS_PLATFORM_ID, slug: 'peakodds-guide' };",
      ].join('\n'),
    ),
    [
      "[peakodds.content-source] src/lib/fetch-affiliate-links.ts:1 writes a platform_id filter - take it from src/lib/content-source.ts",
      "[peakodds.content-source] src/lib/fetch-affiliate-links.ts:2 writes a platform_id filter - take it from src/lib/content-source.ts",
      "[peakodds.content-source] src/lib/fetch-affiliate-links.ts:3 writes a platform_id filter - take it from src/lib/content-source.ts",
      "[peakodds.content-source] src/lib/fetch-affiliate-links.ts:4 writes the 'peakodds' platform id - import PEAKODDS_PLATFORM_ID from src/lib/content-source.ts",
      '[peakodds.content-source] src/lib/fetch-affiliate-links.ts:5 names PEAKODDS_SUPABASE_URL - read SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY',
    ],
  );
  const workflow = join(WORKFLOWS_ROOT, 'deploy-peakodds.yml');
  assert.deepEqual(
    contentSourceBreaches(workflow, '      PEAKODDS_SUPABASE_PUBLISHABLE_KEY: ${{ vars.PEAKODDS_SUPABASE_PUBLISHABLE_KEY }}'),
    [
      '[peakodds.content-source] ../../.github/workflows/deploy-peakodds.yml:1 names PEAKODDS_SUPABASE_PUBLISHABLE_KEY - read SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY',
    ],
  );
  assert.deepEqual(
    contentSourceBreaches(join(APP_ROOT, 'src/lib/content-source.ts'), "const PLATFORM_FILTER = 'platform_id=eq.peakodds';"),
    [],
  );
});
