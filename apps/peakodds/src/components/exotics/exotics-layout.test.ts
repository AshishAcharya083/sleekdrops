/**
 * The flexi calculator's results. The site has no layout harness, so these
 * guard the markup and declarations that keep the figures and their lines in
 * the one sticky ResultsBar.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentStyles, cssRule, mediaBlock, readSource } from '../../lib/source-test.ts';

const resultsSource = readSource('../components/exotics/ExoticsResults.astro');
const results = componentStyles(resultsSource);

test('the flexi results lines sit in the sticky results bar, not in a wrapper that stops it sticking', () => {
  const markup = resultsSource.split('<script>')[0] ?? '';
  assert.match(markup, /---\s*<ResultsBar caption="Estimate" figures=\{EXOTICS_FIGURES\}>/, 'the bar is the top-level element');
  assert.match(markup, /<\/ResultsBar>\s*$/, 'every line is in the bar\'s slot');
  assert.match(cssRule(results, '.working'), /display:\s*contents/, 'the toggle and lines are items of the bar');
});

test('at 1020px and below the flexi working opens from a 44px toggle above the figures', () => {
  const narrow = mediaBlock(results, 1020, '.toggle');
  assert.match(narrow, /\.toggle\s*\{[^}]*order:\s*1;[^}]*min-height:\s*var\(--tap-target\)/);
  assert.match(narrow, /\.lines\s*\{[^}]*order:\s*2;[^}]*max-height:\s*min\(46vh, 340px\)/);
});
