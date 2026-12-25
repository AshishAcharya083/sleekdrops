/**
 * The calculator shell and the main bet calculator. The site has no layout
 * harness (the pages were measured in Chromium at 1280, 834 and 390px), so
 * these guard the markup and declarations that keep the figures in view,
 * announced and honest, the place-terms prompt live, and motion opt-in.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentStyles, cssRule, mediaBlock, readSource, withoutMotionBlocks } from '../../lib/source-test.ts';

const shell = readSource('../components/calculator/CalculatorShell.astro');
const resultsBarSource = readSource('../components/calculator/ResultsBar.astro');
const resultsBar = componentStyles(resultsBarSource);
const betResultsSource = readSource('../components/calculator/BetResults.astro');
const betResults = componentStyles(betResultsSource);
const calculatorSource = readSource('../components/calculator/BetCalculator.astro');
const rowSource = readSource('../components/calculator/SelectionRow.astro');
const chipRailSource = readSource('../components/calculator/ChipRail.astro');
const chipRail = componentStyles(chipRailSource);
const oddsField = readSource('../components/calculator/OddsField.astro');
const page = readSource('../pages/[edition]/[calculator].astro');

const CALCULATOR_STYLES = [
  'BetCalculator',
  'BetResults',
  'ChipRail',
  'OddsField',
  'OutcomeChips',
  'ResultsBar',
  'Segmented',
  'SelectionRow',
  'Switch',
].map((name) => componentStyles(readSource(`../components/calculator/${name}.astro`)));

test('the results sit beside the form and stick while it scrolls, then become a bar stuck to the foot at 1020px', () => {
  assert.match(cssRule(componentStyles(shell), '.calc'), /grid-template-columns:\s*minmax\(0, 1\.45fr\) minmax\(340px, 1fr\)/);
  assert.match(mediaBlock(componentStyles(shell), 1020, '.calc'), /grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(cssRule(resultsBar, '.results'), /position:\s*sticky/);
  const bar = mediaBlock(resultsBar, 1020, '.results');
  assert.match(bar, /bottom:\s*0/);
  assert.match(bar, /margin-inline:\s*calc\(-1 \* var\(--gutter\)\)/, 'the bar runs the full width of the window');
});

test('the figures change inside one polite live region, labelled a potential return and not a prediction', () => {
  assert.match(resultsBarSource, /role="status" aria-live="polite" aria-atomic="true"/);
  assert.match(betResultsSource, /caption="Potential return, not a prediction"/);
  assert.match(betResultsSource, /label: 'Potential return'/);
  assert.doesNotMatch(betResultsSource + resultsBarSource, /animat|@keyframes/, 'figures never count up');
});

test('at 1020px and below the working opens from a 44px toggle above the figures and scrolls inside itself', () => {
  assert.match(betResultsSource, /aria-expanded="false"[\s\S]*aria-controls="bet-working"/);
  const narrow = mediaBlock(betResults, 1020, '.toggle');
  assert.match(narrow, /\.toggle\s*\{[^}]*order:\s*1;[^}]*min-height:\s*var\(--tap-target\)/);
  assert.match(narrow, /\.working\s*\{[^}]*order:\s*2;[^}]*max-height:\s*min\(46vh, 340px\)/);
  assert.match(cssRule(betResults, '.toggle'), /display:\s*none/, 'above 1020px the working always shows');
});

test('the place-terms prompt speaks from a status region that is always on the page', () => {
  assert.match(calculatorSource, /<div role="status">\s*<p class="prompt" data-bet-place-prompt hidden=\{!start\.placePrompt\}>/);
  assert.match(calculatorSource, /Choose place terms to see your return/);
});

test('an odds field keeps its text input first, so pages find it as [hook] input', () => {
  const markup = oddsField.slice(oddsField.indexOf('<div class="odds"'));
  assert.ok(markup.indexOf('<InputBox') < markup.indexOf('<OddsFormatToggle'));
});

test('every selection row control has a visible label or a name, and decorative glyphs are hidden', () => {
  assert.match(rowSource, /aria-label=\{`Remove selection \$\{number\}`\}/);
  assert.match(rowSource, /aria-label="Fewer runners"/);
  assert.match(rowSource, /aria-label="More runners"/);
  assert.match(rowSource, /<span class="number" aria-hidden="true"/);
  assert.match(chipRailSource, /<i aria-hidden="true">\{option\.badge\.text\}<\/i>/);
});

test('the page carries no-ads, copy-link, reset and the edition notice, and keeps state in the address only', () => {
  assert.match(shell, /No ads or bookmaker links/);
  assert.match(shell, /hooks=\{\{ 'data-copy-link': '' \}\}/);
  assert.match(shell, /<HelpStrip edition=\{edition\} look="card" \/>/);
  assert.match(page, /data-reset-bet/);
  const scripts = readSource('../scripts/bet-calculator.ts') + readSource('../scripts/calculator-shell.ts');
  assert.doesNotMatch(scripts, /localStorage|sessionStorage|document\.cookie/);
});

test('bet type chips wrap on wider screens and scroll in one row on phones', () => {
  assert.match(calculatorSource, /<ChipRail[^>]*layout="scroll"/);
  assert.match(cssRule(chipRail, '.rail'), /flex-wrap:\s*wrap/);
  const phone = cssRule(mediaBlock(chipRail, 640, ".rail[data-layout='scroll']"), ".rail[data-layout='scroll']");
  assert.match(phone, /flex-wrap:\s*nowrap/);
  assert.match(phone, /overflow-x:\s*auto/);
});

test('a chip drawn hidden stays hidden in every rail layout', () => {
  assert.match(cssRule(chipRail, '.chip[hidden]'), /display:\s*none/);
  const chipDisplays = [...chipRail.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .map(([, selector, body]) => ({ selector: selector.trim(), body }))
    .filter(({ selector, body }) => /\.chip(?::not\(\[hidden\]\))?$/.test(selector) && /(?<![\w-])display:/.test(body));
  assert.ok(chipDisplays.length > 0);
  for (const { selector } of chipDisplays) {
    assert.ok(selector === '.chip' || selector.endsWith(':not([hidden])'), `${selector} would outrank .chip[hidden]`);
  }
});

test('press transitions run only where motion is welcome', () => {
  for (const css of CALCULATOR_STYLES) assert.doesNotMatch(withoutMotionBlocks(css), /transition/);
});
