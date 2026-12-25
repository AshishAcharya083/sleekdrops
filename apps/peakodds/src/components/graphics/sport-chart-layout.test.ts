/**
 * The sport charts' layout. The site has no layout harness (the charts were
 * measured in Chromium at 1280, 834 and 390px), so these guard the
 * declarations that swap a progression chart to its compact drawing in a
 * narrow column, keep a playing surface whole and let wide tables scroll.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentStyles, cssRule, mediaBlock, readSource } from '../../lib/source-test.ts';

const svgSource = readSource('../components/graphics/ChartSvg.astro');
const svg = componentStyles(svgSource);
const chart = componentStyles(readSource('../components/graphics/SportChart.astro'));

/** The body of the first `@container (max-width: <px>px)` block in `css`. */
function containerBlock(css: string, maxWidth: number): string {
  const open = new RegExp(`@container\\s*\\(max-width:\\s*${maxWidth}px\\)\\s*\\{`).exec(css);
  assert.ok(open, `no @container (max-width: ${maxWidth}px) block`);
  let depth = 1;
  let end = open.index + open[0].length;
  for (; end < css.length && depth > 0; end++) {
    if (css[end] === '{') depth++;
    else if (css[end] === '}') depth--;
  }
  return css.slice(open.index + open[0].length, end - 1);
}

test('the chart body is the size container its drawings swap by', () => {
  assert.match(cssRule(chart, '.sport-chart'), /container-type:\s*inline-size/);
});

test('a progression chart shows its wide drawing, and its compact one in a column 560px or narrower', () => {
  assert.match(cssRule(svg, ".chart-svg[data-fit='compact']"), /display:\s*none/);
  const narrow = containerBlock(svg, 560);
  assert.match(cssRule(narrow, ".chart-svg[data-fit='wide']"), /display:\s*none/);
  assert.match(cssRule(narrow, ".chart-svg[data-fit='compact']"), /display:\s*block/);
});

test('a playing surface keeps its whole shape and grows its text in a narrow column to the sizes its labels are placed at', () => {
  assert.match(cssRule(svg, ".chart-svg[data-fit='surface']"), /max-width:\s*460px/);
  const narrow = cssRule(containerBlock(svg, 560), ".chart-svg[data-fit='surface']");
  assert.match(narrow, /--chart-text:\s*var\(--narrow-text\)/);
  assert.match(narrow, /--chart-text-big:\s*var\(--narrow-text-big\)/);
  assert.match(narrow, /--chart-text-zone:\s*var\(--narrow-text-zone\)/);
  assert.match(svgSource, /--narrow-text: \$\{NARROW_SURFACE_TEXT\.text\}px/);
});

test('a data table scrolls inside its own box on a phone', () => {
  assert.match(mediaBlock(chart, 640, '.table-wrap'), /overflow-x:\s*auto/);
});
