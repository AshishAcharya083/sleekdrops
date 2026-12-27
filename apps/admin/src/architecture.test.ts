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
//
// [admin.ui-primitives]: agent session rows are drawn only by SessionTable in
// components.tsx, so every tab rates a run against the same stage budgets. A
// page that still draws its own session rows is listed below until its own
// redesign moves it and drops it from the list. Every sessionBudgetSeconds
// call passes the budgets it was given.
//
// [admin.styling]: every colour in an admin stylesheet reads from a custom
// property, so a colour literal is written only as a token's value. Every
// @media width the shell's own rules use comes from the named set in
// breakpoints.ts (the older ad-hoc widths elsewhere move onto it later).
//
// [admin.stacked-rows]: a dense table reflows into stacked cards below the
// tablet breakpoint (or the wide one, with stack="wide") only through the
// .table-stack family, declared in styles.css and switched on only by
// ScrollTable's stack option. Every cell of a stacked ScrollTable carries
// data-label; the Published and Topics tabs keep no media query or browser
// confirm box of their own.
//
// [admin.operator-session]: the panel creates and uses its Supabase client only
// in auth.ts, which owns the operator's sign-in, sign-out, session and access
// token; api.ts takes the token from there. No other module imports a Supabase
// package, and no module keeps the retired shared admin token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BREAKPOINTS } from './breakpoints.ts';
import { mediaBlocks } from './source-test.ts';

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
const STYLESHEET_EXTENSIONS = new Set(['.css']);
const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|(?<![\w-])(?:white|black)(?![\w-])/i;
const DECLARATION = /([-\w]+)\s*:\s*([^;{}]*)/g;
const SHELL_SELECTOR = /\.(?:shell|wrap|main|topbar|topbar-row|brand|brand-mark|site-pill|site-switch|swatch|account|account-email|gate|gate-card|tab-bar)(?![\w-])/;

/** The panel's files under `directory` with one of `extensions`, tests left out: they name what they check for. */
async function sourceFiles(
  directory: string = SRC_ROOT,
  extensions: ReadonlySet<string> = SOURCE_EXTENSIONS,
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(path, extensions);
      const isSource = extensions.has(extname(entry.name)) && !entry.name.endsWith('.test.ts');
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

/** The pages that still draw agent session rows of their own, until their redesign cards move them onto SessionTable. */
const PAGE_LOCAL_SESSION_ROWS = new Set(['pages/Pipeline.tsx']);
/** Where session rows may be drawn: SessionTable and the pure module that holds its cell text. */
const SESSION_TABLE_MODULES = new Set(['components.tsx', 'session-columns.ts']);
/** What only a session row carries: its elapsed band against a stage budget, or the topic-search article cell. */
const SESSION_ROW_MARK = /\bsessionBudgetSeconds\(|'topic search'/;
const SESSION_BUDGET_CALL = /\bsessionBudgetSeconds\(/g;

/** The arguments of the call whose opening parenthesis is at `open` in `source`, split at its top-level commas. */
function callArguments(source: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let at = open; at < source.length; at += 1) {
    const char = source[at];
    if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) {
      depth -= 1;
      if (depth === 0) {
        args.push(source.slice(start, at));
        break;
      }
    } else if (char === ',' && depth === 1) {
      args.push(source.slice(start, at));
      start = at + 1;
    }
  }
  return args.map((arg) => arg.trim()).filter((arg) => arg !== '');
}

/** The [admin.ui-primitives] session-table breaches in `source`, a module at `path` relative to src. */
function sessionTableBreaches(path: string, source: string): string[] {
  const local = !SESSION_TABLE_MODULES.has(path) && SESSION_ROW_MARK.test(source);
  const budgetCalls = [...source.matchAll(SESSION_BUDGET_CALL)].flatMap((call) =>
    callArguments(source, call.index + call[0].length - 1).length === 2
      ? []
      : [
          `[admin.ui-primitives] ${path}:${lineAt(source, call.index)} calls sessionBudgetSeconds without the budgets - pass the stage budgets the agent reported`,
        ],
  );
  return [
    ...(local && !PAGE_LOCAL_SESSION_ROWS.has(path)
      ? [`[admin.ui-primitives] ${path} draws agent session rows itself - render them through SessionTable in components.tsx`]
      : []),
    ...budgetCalls,
  ];
}

test('agent session rows are drawn only through SessionTable, always with the budgets', async () => {
  const files = await sourceFiles();
  const sources = await Promise.all(
    files.map(async (file) => ({ path: relative(SRC_ROOT, file).split('\\').join('/'), source: await readFile(file, 'utf8') })),
  );
  const sessions = sources.find(({ path }) => path === 'pages/Sessions.tsx');
  assert.ok(sessions, 'found no Sessions tab to check');
  assert.match(sessions.source, /<SessionTable\b/, '[admin.ui-primitives] the Sessions tab renders its rows through SessionTable');
  assert.deepEqual(sources.flatMap(({ path, source }) => sessionTableBreaches(path, source)), []);
});

test('a page-local session table or a budget call without budgets is caught', () => {
  const pageRows = "<td>{s.article_title ?? (s.scout_run_id ? 'topic search' : '—')}</td>";
  assert.match(sessionTableBreaches('pages/Sessions.tsx', pageRows).join('\n'), /^\[admin\.ui-primitives\] pages\/Sessions\.tsx draws agent session rows itself/);
  const bareCalls = [
    'budgetSeconds={sessionBudgetSeconds(s)}',
    'budgetSeconds={sessionBudgetSeconds(\n  s,\n)}',
    'const b = sessionBudgetSeconds(pick(s, 1));',
  ];
  for (const call of bareCalls) {
    assert.match(
      sessionTableBreaches('components.tsx', call).join('\n'),
      /^\[admin\.ui-primitives\] components\.tsx:1 calls sessionBudgetSeconds without the budgets/,
      call,
    );
  }
  // SessionTable itself, a listed page with or without its own rows and a call with the budgets are all fine.
  assert.deepEqual(sessionTableBreaches('pages/Overview.tsx', '<SessionTable sessions={rows} />'), []);
  assert.deepEqual(sessionTableBreaches('components.tsx', 'budgetSeconds={sessionBudgetSeconds(session, budgets)}'), []);
  assert.deepEqual(sessionTableBreaches('pages/Pipeline.tsx', 'sessionBudgetSeconds(s, budgets ?? null)'), []);
});

/** `css` with each comment blanked out, newlines kept so line numbers still hold. */
const withoutComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));

const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length;

/** The [admin.styling] colour literals in `css`, a stylesheet at `path` relative to src. */
function colourLiteralBreaches(path: string, css: string): string[] {
  const source = withoutComments(css);
  return [...source.matchAll(DECLARATION)].flatMap((declaration) => {
    const [, property, value] = declaration;
    if (property.startsWith('--') || !COLOUR_LITERAL.test(value)) return [];
    return [
      `[admin.styling] ${path}:${lineAt(source, declaration.index)} writes a colour literal in ${property} - read it from a token in styles.css :root`,
    ];
  });
}

/** The [admin.styling] shell @media widths in `css` that are not in the named breakpoint set. */
function shellBreakpointBreaches(path: string, css: string): string[] {
  const named = Object.values(BREAKPOINTS);
  const allowed = new Set<number>([...named, ...named.map((width) => width + 1)]);
  return mediaBlocks(withoutComments(css))
    .filter((block) => SHELL_SELECTOR.test(block.body))
    .flatMap((block) =>
      block.widths
        .filter((width) => !allowed.has(width))
        .map(
          (width) =>
            `[admin.styling] ${path}:${block.line} sizes the shell at ${width}px - use a width from BREAKPOINTS in breakpoints.ts`,
        ),
    );
}

async function stylesheetBreaches(check: (path: string, css: string) => string[]): Promise<string[]> {
  const files = await sourceFiles(SRC_ROOT, STYLESHEET_EXTENSIONS);
  assert.ok(files.some((file) => file.endsWith('styles.css')), 'found no styles.css to check');
  const breaches = await Promise.all(
    files.map(async (file) => check(relative(SRC_ROOT, file).split('\\').join('/'), await readFile(file, 'utf8'))),
  );
  return breaches.flat();
}

test('every admin colour reads from a token', async () => {
  assert.deepEqual(await stylesheetBreaches(colourLiteralBreaches), []);
});

test('a colour literal outside a token is caught however it is written', () => {
  const bad = [
    '.badge.red { background: rgba(244, 100, 125, 0.14); }',
    '.x {\n  color: #b9c6ff;\n}',
    '.x { border: 1px solid #FFF; }',
    '.x { box-shadow: 0 0 0 3px hsl(220 80% 50%); }',
    '.x { color: white; }',
  ];
  for (const css of bad) {
    assert.match(colourLiteralBreaches('offers.css', css).join('\n'), /^\[admin\.styling\] offers\.css:\d+ writes a colour literal/, css);
  }
  assert.match(colourLiteralBreaches('styles.css', bad[1]).join('\n'), /styles\.css:2 /, 'the breach names its line');
  // Tokens hold the literals; everything else names them.
  assert.deepEqual(colourLiteralBreaches('styles.css', ':root { --red: #b3261e; --border: rgba(21, 20, 18, 0.14); }'), []);
  assert.deepEqual(colourLiteralBreaches('styles.css', '.x { white-space: nowrap; color: var(--red); }'), []);
  assert.deepEqual(colourLiteralBreaches('styles.css', '/* was #f4647d */ .x { color: var(--red); }'), []);
});

test("the shell's media queries use the named breakpoints", async () => {
  assert.deepEqual(await stylesheetBreaches(shellBreakpointBreaches), []);
});

test('a shell media query at an unnamed width is caught', () => {
  const bad = [
    '@media (max-width: 880px) { .account { order: 3; } }',
    '@media (min-width: 1000px) { .tab-bar { gap: 0 32px; } }',
    '@media (max-width: 480px) { .shell { --gutter: 14px; } }',
  ];
  for (const css of bad) {
    assert.match(shellBreakpointBreaches('styles.css', css).join('\n'), /^\[admin\.styling\] styles\.css:1 sizes the shell at \d+px/, css);
  }
  assert.deepEqual(shellBreakpointBreaches('styles.css', '@media (max-width: 900px) { .account { order: 3; } }'), []);
  assert.deepEqual(shellBreakpointBreaches('styles.css', '@media (min-width: 521px) { .topbar { position: sticky; } }'), []);
  // Older widths outside the shell are left to the rules compliance task.
  assert.deepEqual(shellBreakpointBreaches('styles.css', '@media (max-width: 760px) { .stage-row { row-gap: 6px; } }'), []);
});

const STACK_CLASS = 'table-stack';
const STACK_STYLESHEET = 'styles.css';
const STACK_COMPONENTS = 'components.tsx';
/** A `<ScrollTable ... stack ...>` opening tag; `stackLayout` alone does not stack. */
const STACKED_SCROLL_TABLE = /<ScrollTable\b[^>]*\sstack(?=[\s=/>])[^>]*>/g;
const TABLE_CELL = /<td\b[^>]*>/g;
const PUBLISHED_PAGE = 'pages/Published.tsx';
const TOPICS_PAGE = 'pages/Topics.tsx';
/** The tabs whose tables stack, which reflow only through the family. */
const STACKED_PAGES = new Set([PUBLISHED_PAGE, TOPICS_PAGE]);

/** The body of the function `name` in `source`, from its declaration to the next top-level declaration. */
function functionBody(source: string, name: string): string {
  const start = source.indexOf(`export function ${name}(`);
  if (start === -1) return '';
  const next = source.slice(start + 1).search(/\n(?:export )?(?:function|const|interface|type) /);
  return next === -1 ? source.slice(start) : source.slice(start, start + 1 + next);
}

/** The [admin.stacked-rows] breaches in `source`, a file at `path` relative to src. */
function stackedRowBreaches(path: string, source: string): string[] {
  const text = path.endsWith('.css') ? withoutComments(source) : source;
  const breaches: string[] = [];
  if (path.endsWith('.css') && path !== STACK_STYLESHEET && text.includes(STACK_CLASS)) {
    breaches.push(`[admin.stacked-rows] ${path}:${lineAt(text, text.indexOf(STACK_CLASS))} styles .${STACK_CLASS} - the family lives only in styles.css`);
  }
  if (path.endsWith('.tsx')) {
    const allowed = path === STACK_COMPONENTS ? functionBody(text, 'ScrollTable') : '';
    const outside = text.replace(allowed, '');
    if (outside.includes(STACK_CLASS)) {
      breaches.push(
        `[admin.stacked-rows] ${path}:${lineAt(outside, outside.indexOf(STACK_CLASS))} writes ${STACK_CLASS} - switch it on with <ScrollTable stack>`,
      );
    }
    for (const table of text.matchAll(STACKED_SCROLL_TABLE)) {
      const close = text.indexOf('</ScrollTable>', table.index);
      const body = text.slice(table.index, close === -1 ? undefined : close);
      for (const cell of body.matchAll(TABLE_CELL)) {
        if (!/\bdata-label=/.test(cell[0])) {
          breaches.push(`[admin.stacked-rows] ${path}:${lineAt(text, table.index + cell.index)} renders a stacked-table cell with no data-label`);
        }
      }
    }
  }
  if (STACKED_PAGES.has(path)) {
    if (/@media\b/.test(text)) breaches.push(`[admin.stacked-rows] ${path} writes its own @media query - the table reflows through .${STACK_CLASS}`);
    if (/\bwindow\.confirm\(/.test(text)) breaches.push(`[admin.stacked-rows] ${path} asks with window.confirm - use ConfirmDialog`);
  }
  return breaches;
}

test('stacked rows come only from the .table-stack family through ScrollTable', async () => {
  const files = [...(await sourceFiles(SRC_ROOT, new Set(['.tsx']))), ...(await sourceFiles(SRC_ROOT, STYLESHEET_EXTENSIONS))];
  const read = async (file: string) => ({ path: relative(SRC_ROOT, file).split('\\').join('/'), source: await readFile(file, 'utf8') });
  const sources = await Promise.all(files.map(read));
  const components = sources.find((file) => file.path === STACK_COMPONENTS);
  assert.ok(components, 'found no components.tsx to check');
  assert.match(functionBody(components.source, 'ScrollTable'), /table-stack/, '[admin.stacked-rows] ScrollTable switches the family on');
  for (const page of STACKED_PAGES) {
    assert.ok(sources.some((file) => file.path === page), `found no ${page} to check`);
  }
  assert.deepEqual(
    sources.flatMap((file) => stackedRowBreaches(file.path, file.source)),
    [],
  );
});

test('a stacked-row breach is caught however it is written', () => {
  const bad: [string, string][] = [
    ['betting-links.css', '@media (max-width: 900px) {\n  .table-stack tr { display: flex; }\n}'],
    ['pages/Sessions.tsx', '<div className="card table-scroll table-stack" tabIndex={0}>'],
    ['pages/Sessions.tsx', '<ScrollTable label="Sessions" stack>\n<tr><td data-label="Agent">a</td><td>b</td></tr>\n</ScrollTable>'],
    ['components.tsx', '<ScrollTable label={label} stack stackLayout="grid">\n<td className="stack-lead">a</td>\n</ScrollTable>'],
    ['components.tsx', "export function SessionTable() {\n  return <div className={'table-stack'} />;\n}"],
    [PUBLISHED_PAGE, "if (!window.confirm('Delete?')) return;"],
    [PUBLISHED_PAGE, 'const css = `@media (max-width: 900px) { td { display: block; } }`;'],
    [TOPICS_PAGE, '<ScrollTable label="Decided topics" stack="wide">\n<td data-label="Topic">a</td><td>b</td>\n</ScrollTable>'],
    [TOPICS_PAGE, 'const css = `@media (max-width: 1040px) { td { display: block; } }`;'],
    [TOPICS_PAGE, "if (!window.confirm('Approve?')) return;"],
  ];
  for (const [path, source] of bad) {
    assert.match(stackedRowBreaches(path, source).join('\n'), /^\[admin\.stacked-rows\] /, `${path}: ${source}`);
  }
  // The family's own sheet, ScrollTable itself and a fully labelled stacked table pass.
  assert.deepEqual(stackedRowBreaches('styles.css', '.table-stack td.stack-media { flex: none; }'), []);
  assert.deepEqual(stackedRowBreaches('betting-links.css', '/* .table-stack */'), []);
  assert.deepEqual(
    stackedRowBreaches(
      'components.tsx',
      "export function ScrollTable() {\n  return <div className={`card table-scroll${stack ? ' table-stack' : ''}`} />;\n}\nexport function StaleNote() {}",
    ),
    [],
  );
  assert.deepEqual(
    stackedRowBreaches('components.tsx', '<ScrollTable label={label} stack stackLayout="grid">\n<td className="mono stack-lead" data-label="Agent">a</td>\n</ScrollTable>'),
    [],
  );
  assert.deepEqual(
    stackedRowBreaches(TOPICS_PAGE, '<ScrollTable label="Decided topics" stack="wide">\n<td className="stack-lead" data-label="Topic">a</td>\n</ScrollTable>'),
    [],
  );
  // A table that still scrolls sideways needs no labels, even beside a stacked one.
  assert.deepEqual(stackedRowBreaches('pages/BettingLinks.tsx', '<ScrollTable label="Links">\n<td>a</td>\n</ScrollTable>'), []);
  assert.deepEqual(
    stackedRowBreaches('components.tsx', '<ScrollTable label="A" stack>\n<td data-label="X">a</td>\n</ScrollTable>\n<ScrollTable label="B">\n<td>b</td>\n</ScrollTable>'),
    [],
  );
});

// ── [admin.operator-session] ────────────────────────────────────────────────

const OPERATOR_SESSION_MODULE = 'auth.ts';
const SUPABASE_PACKAGE = /['"`]@supabase\/[\w.-]+['"`]/;
const RETIRED_ADMIN_TOKEN = /\bsleekdrops_admin_token\b|\bADMIN_TOKEN\b/;

/** The [admin.operator-session] breaches in `source`, a module at `path` relative to src. */
function operatorSessionBreaches(path: string, source: string): string[] {
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    return [
      ...(path !== OPERATOR_SESSION_MODULE && SUPABASE_PACKAGE.test(line)
        ? [`[admin.operator-session] ${at} imports Supabase - only ${OPERATOR_SESSION_MODULE} may; use operatorSession from there`]
        : []),
      ...(RETIRED_ADMIN_TOKEN.test(line)
        ? [`[admin.operator-session] ${at} keeps the shared admin token - operators sign in with Google through ${OPERATOR_SESSION_MODULE}`]
        : []),
    ];
  });
}

test('the Supabase client lives only in auth.ts and no module keeps an admin token', async () => {
  const files = await sourceFiles();
  assert.ok(files.some((file) => file.endsWith(OPERATOR_SESSION_MODULE)), 'found no auth.ts to check around');
  const breaches = (
    await Promise.all(
      files.map(async (file) =>
        operatorSessionBreaches(relative(SRC_ROOT, file).split('\\').join('/'), await readFile(file, 'utf8')),
      ),
    )
  ).flat();
  assert.deepEqual(breaches, []);
});

test('a Supabase import outside auth.ts or a stored admin token is caught however it is written', () => {
  const bad = [
    "import { createClient } from '@supabase/supabase-js';",
    'import type { Session } from "@supabase/supabase-js";',
    "const { createClient } = await import('@supabase/supabase-js');",
    "import { AuthClient } from '@supabase/auth-js';",
    "localStorage.setItem('sleekdrops_admin_token', token);",
  ];
  for (const line of bad) {
    assert.match(
      operatorSessionBreaches('pages/Settings.tsx', line).join('\n'),
      /^\[admin\.operator-session\] pages\/Settings\.tsx:1 /,
      line,
    );
  }
  // auth.ts owns the client, and still may not keep the retired token.
  assert.deepEqual(operatorSessionBreaches(OPERATOR_SESSION_MODULE, bad[0]), []);
  assert.equal(operatorSessionBreaches(OPERATOR_SESSION_MODULE, bad[4]).length, 1);
});
