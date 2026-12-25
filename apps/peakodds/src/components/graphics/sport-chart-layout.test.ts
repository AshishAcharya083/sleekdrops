/**
 * The sport charts' layout. The site has no layout harness (the charts were
 * measured in Chromium at 1280, 834 and 390px), so these guard the
 * declarations that swap a progression chart to its compact drawing in a
 * narrow column, keep a playing surface whole, show every chart's tables
 * under Show the data and let wide tables scroll.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGraphicBlock, type GraphicBlock } from '../../lib/graphic-spec.ts';
import { progressionView } from '../../lib/progression-chart.ts';
import { placementView } from '../../lib/sport-surfaces.ts';
import { componentStyles, cssRule, mediaBlock, readSource } from '../../lib/source-test.ts';

const svgSource = readSource('../components/graphics/ChartSvg.astro');
const svg = componentStyles(svgSource);
const chartSource = readSource('../components/graphics/SportChart.astro');
const chart = componentStyles(chartSource);
const frameSource = readSource('../components/graphics/GraphicFrame.astro');
const frame = componentStyles(frameSource);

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
  assert.match(mediaBlock(chart, 640, '.table'), /overflow-wrap:\s*normal/);
});

/** The frame's markup for a data slot shown under Show the data. */
function disclosureMarkup(): string {
  const match = /dataDisclosure \? \(([\s\S]*?)\) : \(/.exec(frameSource);
  assert.ok(match, 'the frame no longer renders a data disclosure when asked to');
  return match[1];
}

test('a sport chart’s tables sit in the frame’s data slot, shown to everyone under a native Show the data disclosure', () => {
  assert.match(chartSource, /<GraphicFrame[^>]*\sdataDisclosure\s*>/);
  assert.match(chartSource, /<Fragment slot="data">\s*\{\s*view\.tables\.map/);
  const disclosure = disclosureMarkup();
  assert.match(disclosure, /^\s*<details class="data">\s*<summary>[\s\S]*Show the data[\s\S]*<\/summary>\s*<slot name="data" \/>\s*<\/details>\s*$/);
  assert.doesNotMatch(disclosure, /visually-hidden|tabindex/);
  assert.doesNotMatch(chart, /\.table-wrap[^{]*\{[^}]*(?:clip|position:\s*absolute|display:\s*none)/);
});

test('the Show the data toggle is a tap target and keeps a visible focus ring', () => {
  assert.match(cssRule(frame, '.data summary'), /min-height:\s*var\(--tap-target\)/);
  assert.match(cssRule(frame, '.data summary:focus-visible'), /outline:\s*var\(--focus-ring\)/);
});

/** One sample block per progression kind and placement surface, as the agent writes them. */
const SAMPLES: readonly unknown[] = [
  { type: 'progression-chart', data: { sport: 'Cricket', kind: 'worm', periodLabel: 'Over', series: [{ label: 'Team A', values: [8, 6] }], markers: [{ series: 0, period: 1, label: 'Opener' }] } },
  { type: 'progression-chart', data: { sport: 'Cricket', kind: 'manhattan', periodLabel: 'Over', series: [{ label: 'Team A', values: [8, 6] }] } },
  { type: 'progression-chart', data: { sport: 'AFL', kind: 'scoring-worm', periodLabel: 'Quarter', series: [{ label: 'Team A', values: [20, 21] }, { label: 'Team B', values: [16, 32] }] } },
  { type: 'progression-chart', data: { sport: 'Football', kind: 'xg-race', periodLabel: '15 minutes', series: [{ label: 'Home', values: [0.1, 0.4] }, { label: 'Away', values: [0.2, 0] }] } },
  ...(['pitch-map', 'wagon-wheel'] as const).map((surface) => ({ type: 'surface-placement', data: { sport: 'Cricket', surface, marks: [{ x: 0.5, y: 0.6, outcome: '4' }] } })),
  { type: 'surface-placement', data: { sport: 'Football', surface: 'shot-map', marks: [{ x: 0.5, y: 0.2, outcome: 'Goal' }] } },
  { type: 'surface-placement', data: { sport: 'Basketball', surface: 'shot-chart', marks: [{ x: 0.5, y: 0.2, outcome: 'Made' }] } },
  { type: 'surface-placement', data: { sport: 'Tennis', surface: 'serve-placement', marks: [{ x: 0.2, y: 0.3, outcome: 'Ace' }] } },
];

function sample(block: unknown): GraphicBlock {
  const parsed = parseGraphicBlock(JSON.stringify({ title: 'Chart', alt: 'A chart.', sources: [{ label: 'Research notes' }], assumptions: [], ...(block as object) }));
  assert.ok(parsed, 'the sample block parses');
  return parsed;
}

test('every progression kind and placement surface draws through the sport chart body, with tables for its disclosure', () => {
  for (const component of ['ProgressionChart', 'SurfacePlacement']) {
    assert.match(readSource(`../components/graphics/${component}.astro`), /<SportChart\b/, `${component} renders through SportChart`);
  }
  for (const graphic of SAMPLES.map(sample)) {
    const view = graphic.type === 'progression-chart' ? progressionView(graphic) : graphic.type === 'surface-placement' ? placementView(graphic) : null;
    assert.ok(view, `${graphic.type} is a sport chart`);
    assert.ok(view.tables.length > 0, `${graphic.type} ${JSON.stringify(graphic.data).slice(0, 60)} has a table to show`);
    assert.ok(view.tables.every((table) => table.rows.length > 0));
  }
});
