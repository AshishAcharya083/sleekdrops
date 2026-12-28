/**
 * The Overview tab used to return early on any poll error, so a single failed
 * 4s poll - a transient 500, or a 401 after the sign-in ended - threw
 * away the payload it had just rendered and left the operator's landing screen
 * as one banner. Every other tab already rendered the banner above the data it
 * was holding.
 *
 * The panel has no component test harness (a .tsx cannot be imported by
 * node's type stripping), so these guard the sources the way the layout suites
 * already do: the page must keep its content while an error is present, the
 * placeholder must belong to the first load alone, and no tab may go back to
 * calling every failure "API unreachable".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

const overview = read('./pages/Overview.tsx');
const hooks = read('./hooks.ts');
const pageDir = fileURLToPath(new URL('./pages', import.meta.url));
const pollingPages = readdirSync(pageDir)
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => ({ name: f, source: readFileSync(`${pageDir}/${f}`, 'utf8') }))
  .filter((page) => page.source.includes('usePoll<'));

test('a failed poll keeps the payload the page is already showing', () => {
  const failurePath = /\.catch\(\([^)]*\) => \{([\s\S]*?)\n {6}\}\);/.exec(hooks);
  assert.ok(failurePath, 'usePoll no longer has a recognisable failure path');
  assert.doesNotMatch(failurePath[1], /setData\(/, 'a failed poll must not touch the last good data');
});

test('usePoll hands the tabs a classified failure, not a bare message', () => {
  assert.match(hooks, /error: ApiError \| null/, 'the banner needs the failure kind to describe it');
  assert.match(hooks, /setError\(toApiError\(e\)\)/);
  assert.match(hooks, /captureError\(e, \{ route: path, action: ACTIONS\.dataPoll \}\)/, 'every failed poll is still reported');
  assert.match(hooks, /intervalMs = 4000/, 'the 4s cadence is unchanged');
});

test('the Overview renders its content alongside the banner, never instead of it', () => {
  assert.doesNotMatch(
    overview,
    /if \(error\) return/,
    'returning on error is exactly the bug: the stat grid and sessions table disappear',
  );
  const grid = overview.indexOf('<div className="stat-grid">');
  const table = overview.indexOf('<SessionTable');
  const banner = overview.lastIndexOf(
    '<ApiErrorBanner error={error ?? board.error ?? history.error} onRetry={retryAll} />',
    grid,
  );
  assert.ok(banner !== -1, 'the banner, with its Retry, sits above the stat grid');
  assert.ok(grid !== -1 && table > grid, 'the stat grid and the sessions table are still rendered');
});

test('only a first load that never succeeded shows the loading placeholder', () => {
  // A failure is named, with Retry, and anything else is a first load in
  // progress. The site card renders in both: it comes from the platform list
  // the shell holds, not from these polls.
  const placeholder =
    /if \(!data\) \{\s*return \(\s*<>\s*<SiteCard platform=\{platform\} \/>\s*\{error \? <ApiErrorBanner error=\{error\} onRetry=\{retryAll\} \/> : <OverviewSkeleton \/>\}/;
  assert.match(
    overview,
    placeholder,
    'with no data the tab shows the site card, then the failure if there is one and the placeholder otherwise',
  );
  assert.match(overview, /function NeedsAttentionSkeleton\(\)/, 'the placeholder is a real surface');
  assert.match(
    overview,
    /<div className="stat-grid" aria-busy="true">/,
    'and the stat tiles have one too, announced as loading',
  );
});

test('Retry reloads every poll on the Overview at once', () => {
  const retry = /const retryAll = \(\) => \{([\s\S]*?)\};/.exec(overview);
  assert.ok(retry, 'the Overview no longer has one retry for all its polls');
  for (const poll of ['refresh()', 'board.refresh()', 'history.refresh()']) {
    assert.ok(retry[1].includes(poll), `Retry must call ${poll}`);
  }
  assert.equal(
    overview.match(/<ApiErrorBanner error=\{[^}]*\} onRetry=\{retryAll\} \/>/g)?.length,
    2,
    'both the never-loaded and the stale banner offer it',
  );
});

test('the Overview marks the sections the agent could not load', () => {
  assert.match(overview, /data\.failedSections \?\? \[\]/, 'partial failures come back in the payload');
  assert.match(overview, /className="warn-banner"/, 'stale figures are flagged, not silently shown');
});

test('no tab explains a failure as "API unreachable" any more', () => {
  for (const { name, source } of pollingPages) {
    assert.doesNotMatch(source, /API unreachable/, `${name}: the cause comes from the failure kind`);
    // Props beyond `error` are allowed (the offer screens pass onRetry); what
    // this guards is that no tab writes its own banner copy.
    assert.match(source, /<ApiErrorBanner error=\{error\}[^>]*\/>/, `${name}: uses the shared banner`);
  }
});

test('every polling tab is covered by that guarantee', () => {
  assert.deepEqual(
    pollingPages.map((p) => p.name).sort(),
    [
      'BettingLinks.tsx',
      'Channels.tsx',
      'ClaudeTokenPool.tsx',
      'Deals.tsx',
      'Offers.tsx',
      'Overview.tsx',
      'Pipeline.tsx',
      'Published.tsx',
      'Sessions.tsx',
      'Settings.tsx',
      'Topics.tsx',
    ],
  );
});
