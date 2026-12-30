// The PeakOdds site is a gambling site, so nothing from SleekDrops' apps - its
// affiliate links, go-links, ads and sponsored-link rules above all - may
// reach it. Apps share no code by import ([repo.app-boundaries]); this test
// holds apps/peakodds to that, holds every read of a shared content table to
// the filters in content-source.ts ([peakodds.content-source]), and keeps
// PeakOdds' own go-link code in its /go/ redirect modules while ad code stays
// out of the site and the offer card's partner link is its one paid link
// ([peakodds.monetisation]). Offers, the open ad space and paid links are drawn
// only in components/offers ([peakodds.offer-cards]), only the Copy script
// reaches the clipboard ([peakodds.copy-button]), and only HelpStrip reads the
// 18+ help strips ([peakodds.help-strip]).
// It also keeps the analytics SDK behind the one module that loads it after
// consent, and every event behind trackEvent ([peakodds.analytics-events]),
// and the app_source label in the one APP_SOURCE constant
// ([repo.analytics-app-source]). And it keeps every Pages Function's telemetry
// behind the one build-configured, never-awaited sink
// ([peakodds.function-telemetry]). It keeps a post's sources to one parser,
// one list and one citation linker ([peakodds.post-sources]), and the
// inner-page masthead and the ticket-stub post card in their one component
// each ([peakodds.listing-blocks]), and every post's picture in PostArtwork
// ([peakodds.post-picture]). And it keeps competitor names, promises
// and bonus or promotion wording out of the calculator copy
// ([peakodds.calculator-copy]).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BETTING_COUNTRIES } from '../data/betting-apps.ts';

const THIS_FILE = fileURLToPath(import.meta.url);
const APP_ROOT = resolve(dirname(THIS_FILE), '../..');
const WORKFLOWS_ROOT = resolve(APP_ROOT, '../../.github/workflows');
const SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.mjs', '.js', '.astro']);
const WORKFLOW_EXTENSIONS = new Set(['.yml', '.yaml']);
// functions/_data holds the links module each build generates from database
// rows, which is data, not code.
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.astro', '.content-cache', '.wrangler', '_data']);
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

// The only files that may hold go-link code: the /go/<slug> redirect and its
// rule, the build's affiliate_links read (with the filter content-source.ts
// owns), its missing-slug check, the generator of the redirect's links, and
// the offers module that turns betting links into Ad-labelled partner offers.
const GO_LINK_FILES = new Set([
  'functions/go/[slug].js',
  'src/lib/go-redirect.ts',
  'src/lib/go-redirect.test.ts',
  'scripts/fetch-content.mjs',
  'src/lib/content-source.ts',
  'src/lib/fetch-affiliate-links.ts',
  'src/lib/fetch-affiliate-links.test.ts',
  'src/lib/unresolved-go-links.ts',
  'src/lib/unresolved-go-links.test.ts',
  'src/lib/affiliate-links-module.ts',
  'src/lib/affiliate-links-module.test.ts',
  'src/lib/offers.ts',
  'src/lib/offers.test.ts',
]);
// A /go/ path, a go-link helper or type (goRedirect, goPath, isGoSlug, findGoLink,
// GoLinkRow, unresolvedGoLinks, GO_LINKS), or the redirect modules and the
// affiliate_links table they are named for (go-redirect, unresolved-go-links,
// affiliate-links-module, fetch-affiliate-links).
const GO_LINK_CODE =
  /\/go\/|\b(?:find|is|unresolved)?go(?:Href|Links?|LinkRow|Path|Redirect|Slugs?)\b|\bGO_(?:LINKS?|SLUGS?)\b|\bgo-redirect\b|\bunresolved-go-links\b|\baffiliate[-_]links\b/i;
const AD_CODE = /adsense|adsbygoogle|googletag|doubleclick|mediavine|\bAdUnit\b|\bdata-ad-|\bads\.txt\b/i;
const SPONSORED_CODE = /\bsponsor/i;
// The offer card is the one paid link on the site: it marks its partner link
// rel="sponsored" and reads the offer's href as the offers module built it.
// A /go/ literal or a go-link helper is still go-link code there.
const OFFER_CARD = 'src/components/offers/OfferCard.astro';

/**
 * The [peakodds.monetisation] breaches in `source`, a file at `file`: go-link
 * code outside GO_LINK_FILES, and ad or sponsored-link code anywhere but the
 * offer card's partner link.
 */
function monetisationBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file);
  const holdsGoLinks = GO_LINK_FILES.has(path.split(sep).join('/'));
  const isOfferCard = path.split(sep).join('/') === OFFER_CARD;
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    // Allow only the Google Analytics loader URL in the consented adapter.
    // The publisher ads API (googletag), ad tags and other loaders remain forbidden.
    const checkAds = path.split(sep).join('/') === 'src/lib/google-analytics.ts'
      ? line.replace("https://www.googletagmanager.com/gtm.js?id=", '')
      : line;
    return [
      ...(!holdsGoLinks && GO_LINK_CODE.test(line)
        ? [`[peakodds.monetisation] ${at} has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts`]
        : []),
      ...(AD_CODE.test(checkAds) ? [`[peakodds.monetisation] ${at} has ad code - PeakOdds carries no ads`] : []),
      ...(!isOfferCard && SPONSORED_CODE.test(line)
        ? [`[peakodds.monetisation] ${at} has sponsored-link code - only the partner link in ${OFFER_CARD} is a paid link`]
        : []),
    ];
  });
}

const ANALYTICS_SDK = '@getdevteam/analytics-web';
const SDK_IMPORT_FILE = 'src/scripts/analytics.ts';
const EVENTS_MODULE = 'src/lib/analytics-events.ts';
// A track( call or method, however the client is reached: client.track(...),
// a destructured track(...), or client['track'](...).
const TRACK_CALL = /\btrack\s*\(|\[\s*(['"`])track\1\s*\]\s*\(/;

/**
 * The [peakodds.analytics-events] breaches in `source`, a file at `file`: an
 * import of the analytics SDK outside scripts/analytics.ts, and a track() call
 * outside the analytics-events module. Tests are left out of the second:
 * they drive the event queue's own track, and send nothing.
 */
function analyticsEventBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  const sdkImports = path === SDK_IMPORT_FILE ? [] : [...source.matchAll(SPECIFIER)].filter((match) => match[1] === ANALYTICS_SDK);
  const tracksDirectly = path !== EVENTS_MODULE && !path.endsWith('.test.ts');
  return [
    ...sdkImports.map(
      () => `[peakodds.analytics-events] ${path} imports ${ANALYTICS_SDK} - only ${SDK_IMPORT_FILE} may load the SDK, after consent`,
    ),
    ...source.split('\n').flatMap((line, index) =>
      tracksDirectly && TRACK_CALL.test(line)
        ? [`[peakodds.analytics-events] ${path}:${index + 1} calls track() - send events with trackEvent and EVENTS from ${EVENTS_MODULE}`]
        : [],
    ),
  ];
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
          (specifier) => `[repo.app-boundaries] ${relative(APP_ROOT, file)} imports ${specifier}`,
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

test('go-link code lives only in the /go/ redirect modules, and ad or sponsored-link code nowhere', async () => {
  // This file is left out: its examples below are the breaches it looks for.
  const files = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  const checked = new Set(files.map((file) => relative(APP_ROOT, file).split(sep).join('/')));
  const unchecked = [...GO_LINK_FILES].filter((path) => !checked.has(path));
  assert.deepEqual(unchecked, [], 'every allowed go-link file exists and is walked');
  const breaches = (
    await Promise.all(files.map(async (file) => monetisationBreaches(file, await readFile(file, 'utf8'))))
  ).flat();
  assert.deepEqual(breaches, []);
});

test('go-link code outside the redirect modules is caught however it is written', () => {
  const article = join(APP_ROOT, 'src/components/article/BetButton.astro');
  assert.deepEqual(
    monetisationBreaches(
      article,
      [
        '<a href="/go/sportsbet-au">Sportsbet</a>',
        "import { goRedirect } from '@lib/go-redirect';",
        'const href = goHref(link.slug);',
        "import { GO_LINKS } from '../../functions/_data/affiliate-links.mjs';",
        'const rows = await selectAllRows(source, { table: "affiliate_links" });',
        "import { findGoLink, isGoSlug, type GoLinkRow } from '@lib/go-redirect';",
        'const link = findGoLink(links, slug);',
        'if (!isGoSlug(slug)) return;',
        'const rows: GoLinkRow[] = [];',
        "import { unresolvedGoLinks } from '../../lib/unresolved-go-links.ts';",
        "import * as redirect from '@lib/go-redirect';",
        "const goLinks = await import('../../lib/unresolved-go-links.ts');",
        "import { affiliateLinksModuleSource } from '../../lib/affiliate-links-module.ts';",
        "import { fetchAffiliateLinks } from '../../lib/fetch-affiliate-links.ts';",
        'const href = goPath(offer.slug);',
        '<a href={editionHref(edition)}>Back to the edition</a>',
        'const going = goingOdds(market);',
      ].join('\n'),
    ),
    [
      '[peakodds.monetisation] src/components/article/BetButton.astro:1 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:2 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:3 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:4 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:5 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:6 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:7 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:8 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:9 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:10 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:11 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:12 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:13 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:14 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/article/BetButton.astro:15 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
    ],
  );
  assert.deepEqual(monetisationBreaches(join(APP_ROOT, 'functions/go/[slug].js'), "import { GO_LINKS } from '../_data/affiliate-links.mjs';"), []);
});

test('ad or sponsored-link code is caught even inside the go-link modules', () => {
  const redirect = join(APP_ROOT, 'src/lib/go-redirect.ts');
  assert.deepEqual(
    monetisationBreaches(
      redirect,
      [
        "const AD_CLIENT = import.meta.env.PUBLIC_ADSENSE_CLIENT;",
        '<ins class="adsbygoogle" data-ad-slot="123"></ins>',
        "import AdUnit from '@components/ads/AdUnit.astro';",
        '<a href={link.default_url} rel="sponsored nofollow">Bet now</a>',
        "headers: { Location: link.default_url, 'X-Robots-Tag': 'noindex, nofollow' },",
      ].join('\n'),
    ),
    [
      '[peakodds.monetisation] src/lib/go-redirect.ts:1 has ad code - PeakOdds carries no ads',
      '[peakodds.monetisation] src/lib/go-redirect.ts:2 has ad code - PeakOdds carries no ads',
      '[peakodds.monetisation] src/lib/go-redirect.ts:3 has ad code - PeakOdds carries no ads',
      '[peakodds.monetisation] src/lib/go-redirect.ts:4 has sponsored-link code - only the partner link in src/components/offers/OfferCard.astro is a paid link',
    ],
  );
});

test('an import from apps/sleekdrops is caught in the go-link modules too', () => {
  assert.deepEqual(
    importsLeavingApp(
      join(APP_ROOT, 'functions/go/[slug].js'),
      [
        "import { handleRedirect } from '../../../sleekdrops/functions/_lib/redirect.mjs';",
        "import links from '../../../sleekdrops/functions/_data/affiliate-links.mjs';",
        "import { GO_LINKS } from '../_data/affiliate-links.mjs';",
        "import { goRedirect } from '../../src/lib/go-redirect.ts';",
      ].join('\n'),
    ),
    ['../../../sleekdrops/functions/_lib/redirect.mjs', '../../../sleekdrops/functions/_data/affiliate-links.mjs'],
  );
  assert.deepEqual(
    importsLeavingApp(join(APP_ROOT, 'src/lib/go-redirect.ts'), "import { goHref } from '@hulaki/sleekdrops/src/lib/affiliates';"),
    ['@hulaki/sleekdrops/src/lib/affiliates'],
  );
});

// [peakodds.monetisation] over the calculator pages: a page framed by
// CalculatorShell, and every component it draws, holds no offer card, offer
// board or rail, ad space, PartnerTile, ad code or /go/ link. The walk follows
// .astro imports alone: a script or lib module, such as the offer boards'
// settling step SiteLayout runs, draws nothing.
const CALCULATOR_FRAME = 'src/components/calculator/CalculatorShell.astro';
const CALCULATOR_PAGE_FILES = [
  'src/pages/[edition]/[calculator].astro',
  'src/pages/[edition]/dutching-calculator.astro',
  'src/pages/[edition]/odds-calculator.astro',
  'src/pages/[edition]/lay-calculator.astro',
  'src/pages/[edition]/flexi-calculator.astro',
];
const MONEY_COMPONENT = /^src\/components\/(?:offers\/|ui\/PartnerTile\.astro$)/;
const COMPONENT_ALIASES: readonly (readonly [string, string])[] = [
  ['@components/', 'src/components/'],
  ['@layouts/', 'src/layouts/'],
  ['~/', 'src/'],
];

/** The app-relative paths of the .astro files `source`, the file at app path `from`, imports. */
function componentImports(from: string, source: string): string[] {
  return [...source.matchAll(SPECIFIER)]
    .map((match) => match[1])
    .filter((specifier) => specifier.endsWith('.astro'))
    .flatMap((specifier) => {
      const alias = COMPONENT_ALIASES.find(([prefix]) => specifier.startsWith(prefix));
      if (alias) return [alias[1] + specifier.slice(alias[0].length)];
      return specifier.startsWith('.') ? [posix.join(posix.dirname(from), specifier)] : [];
    });
}

/** The calculator pages among `sources` (app path to source): the pages that import CalculatorShell. */
function calculatorPages(sources: ReadonlyMap<string, string>): string[] {
  return [...sources]
    .filter(([path, source]) => path.startsWith('src/pages/') && componentImports(path, source).includes(CALCULATOR_FRAME))
    .map(([path]) => path)
    .sort();
}

/** The [peakodds.monetisation] breaches in every calculator page among `sources` and the components it draws. */
function calculatorPageBreaches(sources: ReadonlyMap<string, string>): string[] {
  return calculatorPages(sources).flatMap((page) => {
    const drawn = new Set<string>();
    const pending = [page];
    for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
      if (drawn.has(path)) continue;
      drawn.add(path);
      pending.push(...componentImports(path, sources.get(path) ?? ''));
    }
    const rule = 'calculator pages carry no offers, ad spaces, partner tiles or bookmaker links';
    return [...drawn].sort().flatMap((path) => {
      const source = sources.get(path);
      if (source === undefined) return [`[peakodds.monetisation] calculator page ${page} draws ${path}, which the check cannot find`];
      return [
        ...(MONEY_COMPONENT.test(path) ? [`[peakodds.monetisation] calculator page ${page} draws ${path} - ${rule}`] : []),
        ...source.split('\n').flatMap((line, index) =>
          GO_LINK_CODE.test(line) || AD_CODE.test(line) || OPEN_SPACE_COPY.test(line)
            ? [`[peakodds.monetisation] calculator page ${page} draws ${path}:${index + 1}, which has a go-link, ad or ad space - ${rule}`]
            : [],
        ),
      ];
    });
  });
}

test('calculator pages draw no offer, ad space, partner tile or /go/ link', async () => {
  const files = (await sourceFiles(APP_ROOT)).filter((file) => extname(file) === '.astro');
  const sources = new Map(
    await Promise.all(files.map(async (file) => [relative(APP_ROOT, file).split(sep).join('/'), await readFile(file, 'utf8')] as const)),
  );
  assert.deepEqual(calculatorPages(sources), [...CALCULATOR_PAGE_FILES].sort(), 'every calculator page is found by its CalculatorShell import');
  assert.deepEqual(calculatorPageBreaches(sources), []);
});

test('an offer, partner tile, ad space or /go/ link on a calculator page is caught however deep it is drawn', () => {
  const sources = new Map([
    [
      'src/pages/[edition]/[calculator].astro',
      "import CalculatorShell from '@components/calculator/CalculatorShell.astro';\nimport Board from '@components/offers/OfferBoard.astro';",
    ],
    [CALCULATOR_FRAME, "import Rail from './BookieRail.astro';\nimport Layout from '@layouts/SiteLayout.astro';"],
    [
      'src/components/calculator/BookieRail.astro',
      "import PartnerTile from '../ui/PartnerTile.astro';\nimport Lost from '~/components/calculator/Gone.astro';\n<a href=\"/go/sportsbet-au\">Bet now</a>\n<p>Your brand here</p>",
    ],
    ['src/components/offers/OfferBoard.astro', '<ul></ul>'],
    ['src/components/ui/PartnerTile.astro', '<div></div>'],
    ['src/layouts/SiteLayout.astro', "<script>import { settleOfferBoards } from '~/scripts/offer-boards.ts';</script>"],
    ['src/pages/[edition]/index.astro', "import Board from '@components/offers/OfferBoard.astro';"],
  ]);
  const page = '[peakodds.monetisation] calculator page src/pages/[edition]/[calculator].astro draws';
  const rule = 'calculator pages carry no offers, ad spaces, partner tiles or bookmaker links';
  assert.deepEqual(calculatorPageBreaches(sources), [
    `${page} src/components/calculator/BookieRail.astro:3, which has a go-link, ad or ad space - ${rule}`,
    `${page} src/components/calculator/BookieRail.astro:4, which has a go-link, ad or ad space - ${rule}`,
    `${page} src/components/calculator/Gone.astro, which the check cannot find`,
    `${page} src/components/offers/OfferBoard.astro - ${rule}`,
    `${page} src/components/ui/PartnerTile.astro - ${rule}`,
  ]);
});

test('only scripts/analytics.ts imports the analytics SDK, and only the analytics-events module calls track()', async () => {
  // This file is left out: its examples below are the breaches it looks for.
  const files = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  const checked = new Set(files.map((file) => relative(APP_ROOT, file).split(sep).join('/')));
  assert.ok(checked.has(SDK_IMPORT_FILE) && checked.has(EVENTS_MODULE), 'the SDK import site and the events module are walked');
  const breaches = (
    await Promise.all(files.map(async (file) => analyticsEventBreaches(file, await readFile(file, 'utf8'))))
  ).flat();
  assert.deepEqual(breaches, []);
});

test('an SDK import or a direct track() call is caught however it is written', () => {
  const script = join(APP_ROOT, 'src/scripts/edition-choice.ts');
  assert.deepEqual(
    analyticsEventBreaches(
      script,
      [
        "import { createAnalytics } from '@getdevteam/analytics-web';",
        "const sdk = await import('@getdevteam/analytics-web');",
        "import type { WebAnalyticsClient } from '@getdevteam/analytics-web';",
        "client.track('edition_chosen', { edition });",
        "track ('edition_chosen', { edition });",
        "client['track']('edition_chosen', { edition });",
        'trackEvent(EVENTS.editionChosen, { edition: editionId });',
        "import { EVENTS, trackEvent } from '../lib/analytics-events.ts';",
      ].join('\n'),
    ),
    [
      '[peakodds.analytics-events] src/scripts/edition-choice.ts imports @getdevteam/analytics-web - only src/scripts/analytics.ts may load the SDK, after consent',
      '[peakodds.analytics-events] src/scripts/edition-choice.ts imports @getdevteam/analytics-web - only src/scripts/analytics.ts may load the SDK, after consent',
      '[peakodds.analytics-events] src/scripts/edition-choice.ts imports @getdevteam/analytics-web - only src/scripts/analytics.ts may load the SDK, after consent',
      '[peakodds.analytics-events] src/scripts/edition-choice.ts:4 calls track() - send events with trackEvent and EVENTS from src/lib/analytics-events.ts',
      '[peakodds.analytics-events] src/scripts/edition-choice.ts:5 calls track() - send events with trackEvent and EVENTS from src/lib/analytics-events.ts',
      '[peakodds.analytics-events] src/scripts/edition-choice.ts:6 calls track() - send events with trackEvent and EVENTS from src/lib/analytics-events.ts',
    ],
  );
  assert.deepEqual(
    analyticsEventBreaches(join(APP_ROOT, 'src/components/consent/ConsentBanner.astro'), "<script>\n  import '@getdevteam/analytics-web';\n</script>"),
    ['[peakodds.analytics-events] src/components/consent/ConsentBanner.astro imports @getdevteam/analytics-web - only src/scripts/analytics.ts may load the SDK, after consent'],
  );
  assert.deepEqual(
    analyticsEventBreaches(join(APP_ROOT, SDK_IMPORT_FILE), "const { createAnalytics } = await import('@getdevteam/analytics-web');"),
    [],
  );
  assert.deepEqual(analyticsEventBreaches(join(APP_ROOT, EVENTS_MODULE), 'state.client.track(name, properties);'), []);
});

const INLINE_APP_SOURCE = /\bapp_source['"]?\s*:\s*['"`]/;
const APP_SOURCE_DECLARATION = /\bconst APP_SOURCE\b/;

/**
 * The [repo.analytics-app-source] breaches in `source`, a file at `file`: an
 * app_source value written inline, and an APP_SOURCE constant declared
 * anywhere but the analytics-events module.
 */
function appSourceBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    return [
      ...(INLINE_APP_SOURCE.test(line)
        ? [`[repo.analytics-app-source] ${at} writes app_source inline - label the client with APP_SOURCE from ${EVENTS_MODULE}`]
        : []),
      ...(path !== EVENTS_MODULE && APP_SOURCE_DECLARATION.test(line)
        ? [`[repo.analytics-app-source] ${at} declares APP_SOURCE - only ${EVENTS_MODULE} may`]
        : []),
    ];
  });
}

test('the app_source label is written only as APP_SOURCE in the analytics-events module', async () => {
  // This file is left out: its examples below are the breaches it looks for.
  const files = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  const checked = new Set(files.map((file) => relative(APP_ROOT, file).split(sep).join('/')));
  assert.ok(checked.has(EVENTS_MODULE) && checked.has('src/lib/consented-analytics.ts'), 'the label\'s modules are walked');
  const breaches = (await Promise.all(files.map(async (file) => appSourceBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('an inline app_source or a second APP_SOURCE is caught however it is written', () => {
  const script = join(APP_ROOT, 'src/scripts/edition-choice.ts');
  assert.deepEqual(
    appSourceBreaches(
      script,
      [
        "client.setGlobalProperties({ app_source: 'puntergang' });",
        'trackEvent(EVENTS.editionChosen, { edition, "app_source": `puntergang` });',
        "const APP_SOURCE = 'puntergang';",
        'client.setGlobalProperties({ app_source: APP_SOURCE });',
      ].join('\n'),
    ),
    [
      '[repo.analytics-app-source] src/scripts/edition-choice.ts:1 writes app_source inline - label the client with APP_SOURCE from src/lib/analytics-events.ts',
      '[repo.analytics-app-source] src/scripts/edition-choice.ts:2 writes app_source inline - label the client with APP_SOURCE from src/lib/analytics-events.ts',
      '[repo.analytics-app-source] src/scripts/edition-choice.ts:3 declares APP_SOURCE - only src/lib/analytics-events.ts may',
    ],
  );
  assert.deepEqual(appSourceBreaches(join(APP_ROOT, EVENTS_MODULE), "export const APP_SOURCE = 'puntergang';"), []);
});

test('only the consented GA4 loader can name the Google script host, and ads remain forbidden there', () => {
  const adapter = join(APP_ROOT, 'src/lib/google-analytics.ts');
  const loader = "script.src = 'https://www.googletagmanager.com/gtm.js?id=' + id;";
  assert.equal(monetisationBreaches(adapter, loader).length, 0);
  assert.equal(monetisationBreaches(join(APP_ROOT, 'src/scripts/other.ts'), loader).length, 1);
  assert.equal(monetisationBreaches(adapter, loader + ' window.googletag.cmd.push(renderAd);').length, 1);
});

const TELEMETRY_MODULE = 'src/lib/function-telemetry.ts';
const INGEST_WIRE = /\/v1\/ingest\/|X-DevTeam-Key/i;
const RUNTIME_ANALYTICS_SETTING = /\b(?:PUBLIC_)?DEVTEAM_ANALYTICS_\w*/;
const CONTEXT_ENV_ANALYTICS = /\bcontext\s*\.\s*env\b[^\n]*DEVTEAM_/;
const AWAITED_TELEMETRY = /\bawait\b[^\n]*\b(?:deliver|telemetry)/i;

/**
 * The [peakodds.function-telemetry] breaches in `source`, a file at `file`: an
 * ingest path or key header outside the sink, a Function naming an analytics
 * setting (which it could only read from its runtime env), a lib module reading
 * one from context.env, and a Function awaiting telemetry. Tests are left out
 * of the first: they pin the sink's wire format and send nothing.
 */
function functionTelemetryBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  const isFunction = path.startsWith('functions/');
  if (!isFunction && !path.startsWith('src/lib/')) return [];
  const speaksWire = path !== TELEMETRY_MODULE && !path.endsWith('.test.ts');
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    const setting = isFunction ? RUNTIME_ANALYTICS_SETTING.exec(line)?.[0] : undefined;
    return [
      ...(speaksWire && INGEST_WIRE.test(line)
        ? [`[peakodds.function-telemetry] ${at} talks to the analytics ingest - send through createFunctionTelemetry in ${TELEMETRY_MODULE}`]
        : []),
      ...(setting
        ? [`[peakodds.function-telemetry] ${at} reads ${setting} - a Function takes its analytics settings from functions/_data/analytics-config.mjs`]
        : []),
      ...(!isFunction && CONTEXT_ENV_ANALYTICS.test(line)
        ? [`[peakodds.function-telemetry] ${at} reads an analytics setting from context.env - take it from functions/_data/analytics-config.mjs`]
        : []),
      ...(isFunction && AWAITED_TELEMETRY.test(line)
        ? [`[peakodds.function-telemetry] ${at} awaits telemetry - hand deliver() to waitUntil after the Response is built`]
        : []),
    ];
  });
}

test('Functions report only through the build-configured sink, and never wait for it', async () => {
  // This file is left out: its examples below are the breaches it looks for.
  const files = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  const checked = new Set(files.map((file) => relative(APP_ROOT, file).split(sep).join('/')));
  assert.ok(
    checked.has(TELEMETRY_MODULE) && checked.has('functions/index.js') && checked.has('functions/go/[slug].js'),
    'the sink and both Functions are walked',
  );
  const breaches = (await Promise.all(files.map(async (file) => functionTelemetryBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('a second ingest client, a runtime analytics setting or awaited telemetry is caught however it is written', () => {
  const route = join(APP_ROOT, 'functions/go/[slug].js');
  assert.deepEqual(
    functionTelemetryBreaches(
      route,
      [
        "await fetch(`${host}/v1/ingest/logs`, { headers: { 'x-devteam-key': key } });",
        'const key = context.env.DEVTEAM_ANALYTICS_INGEST_KEY;',
        'const { PUBLIC_DEVTEAM_ANALYTICS_HOST: host } = env;',
        'await telemetry.deliver();',
        'const response = serveGoLink({ waitUntil: (delivery) => context.waitUntil(delivery) });',
        "import { analyticsConfig } from '../_data/analytics-config.mjs';",
      ].join('\n'),
    ),
    [
      '[peakodds.function-telemetry] functions/go/[slug].js:1 talks to the analytics ingest - send through createFunctionTelemetry in src/lib/function-telemetry.ts',
      '[peakodds.function-telemetry] functions/go/[slug].js:2 reads DEVTEAM_ANALYTICS_INGEST_KEY - a Function takes its analytics settings from functions/_data/analytics-config.mjs',
      '[peakodds.function-telemetry] functions/go/[slug].js:3 reads PUBLIC_DEVTEAM_ANALYTICS_HOST - a Function takes its analytics settings from functions/_data/analytics-config.mjs',
      '[peakodds.function-telemetry] functions/go/[slug].js:4 awaits telemetry - hand deliver() to waitUntil after the Response is built',
    ],
  );
  const handler = join(APP_ROOT, 'src/lib/edition-redirect.ts');
  assert.deepEqual(
    functionTelemetryBreaches(
      handler,
      ["headers: { 'X-DevTeam-Key': key },", 'const host = context.env.PUBLIC_DEVTEAM_ANALYTICS_HOST;'].join('\n'),
    ),
    [
      '[peakodds.function-telemetry] src/lib/edition-redirect.ts:1 talks to the analytics ingest - send through createFunctionTelemetry in src/lib/function-telemetry.ts',
      '[peakodds.function-telemetry] src/lib/edition-redirect.ts:2 reads an analytics setting from context.env - take it from functions/_data/analytics-config.mjs',
    ],
  );
  assert.deepEqual(functionTelemetryBreaches(join(APP_ROOT, TELEMETRY_MODULE), "const EVENTS_PATH = '/v1/ingest/events';"), []);
  assert.deepEqual(
    functionTelemetryBreaches(join(APP_ROOT, 'src/lib/analytics-config.ts'), 'const key = env.PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY;'),
    [],
  );
});

test('only the offer card\'s partner link is a paid link, and it still holds no go-link code of its own', () => {
  const card = join(APP_ROOT, OFFER_CARD);
  assert.deepEqual(
    monetisationBreaches(
      card,
      [
        '<a href={offer.href} target="_blank" rel="sponsored nofollow noopener" data-offer-link>',
        '<a href="/go/sportsbet-au" rel="sponsored nofollow noopener">',
        "import { goRedirect } from '@lib/go-redirect';",
        'const href = goHref(offer.slug);',
      ].join('\n'),
    ),
    [
      '[peakodds.monetisation] src/components/offers/OfferCard.astro:2 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/offers/OfferCard.astro:3 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
      '[peakodds.monetisation] src/components/offers/OfferCard.astro:4 has go-link code - keep it in functions/go/[slug].js, src/lib/go-redirect.ts, the affiliate_links build read and src/lib/offers.ts',
    ],
  );
  assert.deepEqual(
    monetisationBreaches(join(APP_ROOT, 'src/components/offers/AdSpace.astro'), '<a href={offer.href} rel="sponsored">Advertise</a>'),
    [
      '[peakodds.monetisation] src/components/offers/AdSpace.astro:1 has sponsored-link code - only the partner link in src/components/offers/OfferCard.astro is a paid link',
    ],
  );
});

const COPY_SCRIPT = 'src/scripts/copy-text.ts';
// navigator.clipboard however it is reached: navigator.clipboard,
// navigator?.clipboard, navigator['clipboard'] or const { clipboard } = navigator.
const CLIPBOARD_ACCESS = /\bnavigator\s*\??\.\s*clipboard\b|\bnavigator\s*\[\s*(['"`])clipboard\1|\{[^}]*\bclipboard\b[^}]*\}\s*=\s*(?:window\.)?navigator\b/;

/** The [peakodds.copy-button] breaches in `source`, a file at `file`: the clipboard reached outside scripts/copy-text.ts. */
function copyButtonBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  if (path === COPY_SCRIPT) return [];
  return source.split('\n').flatMap((line, index) =>
    CLIPBOARD_ACCESS.test(line)
      ? [`[peakodds.copy-button] ${path}:${index + 1} reaches navigator.clipboard - copy with CopyButton and ${COPY_SCRIPT}`]
      : [],
  );
}

test('only the Copy script reaches the clipboard', async () => {
  const files = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  assert.ok(files.some((file) => relative(APP_ROOT, file).split(sep).join('/') === COPY_SCRIPT), 'the Copy script is walked');
  const breaches = (await Promise.all(files.map(async (file) => copyButtonBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('a clipboard call outside the Copy script is caught however it is written', () => {
  const page = join(APP_ROOT, 'src/pages/[edition]/advertise.astro');
  assert.deepEqual(
    copyButtonBreaches(
      page,
      [
        'await navigator.clipboard.writeText(email);',
        'navigator?.clipboard?.writeText(email);',
        "navigator['clipboard'].writeText(email);",
        'const { clipboard } = navigator;',
        "import { wireCopyButtons } from '~/scripts/copy-text.ts';",
      ].join('\n'),
    ),
    [
      '[peakodds.copy-button] src/pages/[edition]/advertise.astro:1 reaches navigator.clipboard - copy with CopyButton and src/scripts/copy-text.ts',
      '[peakodds.copy-button] src/pages/[edition]/advertise.astro:2 reaches navigator.clipboard - copy with CopyButton and src/scripts/copy-text.ts',
      '[peakodds.copy-button] src/pages/[edition]/advertise.astro:3 reaches navigator.clipboard - copy with CopyButton and src/scripts/copy-text.ts',
      '[peakodds.copy-button] src/pages/[edition]/advertise.astro:4 reaches navigator.clipboard - copy with CopyButton and src/scripts/copy-text.ts',
    ],
  );
  assert.deepEqual(copyButtonBreaches(join(APP_ROOT, COPY_SCRIPT), 'clipboard: navigator.clipboard ?? null,'), []);
});

const HELP_STRIP = 'src/components/layout/HelpStrip.astro';
// The strips' data module defines NOTICE_STRIPS and its sibling test pins it.
const HELP_STRIP_FILES = new Set([HELP_STRIP, 'src/data/footers.ts', 'src/data/footers.test.ts']);
const NOTICE_STRIPS_NAME = /\bNOTICE_STRIPS\b/;

/** The [peakodds.help-strip] breaches in `source`, a file at `file`: NOTICE_STRIPS named anywhere under src but HelpStrip and the strips' data module. */
function helpStripBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  if (!path.startsWith('src/') || HELP_STRIP_FILES.has(path)) return [];
  return source.split('\n').flatMap((line, index) =>
    NOTICE_STRIPS_NAME.test(line)
      ? [`[peakodds.help-strip] ${path}:${index + 1} reads NOTICE_STRIPS - draw the 18+ help strip with HelpStrip from ${HELP_STRIP}`]
      : [],
  );
}

test('only HelpStrip reads the 18+ help strips', async () => {
  const files = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  assert.ok(files.some((file) => relative(APP_ROOT, file).split(sep).join('/') === HELP_STRIP), 'HelpStrip is walked');
  const breaches = (await Promise.all(files.map(async (file) => helpStripBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('a help strip read outside HelpStrip is caught however it is written', () => {
  const header = join(APP_ROOT, 'src/components/layout/SiteHeader.astro');
  assert.deepEqual(
    helpStripBreaches(
      header,
      [
        "import { NOTICE_STRIPS } from '@data/footers';",
        '<p><NoticeText content={NOTICE_STRIPS[edition.id]} /></p>',
        "import * as footers from '@data/footers'; const strip = footers.NOTICE_STRIPS.au;",
        "import HelpStrip from '@components/layout/HelpStrip.astro';",
      ].join('\n'),
    ),
    [
      '[peakodds.help-strip] src/components/layout/SiteHeader.astro:1 reads NOTICE_STRIPS - draw the 18+ help strip with HelpStrip from src/components/layout/HelpStrip.astro',
      '[peakodds.help-strip] src/components/layout/SiteHeader.astro:2 reads NOTICE_STRIPS - draw the 18+ help strip with HelpStrip from src/components/layout/HelpStrip.astro',
      '[peakodds.help-strip] src/components/layout/SiteHeader.astro:3 reads NOTICE_STRIPS - draw the 18+ help strip with HelpStrip from src/components/layout/HelpStrip.astro',
    ],
  );
  assert.deepEqual(helpStripBreaches(join(APP_ROOT, HELP_STRIP), 'content={NOTICE_STRIPS[edition.id]}'), []);
  assert.deepEqual(helpStripBreaches(join(APP_ROOT, 'src/data/footers.test.ts'), '...Object.values(NOTICE_STRIPS).flat(),'), []);
});

const OFFER_COMPONENTS = 'src/components/offers/';
// The offers module defines offersFor and its sibling test exercises it.
const OFFERS_MODULE_FILES = new Set(['src/lib/offers.ts', 'src/lib/offers.test.ts']);
const OFFERS_FOR = /\boffersFor\b/;
const OPEN_SPACE_COPY = /your brand here/i;
const SPONSORED_REL = /\brel\s*=\s*\{?\s*(['"`])[^'"`]*\bsponsored\b/i;

/**
 * The [peakodds.offer-cards] breaches in `source`, a file at `file`: offersFor,
 * the 'Your brand here' space or a rel="sponsored" link outside components/offers.
 */
function offerCardBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  if (path.startsWith(OFFER_COMPONENTS) || OFFERS_MODULE_FILES.has(path)) return [];
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    return [
      ...(OFFERS_FOR.test(line) ? [`[peakodds.offer-cards] ${at} reads offersFor - place an OfferBoard from ${OFFER_COMPONENTS}`] : []),
      ...(OPEN_SPACE_COPY.test(line) ? [`[peakodds.offer-cards] ${at} draws the 'Your brand here' space - render AdSpace through ${OFFER_COMPONENTS}`] : []),
      ...(SPONSORED_REL.test(line) ? [`[peakodds.offer-cards] ${at} writes a rel="sponsored" link - render offers with OfferCard from ${OFFER_COMPONENTS}`] : []),
    ];
  });
}

test('offers, the open ad space and paid links are drawn only by the components in components/offers', async () => {
  const files = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  const breaches = (await Promise.all(files.map(async (file) => offerCardBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('offer markup outside components/offers is caught however it is written', () => {
  const home = join(APP_ROOT, 'src/components/listing/EditionHome.astro');
  assert.deepEqual(
    offerCardBreaches(
      home,
      [
        "import { offersFor } from '@lib/offers';",
        'const { offers } = offersFor(edition.id, "home");',
        '<h3>Your brand here</h3>',
        "<a href={href} rel='nofollow sponsored'>Go</a>",
        '<a href={href} rel={"sponsored nofollow noopener"}>Go</a>',
        "import OfferBoard from '@components/offers/OfferBoard.astro';",
      ].join('\n'),
    ),
    [
      '[peakodds.offer-cards] src/components/listing/EditionHome.astro:1 reads offersFor - place an OfferBoard from src/components/offers/',
      '[peakodds.offer-cards] src/components/listing/EditionHome.astro:2 reads offersFor - place an OfferBoard from src/components/offers/',
      "[peakodds.offer-cards] src/components/listing/EditionHome.astro:3 draws the 'Your brand here' space - render AdSpace through src/components/offers/",
      '[peakodds.offer-cards] src/components/listing/EditionHome.astro:4 writes a rel="sponsored" link - render offers with OfferCard from src/components/offers/',
      '[peakodds.offer-cards] src/components/listing/EditionHome.astro:5 writes a rel="sponsored" link - render offers with OfferCard from src/components/offers/',
    ],
  );
  assert.deepEqual(offerCardBreaches(join(APP_ROOT, 'src/components/offers/OfferBoard.astro'), "import { offersFor } from '@lib/offers';"), []);
  assert.deepEqual(offerCardBreaches(join(APP_ROOT, 'src/lib/offers.ts'), 'export function offersFor() {}'), []);
});

// PostArtwork draws a post's picture wherever one appears; the share image is
// drawn from the same artwork in share-image.ts, and artwork.ts defines it.
const POST_PICTURE_OWNER = 'src/components/ui/PostArtwork.astro';
const POST_ARTWORK_CALLERS = new Set([POST_PICTURE_OWNER, 'src/lib/share-image.ts', 'src/lib/artwork.ts']);
const POST_ARTWORK_CALL = /\bpostArtwork\s*\(/;
// A post's picture drawn from its own fields: its copied art, its image-store
// heroImage, or its sport's glyph.
const POST_PICTURE_MARKUP = /\bart\??\.href\b|\bheroImage\b|\bsportGlyph\s*\(\s*post\b/;

/**
 * The [peakodds.post-picture] breaches in `source`, a file at `file`: a call
 * of postArtwork outside PostArtwork.astro and share-image.ts, and a component
 * or page other than PostArtwork.astro drawing a post's art, heroImage or
 * glyph itself.
 */
function postPictureBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  if (path.endsWith('.test.ts')) return [];
  const isComponent = extname(path) === '.astro';
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    return [
      ...(!POST_ARTWORK_CALLERS.has(path) && POST_ARTWORK_CALL.test(line)
        ? [`[peakodds.post-picture] ${at} calls postArtwork - draw a post's picture with ${POST_PICTURE_OWNER}`]
        : []),
      ...(isComponent && path !== POST_PICTURE_OWNER && POST_PICTURE_MARKUP.test(line)
        ? [`[peakodds.post-picture] ${at} draws a post's picture itself - render ${POST_PICTURE_OWNER}`]
        : []),
    ];
  });
}

test("every post's picture is drawn by PostArtwork.astro", async () => {
  const files = (await sourceFiles(join(APP_ROOT, 'src'))).filter((file) => file !== THIS_FILE);
  assert.ok(
    files.some((file) => relative(APP_ROOT, file).split(sep).join('/') === POST_PICTURE_OWNER),
    'PostArtwork.astro is walked',
  );
  const breaches = (await Promise.all(files.map(async (file) => postPictureBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test("a post's picture drawn outside PostArtwork.astro is caught however it is written", () => {
  const card = join(APP_ROOT, 'src/components/listing/PostCard.astro');
  assert.deepEqual(
    postPictureBreaches(
      card,
      [
        '<img src={post.art.href} alt={post.art.alt} />',
        '<img src={post.heroImage} alt="" />',
        '<span set:html={sportGlyph(post.sport)} />',
        "<figure set:html={postArtwork(post, 'card')} />",
        '{post.art?.href && <link rel="preload" href={post.art?.href} />}',
        '<PostArtwork post={post} shape="stub" />',
        '<figure set:html={sportGlyph(sport)} />',
      ].join('\n'),
    ),
    [
      "[peakodds.post-picture] src/components/listing/PostCard.astro:1 draws a post's picture itself - render src/components/ui/PostArtwork.astro",
      "[peakodds.post-picture] src/components/listing/PostCard.astro:2 draws a post's picture itself - render src/components/ui/PostArtwork.astro",
      "[peakodds.post-picture] src/components/listing/PostCard.astro:3 draws a post's picture itself - render src/components/ui/PostArtwork.astro",
      "[peakodds.post-picture] src/components/listing/PostCard.astro:4 calls postArtwork - draw a post's picture with src/components/ui/PostArtwork.astro",
      "[peakodds.post-picture] src/components/listing/PostCard.astro:5 draws a post's picture itself - render src/components/ui/PostArtwork.astro",
    ],
  );
  assert.deepEqual(postPictureBreaches(join(APP_ROOT, 'src/lib/preview.ts'), 'const svg = postArtwork(post);'), [
    "[peakodds.post-picture] src/lib/preview.ts:1 calls postArtwork - draw a post's picture with src/components/ui/PostArtwork.astro",
  ]);
  assert.deepEqual(postPictureBreaches(join(APP_ROOT, POST_PICTURE_OWNER), '<img src={art.href} />\n{postArtwork(post)}'), []);
  assert.deepEqual(postPictureBreaches(join(APP_ROOT, 'src/lib/share-image.ts'), "postArtwork(post, 'wide')"), []);
});

const LISTING_BLOCK_OWNERS: Readonly<Record<string, string>> = {
  masthead: 'src/components/listing/Masthead.astro',
  'post-card': 'src/components/listing/PostCard.astro',
};
const LISTING_BLOCK_EXTENSIONS = new Set(['.astro', '.css', '.ts']);
const LISTING_BLOCK_CLASS = '(masthead|post-card)(?:-[\\w-]+)?(?![\\w-])';
// A selector naming the class (.post-card-stub), or a class attribute or class:list entry carrying it.
const LISTING_BLOCK_SELECTOR = new RegExp(`(?<![\\w-])\\.${LISTING_BLOCK_CLASS}`, 'g');
const LISTING_BLOCK_ATTRIBUTE = new RegExp(`\\bclass(?::list)?\\s*=\\s*\\{?[^>\\n]*?(?<![\\w-])${LISTING_BLOCK_CLASS}`, 'g');

/**
 * The [peakodds.listing-blocks] breaches in `source`, a file at `file`: a class
 * of the masthead or post-card family defined or used outside its one component.
 */
function listingBlockBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  return source.split('\n').flatMap((line, index) => {
    const families = [...line.matchAll(LISTING_BLOCK_SELECTOR), ...line.matchAll(LISTING_BLOCK_ATTRIBUTE)].map((match) => match[1]);
    return [...new Set(families)]
      .filter((family) => LISTING_BLOCK_OWNERS[family] !== path)
      .map(
        (family) =>
          `[peakodds.listing-blocks] ${path}:${index + 1} names a ${family} class - render it with ${LISTING_BLOCK_OWNERS[family]}`,
      );
  });
}

test('masthead and post-card classes are defined and used only in Masthead.astro and PostCard.astro', async () => {
  const files = (await sourceFiles(join(APP_ROOT, 'src'), LISTING_BLOCK_EXTENSIONS)).filter((file) => file !== THIS_FILE);
  const paths = files.map((file) => relative(APP_ROOT, file).split(sep).join('/'));
  assert.ok(Object.values(LISTING_BLOCK_OWNERS).every((owner) => paths.includes(owner)), 'the owning components are walked');
  const breaches = (await Promise.all(files.map(async (file) => listingBlockBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('a masthead or post-card class outside its component is caught however it is written', () => {
  const home = join(APP_ROOT, 'src/components/listing/EditionHome.astro');
  assert.deepEqual(
    listingBlockBreaches(
      home,
      [
        '<section class="masthead">',
        "<article class:list={['post-card', { expired }]}>",
        '  .post-card-stub { background: var(--sport-fill); }',
        '<div class={`wrap masthead-grid`}>',
        ':global(.masthead-title) { font-size: 2rem; }',
        "import Masthead from '@components/listing/Masthead.astro';",
        '// The masthead sits above the post cards.',
        '<div class="mastheads post-cards">',
      ].join('\n'),
    ),
    [
      '[peakodds.listing-blocks] src/components/listing/EditionHome.astro:1 names a masthead class - render it with src/components/listing/Masthead.astro',
      '[peakodds.listing-blocks] src/components/listing/EditionHome.astro:2 names a post-card class - render it with src/components/listing/PostCard.astro',
      '[peakodds.listing-blocks] src/components/listing/EditionHome.astro:3 names a post-card class - render it with src/components/listing/PostCard.astro',
      '[peakodds.listing-blocks] src/components/listing/EditionHome.astro:4 names a masthead class - render it with src/components/listing/Masthead.astro',
      '[peakodds.listing-blocks] src/components/listing/EditionHome.astro:5 names a masthead class - render it with src/components/listing/Masthead.astro',
    ],
  );
  assert.deepEqual(
    listingBlockBreaches(join(APP_ROOT, 'src/styles/global.css'), '.post-card[data-expired] { opacity: 0.5; }'),
    ['[peakodds.listing-blocks] src/styles/global.css:1 names a post-card class - render it with src/components/listing/PostCard.astro'],
  );
  assert.deepEqual(listingBlockBreaches(join(APP_ROOT, LISTING_BLOCK_OWNERS['post-card']), '<article class="post-card">'), []);
  assert.deepEqual(listingBlockBreaches(join(APP_ROOT, LISTING_BLOCK_OWNERS.masthead), '.masthead-disc { width: 196px; }'), []);
});

const POSTS_MODULE = 'src/lib/posts.ts';
const SOURCE_LIST = 'src/components/article/SourceList.astro';
// markdown.ts holds the marker grammar that takes citations out; its sibling test pins it.
const CITATION_FILES = new Set(['src/lib/markdown.ts', 'src/lib/markdown.test.ts']);
// frontmatter.sources, frontmatter?.sources or frontmatter_json?.['sources'].
const FRONTMATTER_SOURCES = /\bfrontmatter\w*\s*(?:\??\.\s*sources\b|(?:\?\.)?\[\s*(['"`])sources\1)/;
const SOURCES_LISTED = /\bsources\s*(?:\?\.)?\.\s*(?:map|flatMap|forEach)\s*\(/;
const SOURCE_ANCHOR = /(['"`])#?source-/;
// A regex written to find [n] markers: \[\d or \[(\d in its source.
const CITATION_PATTERN = /\\\[\(?\\d/;

/**
 * The [peakodds.post-sources] breaches in `source`, a file at `file`: frontmatter
 * sources read outside posts.ts, a sources list drawn by a page or component
 * other than SourceList, or a citation regex or #source- link outside markdown.ts,
 * which takes every marker out.
 */
function postSourcesBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  const ownsCitations = CITATION_FILES.has(path);
  const drawsMarkup = extname(path) === '.astro';
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    return [
      ...(path !== POSTS_MODULE && FRONTMATTER_SOURCES.test(line)
        ? [`[peakodds.post-sources] ${at} reads frontmatter sources - read PeakOddsPost.sources from ${POSTS_MODULE}`]
        : []),
      ...(drawsMarkup && path !== SOURCE_LIST && SOURCES_LISTED.test(line)
        ? [`[peakodds.post-sources] ${at} lists sources - render them with ${SOURCE_LIST}`]
        : []),
      ...(!ownsCitations && (SOURCE_ANCHOR.test(line) || CITATION_PATTERN.test(line))
        ? [`[peakodds.post-sources] ${at} builds a citation marker or #source- link - citation markers are taken out by renderMarkdown in src/lib/markdown.ts`]
        : []),
    ];
  });
}

test('post sources are parsed in posts.ts, listed by SourceList and their markers handled only by markdown.ts', async () => {
  const files = (await sourceFiles(APP_ROOT)).filter((file) => file !== THIS_FILE);
  const paths = files.map((file) => relative(APP_ROOT, file).split(sep).join('/'));
  assert.ok([POSTS_MODULE, SOURCE_LIST, ...CITATION_FILES].every((owner) => paths.includes(owner)), 'the owning files are walked');
  const breaches = (await Promise.all(files.map(async (file) => postSourcesBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('a page-local sources parser, list or citation link is caught however it is written', () => {
  const page = join(APP_ROOT, 'src/pages/[edition]/[slug].astro');
  assert.deepEqual(
    postSourcesBreaches(
      page,
      [
        'const sources = post.frontmatter.sources ?? [];',
        "const listed = frontmatter_json?.['sources'];",
        '{post.sources.map((source) => <li>{source.publisher}</li>)}',
        '<li id={`source-${index + 1}`}>',
        '<a href="#source-1">[1]</a>',
        "const html = body.replace(/\\[(\\d+)\\]/g, (_, n) => `<sup>${n}</sup>`);",
        '<SourceList sources={post.sources} edition={edition} />',
        '<PostBody markdown={post.body} slug={post.slug} edition={edition} />',
      ].join('\n'),
    ),
    [
      '[peakodds.post-sources] src/pages/[edition]/[slug].astro:1 reads frontmatter sources - read PeakOddsPost.sources from src/lib/posts.ts',
      '[peakodds.post-sources] src/pages/[edition]/[slug].astro:2 reads frontmatter sources - read PeakOddsPost.sources from src/lib/posts.ts',
      '[peakodds.post-sources] src/pages/[edition]/[slug].astro:3 lists sources - render them with src/components/article/SourceList.astro',
      '[peakodds.post-sources] src/pages/[edition]/[slug].astro:4 builds a citation marker or #source- link - citation markers are taken out by renderMarkdown in src/lib/markdown.ts',
      '[peakodds.post-sources] src/pages/[edition]/[slug].astro:5 builds a citation marker or #source- link - citation markers are taken out by renderMarkdown in src/lib/markdown.ts',
      '[peakodds.post-sources] src/pages/[edition]/[slug].astro:6 builds a citation marker or #source- link - citation markers are taken out by renderMarkdown in src/lib/markdown.ts',
    ],
  );
  assert.deepEqual(postSourcesBreaches(join(APP_ROOT, POSTS_MODULE), 'sources: parseSources(slug, frontmatter.sources),'), []);
  assert.deepEqual(postSourcesBreaches(join(APP_ROOT, SOURCE_LIST), '{sources.map((source, index) => ('), []);
  assert.deepEqual(postSourcesBreaches(join(APP_ROOT, 'src/lib/markdown.ts'), 'const CITATION_MARKER = /\\[(\\d{1,3})\\]/g;'), []);
});

// The Advertise page and the footer pill read the contact address only from
// the offers module's Advertising settings ([peakodds.offer-slots]), so no
// component, layout, page or script writes an address. The page draws no
// partner offer: no offer card, ad space, /go/ link or rel="sponsored" link
// ([peakodds.monetisation], [peakodds.offer-cards]).
const ADDRESS_FREE_FOLDERS = ['src/components/', 'src/layouts/', 'src/pages/', 'src/scripts/'];
const EMAIL_LITERAL = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/i;
const ADVERTISE_PAGE_FILES = ['src/components/advertise/', 'src/pages/[edition]/advertise.astro'];
const PARTNER_OFFER_CODE = /\/go\/|\brel\s*=\s*\{?\s*(['"`])[^'"`]*\bsponsored\b|\b(?:OfferCard|AdSpace|OfferBoard|offersFor)\b/;
// advertiseHref is the one builder of the page's path, because the admin's siteAdvertiseUrl mirrors it.
const ADVERTISE_PATH_BUILDER = 'src/lib/advertise.ts';
const ADVERTISE_PATH_BUILT_ELSEWHERE = /\beditionHref\([^)]*['"`]advertise['"`]/;

/** The advertise breaches in `source`, a file at `file`: an email address written out, partner-offer code on the Advertise page, and the page's path built outside advertiseHref. */
function advertiseBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  const addressFree = ADDRESS_FREE_FOLDERS.some((folder) => path.startsWith(folder)) && !path.endsWith('.test.ts');
  const onAdvertisePage = ADVERTISE_PAGE_FILES.some((prefix) => path.startsWith(prefix));
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    return [
      ...(addressFree && EMAIL_LITERAL.test(line)
        ? [`[peakodds.offer-slots] ${at} writes an email address - read the advertising contact from the offers module`]
        : []),
      ...(onAdvertisePage && PARTNER_OFFER_CODE.test(line)
        ? [`[peakodds.monetisation] ${at} draws a partner offer or paid link - the Advertise page shows none`]
        : []),
      ...(path !== ADVERTISE_PATH_BUILDER && ADVERTISE_PATH_BUILT_ELSEWHERE.test(line)
        ? [`[peakodds.offer-slots] ${at} builds the Advertise path - link to it with advertiseHref from src/lib/advertise.ts`]
        : []),
    ];
  });
}

test('no component, layout, page or script writes an email address or builds the Advertise path, and the Advertise page draws no partner offer', async () => {
  const files = (await sourceFiles(join(APP_ROOT, 'src'))).filter((file) => file !== THIS_FILE);
  const paths = files.map((file) => relative(APP_ROOT, file).split(sep).join('/'));
  assert.ok(paths.includes('src/pages/[edition]/advertise.astro'), 'the Advertise page is walked');
  assert.ok(paths.includes('src/components/advertise/ContactCard.astro'), 'the contact card is walked');
  const breaches = (await Promise.all(files.map(async (file) => advertiseBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('an email address or a partner offer on the Advertise page is caught however it is written', () => {
  const card = join(APP_ROOT, 'src/components/advertise/ContactCard.astro');
  assert.deepEqual(
    advertiseBreaches(
      card,
      [
        '<p class="address">ads@puntergang.com.au</p>',
        "const email = 'Partners.Team+au@example.co';",
        '<a href="/go/sportsbet-au">Bet</a>',
        "<a href={href} rel='nofollow sponsored'>Go</a>",
        "import OfferCard from '@components/offers/OfferCard.astro';",
        '<AdSpace email={email} edition={edition} headingId="x" />',
        '<p class="address" data-copy-source>{email}</p>',
      ].join('\n'),
    ),
    [
      '[peakodds.offer-slots] src/components/advertise/ContactCard.astro:1 writes an email address - read the advertising contact from the offers module',
      '[peakodds.offer-slots] src/components/advertise/ContactCard.astro:2 writes an email address - read the advertising contact from the offers module',
      '[peakodds.monetisation] src/components/advertise/ContactCard.astro:3 draws a partner offer or paid link - the Advertise page shows none',
      '[peakodds.monetisation] src/components/advertise/ContactCard.astro:4 draws a partner offer or paid link - the Advertise page shows none',
      '[peakodds.monetisation] src/components/advertise/ContactCard.astro:5 draws a partner offer or paid link - the Advertise page shows none',
      '[peakodds.monetisation] src/components/advertise/ContactCard.astro:6 draws a partner offer or paid link - the Advertise page shows none',
    ],
  );
  assert.deepEqual(
    advertiseBreaches(join(APP_ROOT, 'src/scripts/advertise-clicks.ts'), "send(EVENTS.advertiseCopy, { email: 'ads@example.test' });"),
    ['[peakodds.offer-slots] src/scripts/advertise-clicks.ts:1 writes an email address - read the advertising contact from the offers module'],
  );
  assert.deepEqual(
    advertiseBreaches(join(APP_ROOT, 'src/components/offers/AdSpace.astro'), "<a href={editionHref(edition.id, 'advertise')}>Advertise with us</a>"),
    ['[peakodds.offer-slots] src/components/offers/AdSpace.astro:1 builds the Advertise path - link to it with advertiseHref from src/lib/advertise.ts'],
  );
  assert.deepEqual(advertiseBreaches(join(APP_ROOT, 'src/lib/advertise.ts'), 'return editionHref(editionId, "advertise");'), []);
  assert.deepEqual(advertiseBreaches(join(APP_ROOT, 'src/scripts/advertise-clicks.test.ts'), "const email = 'ads@example.test';"), []);
  assert.deepEqual(advertiseBreaches(join(APP_ROOT, 'src/lib/offers.test.ts'), "contact_email: 'ads@example.test'"), []);
});

// [peakodds.betting-apps]: country app lists, regulators and registers come
// only from data/betting-apps.ts, so no page, layout or component writes an
// app or regulator name, and the best-betting-apps pages and components
// write no web address or image of their own: every link they draw is a
// country's register or help notice from the data, and no app gets a logo.
const BETTING_DATA_NAMES = [
  ...new Set(
    BETTING_COUNTRIES.flatMap((country) => [country.regulator, country.regulatorShortName, ...country.apps.map((app) => app.name)]),
  ),
];
const BETTING_NAME = new RegExp(
  `(?<![\\w-])(?:${BETTING_DATA_NAMES.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-])`,
);
const MARKUP_FOLDERS = ['src/components/', 'src/layouts/', 'src/pages/'];
const BETTING_PAGE_FOLDERS = ['src/components/betting-apps/', 'src/pages/[edition]/best-betting-apps/'];
const ADDRESS_OR_IMAGE = /https?:\/\/|\bwww\.|<img\b|<picture\b/i;

/** The [peakodds.betting-apps] breaches in `source`, a file at `file`. */
function bettingAppsBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  if (path.endsWith('.test.ts')) return [];
  const isMarkup = MARKUP_FOLDERS.some((folder) => path.startsWith(folder));
  const isBettingPage = BETTING_PAGE_FOLDERS.some((folder) => path.startsWith(folder));
  return source.split('\n').flatMap((line, index) => {
    const at = `${path}:${index + 1}`;
    const name = isMarkup ? BETTING_NAME.exec(line) : null;
    return [
      ...(name ? [`[peakodds.betting-apps] ${at} writes '${name[0]}' - take app and regulator names from src/data/betting-apps.ts`] : []),
      ...(isBettingPage && ADDRESS_OR_IMAGE.test(line)
        ? [`[peakodds.betting-apps] ${at} writes a web address or image - link only a register or notice from the data`]
        : []),
    ];
  });
}

test('no page, layout or component names a betting app or regulator, and the betting-apps pages write no address or image', async () => {
  const files = await sourceFiles(join(APP_ROOT, 'src'));
  const paths = files.map((file) => relative(APP_ROOT, file).split(sep).join('/'));
  assert.ok(paths.includes('src/components/betting-apps/AppRankList.astro'), 'the betting-apps components are walked');
  assert.ok(paths.includes('src/pages/[edition]/best-betting-apps/[country].astro'), 'the betting-apps pages are walked');
  const breaches = (await Promise.all(files.map(async (file) => bettingAppsBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('an app or regulator name, an address or a logo on a betting-apps page is caught however it is written', () => {
  const list = join(APP_ROOT, 'src/components/betting-apps/AppRankList.astro');
  assert.deepEqual(
    bettingAppsBreaches(
      list,
      [
        '<li>Sportsbet</li>',
        "const regulator = 'Gambling Commission';",
        '<a href="https://www.bet365.com">Join</a>',
        '<img src="/brand/apps/betano.svg" alt="" />',
        '<a href={country.registerUrl}>{country.regulatorShortName} public register</a>',
        '<h3>{app.name}</h3>',
      ].join('\n'),
    ),
    [
      "[peakodds.betting-apps] src/components/betting-apps/AppRankList.astro:1 writes 'Sportsbet' - take app and regulator names from src/data/betting-apps.ts",
      "[peakodds.betting-apps] src/components/betting-apps/AppRankList.astro:2 writes 'Gambling Commission' - take app and regulator names from src/data/betting-apps.ts",
      "[peakodds.betting-apps] src/components/betting-apps/AppRankList.astro:3 writes 'bet365' - take app and regulator names from src/data/betting-apps.ts",
      '[peakodds.betting-apps] src/components/betting-apps/AppRankList.astro:3 writes a web address or image - link only a register or notice from the data',
      '[peakodds.betting-apps] src/components/betting-apps/AppRankList.astro:4 writes a web address or image - link only a register or notice from the data',
    ],
  );
  assert.deepEqual(
    bettingAppsBreaches(join(APP_ROOT, 'src/pages/[edition]/[slug].astro'), '<p>Ladbrokes and Neds</p>'),
    ["[peakodds.betting-apps] src/pages/[edition]/[slug].astro:1 writes 'Ladbrokes' - take app and regulator names from src/data/betting-apps.ts"],
  );
  assert.deepEqual(bettingAppsBreaches(join(APP_ROOT, 'src/data/betting-apps.ts'), "['Sportsbet', 'Sportsbet Pty Ltd'],"), []);
  assert.deepEqual(bettingAppsBreaches(join(APP_ROOT, 'src/components/layout/SiteFooter.astro'), '<img class="mark" src="/brand/x.svg" />'), []);
});

// [peakodds.calculator-copy] over the calculator copy in data/calculators.ts:
// no competitor brand, no promise of a result and no bookmaker bonus or
// promotion wording. 'Free to use' describes the calculator and stays allowed;
// a 'free bet' is a bookmaker promotion. Its sibling test pins every FAQ money
// figure against the calculator maths.
const CALCULATOR_COPY = 'src/data/calculators.ts';
const BANNED_CALCULATOR_COPY =
  /\b(?:ace\s*odds|odds\s*checker|guarantee[ds]?|risk[\s-]*free|free\s+bets?|bonus(?:es)?|promo(?:tion)?s?|odds\s+boosts?|boosted|enhanced\s+odds|welcome\s+offers?|sign[\s-]*up\s+offers?|bet\s+credits?|money\s+back)\b/i;

/** The [peakodds.calculator-copy] breaches in `source`, a file at `file`: banned wording anywhere in data/calculators.ts. */
function calculatorCopyBreaches(file: string, source: string): string[] {
  const path = relative(APP_ROOT, file).split(sep).join('/');
  if (path !== CALCULATOR_COPY) return [];
  return source.split('\n').flatMap((line, index) => {
    const banned = BANNED_CALCULATOR_COPY.exec(line)?.[0];
    return banned
      ? [`[peakodds.calculator-copy] ${path}:${index + 1} writes '${banned}' - calculator copy names no competitor and has no promise, bonus or promotion wording`]
      : [];
  });
}

test('calculator copy names no competitor and has no promise, bonus or promotion wording', async () => {
  const files = await sourceFiles(join(APP_ROOT, 'src'));
  assert.ok(files.some((file) => relative(APP_ROOT, file).split(sep).join('/') === CALCULATOR_COPY), 'the calculator copy is walked');
  const breaches = (await Promise.all(files.map(async (file) => calculatorCopyBreaches(file, await readFile(file, 'utf8'))))).flat();
  assert.deepEqual(breaches, []);
});

test('a competitor, a promise or bonus wording in calculator copy is caught however it is written', () => {
  const copy = join(APP_ROOT, CALCULATOR_COPY);
  const rule = 'calculator copy names no competitor and has no promise, bonus or promotion wording';
  assert.deepEqual(
    calculatorCopyBreaches(
      copy,
      [
        "title: 'Bet Calculator - like AceOdds',",
        "intro: 'Better than Ace Odds or OddsChecker.',",
        "answer: 'A GUARANTEED profit, risk free.',",
        "keywords: ['free bet calculator'],",
        "question: 'How does the Lucky 15 bonus work?',",
        "answer: 'Use a sign-up offer or a promotion with boosted odds.',",
        "description: 'A free-to-use bet calculator for every bet.',",
      ].join('\n'),
    ),
    [
      `[peakodds.calculator-copy] ${CALCULATOR_COPY}:1 writes 'AceOdds' - ${rule}`,
      `[peakodds.calculator-copy] ${CALCULATOR_COPY}:2 writes 'Ace Odds' - ${rule}`,
      `[peakodds.calculator-copy] ${CALCULATOR_COPY}:3 writes 'GUARANTEED' - ${rule}`,
      `[peakodds.calculator-copy] ${CALCULATOR_COPY}:4 writes 'free bet' - ${rule}`,
      `[peakodds.calculator-copy] ${CALCULATOR_COPY}:5 writes 'bonus' - ${rule}`,
      `[peakodds.calculator-copy] ${CALCULATOR_COPY}:6 writes 'sign-up offer' - ${rule}`,
    ],
  );
  assert.deepEqual(calculatorCopyBreaches(copy, "answer: 'Oddschecker'"), [
    `[peakodds.calculator-copy] ${CALCULATOR_COPY}:1 writes 'Oddschecker' - ${rule}`,
  ]);
  assert.deepEqual(calculatorCopyBreaches(join(APP_ROOT, 'src/components/calculator/BetCalculator.astro'), 'title="Bonus"'), []);
});
