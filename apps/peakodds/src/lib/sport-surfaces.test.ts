import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlaps, type Shape } from './chart-shapes.ts';
import { parseGraphicBlock, type GraphicOf, type Surface } from './graphic-spec.ts';
import { renderBody } from './markdown.ts';
import { markPoint, outcomeWords, placementView, rankedOutcomes, shareTexts, surfaceScene, textBox, zoneOf } from './sport-surfaces.ts';

type Mark = GraphicOf<'surface-placement'>['data']['marks'][number];

/** A sample block as the agent writes it, through the site's own parser. */
function placement(sport: string, surface: Surface, marks: Mark[]): GraphicOf<'surface-placement'> {
  const block = parseGraphicBlock(
    JSON.stringify({
      type: 'surface-placement',
      title: 'Where it happened',
      alt: 'Every mark on the playing area.',
      sources: [{ label: 'Research notes' }],
      assumptions: [],
      data: { sport, surface, marks },
    }),
  );
  assert.ok(block?.type === 'surface-placement', 'the sample block parses');
  return block;
}

const pitchMap = placement('Cricket', 'pitch-map', [
  { x: 0.5, y: 0.6, outcome: 'Dot' },
  { x: 0.45, y: 0.62, outcome: 'Dot' },
  { x: 0.52, y: 1, outcome: 'Wicket', label: 'Bowled' },
]);

const wagonWheel = placement('Cricket', 'wagon-wheel', [
  { x: 0.1, y: 0.4, outcome: '4' },
  { x: 0.9, y: 0.2, outcome: '6' },
  { x: 0.6, y: 0.8, outcome: '1' },
  { x: 0.5, y: 0.05, outcome: '4' },
]);

const shotMap = placement('Football', 'shot-map', [
  { x: 0.5, y: 0.05, outcome: 'Saved' },
  { x: 0.45, y: 0.2, outcome: 'Goal', label: '23′ Header' },
  { x: 0.2, y: 0.5, outcome: 'Off target' },
]);

const shotChart = placement('Basketball', 'shot-chart', [
  { x: 0.5, y: 0.1, outcome: 'Missed' },
  { x: 0.5, y: 0.7, outcome: 'Made' },
  { x: 0.98, y: 0.05, outcome: 'Made' },
  { x: 0.3, y: 0.3, outcome: 'Missed' },
]);

const serves = placement('Tennis', 'serve-placement', [
  { x: 0.05, y: 0.3, outcome: 'Ace' },
  { x: 0.48, y: 0.5, outcome: 'Returned' },
  { x: 0.55, y: 0.2, outcome: 'Ace' },
  { x: 0.95, y: 0.7, outcome: 'Fault' },
]);

const ALL = [pitchMap, wagonWheel, shotMap, shotChart, serves];

function flatten(shapes: readonly Shape[]): Shape[] {
  return shapes.flatMap((shape) => (shape.kind === 'group' ? flatten(shape.shapes) : [shape]));
}

function texts(shapes: readonly Shape[]): string[] {
  return flatten(shapes).flatMap((shape) => (shape.kind === 'text' ? [shape.text] : []));
}

test('a mark lands on the playing area the way the catalogue orients each surface', () => {
  // The wagon wheel's batter sits in the middle of the ground; the pitch map's
  // stumps at the foot of the strip; the shot map's goal and the court's
  // basket at the top; the serve's net at the foot of the service boxes.
  assert.deepEqual(markPoint('wagon-wheel', { x: 0.5, y: 0.5 }), { x: 220, y: 232 });
  assert.deepEqual(markPoint('pitch-map', { x: 0.5, y: 1 }), { x: 210, y: 470 });
  assert.deepEqual(markPoint('shot-map', { x: 0.5, y: 0 }).x, 235);
  assert.ok(markPoint('shot-map', { x: 0.5, y: 0 }).y < markPoint('shot-map', { x: 0.5, y: 1 }).y);
  assert.ok(markPoint('shot-chart', { x: 0.5, y: 0 }).y < markPoint('shot-chart', { x: 0.5, y: 1 }).y);
  assert.ok(markPoint('serve-placement', { x: 0, y: 1 }).y > markPoint('serve-placement', { x: 0, y: 0 }).y);
});

test('each mark falls in a named zone of its surface', () => {
  assert.equal(zoneOf('pitch-map', { x: 0.5, y: 0.6 }), 'Good length');
  assert.equal(zoneOf('pitch-map', { x: 0.5, y: 1 }), 'Yorker');
  assert.equal(zoneOf('pitch-map', { x: 0.5, y: 0.1 }), 'Short');
  assert.equal(zoneOf('wagon-wheel', { x: 0.1, y: 0.4 }), 'Left of the pitch');
  assert.equal(zoneOf('wagon-wheel', { x: 0.5, y: 0.05 }), 'In line with the pitch');
  assert.equal(zoneOf('shot-map', { x: 0.5, y: 0.05 }), 'Six-yard box');
  assert.equal(zoneOf('shot-map', { x: 0.45, y: 0.2 }), 'Penalty area');
  assert.equal(zoneOf('shot-map', { x: 0.2, y: 0.5 }), 'Outside the box');
  assert.equal(zoneOf('shot-chart', { x: 0.5, y: 0.1 }), 'Paint');
  assert.equal(zoneOf('shot-chart', { x: 0.98, y: 0.05 }), 'Three-point');
  assert.equal(zoneOf('shot-chart', { x: 0.5, y: 0.7 }), 'Three-point');
  assert.equal(zoneOf('shot-chart', { x: 0.3, y: 0.3 }), 'Mid-range');
  assert.equal(zoneOf('serve-placement', { x: 0.05, y: 0.3 }), 'Deuce · Wide');
  assert.equal(zoneOf('serve-placement', { x: 0.48, y: 0.5 }), 'Deuce · T');
  assert.equal(zoneOf('serve-placement', { x: 1, y: 0.5 }), 'Ad · Wide');
});

test('the key lists the outcome that matters first and run counts from most to fewest', () => {
  assert.deepEqual(rankedOutcomes(pitchMap.data.marks), ['Wicket', 'Dot']);
  assert.deepEqual(rankedOutcomes(shotMap.data.marks), ['Goal', 'Saved', 'Off target']);
  assert.deepEqual(rankedOutcomes(wagonWheel.data.marks), ['6', '4', '1']);
  assert.deepEqual(['1', '4'].map(outcomeWords), ['1 run', '4 runs']);
  assert.deepEqual(placementView(wagonWheel).legend.map((entry) => entry.label), ['6 runs', '4 runs', '1 run']);
});

test('no two outcomes share a mark shape in the key', () => {
  for (const graphic of ALL) {
    const swatches = placementView(graphic).legend.map((entry) => JSON.stringify(entry.swatch.shapes));
    assert.equal(new Set(swatches).size, swatches.length, `${graphic.data.surface} keys differ by shape`);
  }
});

test('the tables count every mark by outcome and by zone', () => {
  const [byOutcome, byLength] = placementView(pitchMap).tables;
  assert.deepEqual(byOutcome.head, ['Outcome', 'Balls', 'Share', 'Notes']);
  assert.deepEqual(byOutcome.rows, [
    { head: 'Wicket', cells: ['1', '33%', 'Bowled'] },
    { head: 'Dot', cells: ['2', '67%', ''] },
  ]);
  assert.deepEqual(byOutcome.foot, { head: 'Total', cells: ['3', '100%', ''] });
  assert.deepEqual(byLength.head, ['Length', 'Balls', 'Wicket', 'Dot']);
  assert.deepEqual(
    byLength.rows.map((row) => [row.head, ...row.cells]),
    [
      ['Short', '0', '0', '0'],
      ['Short of a length', '0', '0', '0'],
      ['Good length', '2', '0', '2'],
      ['Full', '0', '0', '0'],
      ['Yorker', '1', '1', '0'],
    ],
  );

  for (const graphic of ALL) {
    const [first, second] = placementView(graphic).tables;
    const counted = (rows: typeof first.rows) => rows.reduce((sum, row) => sum + Number(row.cells[0]), 0);
    assert.equal(counted(first.rows), graphic.data.marks.length);
    assert.equal(counted(second.rows), graphic.data.marks.length);
  }
});

test('the notes column is left out when no mark has a label', () => {
  const [byOutcome, bySide] = placementView(wagonWheel).tables;
  assert.deepEqual(byOutcome.head, ['Outcome', 'Shots', 'Share']);
  assert.deepEqual(bySide.head, ['Side', 'Shots', '6 runs', '4 runs', '1 run']);
});

test('the result line counts the marks and each outcome', () => {
  assert.equal(placementView(pitchMap).result, '3 balls · Wicket: 1 · Dot: 2');
  assert.equal(placementView(serves).result, '4 serves · Ace: 2 · Returned: 1 · Fault: 1');
  assert.match(placementView(shotChart).summary, /^Shot chart of 4 shots on a half court, basket at the top\. Made: 2, Missed: 2\./);
});

test('labels are written beside their marks only while there are few of them', () => {
  assert.ok(texts(surfaceScene(shotMap.data).shapes).includes('23′ Header'));
  const crowded = placement(
    'Football',
    'shot-map',
    Array.from({ length: 9 }, (_, index) => ({ x: 0.1 * index + 0.05, y: 0.3, outcome: 'Saved', label: `Shot ${index + 1}` })),
  );
  const words = texts(surfaceScene(crowded.data).shapes);
  assert.ok(!words.some((text) => text.startsWith('Shot ')), 'nine labels stay in the table only');
  assert.match(placementView(crowded).tables[0].rows[0].cells[2], /^Shot 1; Shot 2/);
});

/** The labels written beside marks: strong text on a paper halo. */
function markLabelTexts(shapes: readonly Shape[]): Extract<Shape, { kind: 'text' }>[] {
  return flatten(shapes).filter((shape): shape is Extract<Shape, { kind: 'text' }> => shape.kind === 'text' && shape.halo === true && shape.tone === 'strong');
}

test('marks at the same spot share one label, so no label is drawn over another', () => {
  const penalties = placement('Football', 'shot-map', [
    { x: 0.5, y: 0.2095, outcome: 'Goal', label: '12′ pen' },
    { x: 0.5, y: 0.2095, outcome: 'Goal', label: '78′ pen' },
  ]);
  assert.deepEqual(markLabelTexts(surfaceScene(penalties.data).shapes).map((label) => label.text), ['12′ pen · 78′ pen']);
});

test('mark labels keep clear of each other and of every other word on the surface at phone text sizes', () => {
  const crowded = [
    placement('Cricket', 'pitch-map', [
      { x: 0.5, y: 0.6, outcome: 'Dot' },
      { x: 0.45, y: 0.62, outcome: 'Dot' },
      { x: 0.52, y: 0.55, outcome: 'Wicket', label: 'Caught' },
      { x: 0.48, y: 0.57, outcome: 'Wicket', label: 'Bowled' },
      { x: 0.55, y: 0.95, outcome: 'Wicket', label: 'LBW' },
    ]),
    placement('Football', 'shot-map', [
      { x: 0.45, y: 0.1, outcome: 'Goal', label: '34′ header' },
      { x: 0.55, y: 0.12, outcome: 'Saved', label: '40′ volley' },
      { x: 0.5, y: 0.2095, outcome: 'Goal', label: '12′ pen' },
    ]),
    placement('Tennis', 'serve-placement', [
      { x: 0.05, y: 0.3, outcome: 'Ace', label: '1st set' },
      { x: 0.08, y: 0.32, outcome: 'Ace', label: '3rd set' },
    ]),
  ];
  for (const graphic of crowded) {
    const scene = surfaceScene(graphic.data);
    const words = flatten(scene.shapes).filter((shape): shape is Extract<Shape, { kind: 'text' }> => shape.kind === 'text');
    const labels = markLabelTexts(scene.shapes);
    assert.equal(labels.length, graphic.data.marks.filter((mark) => mark.label !== undefined).length);
    for (const label of labels) {
      const box = textBox(label);
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= scene.width && box.y + box.height <= scene.height, `${label.text} stays on the drawing`);
      for (const other of words.filter((word) => word !== label)) {
        assert.ok(!overlaps(box, textBox(other)), `${label.text} keeps clear of ${other.text}`);
      }
    }
  }
});

test('serve zone shares keep off the serves and off each other at phone text sizes', () => {
  const column = (x: number, count: number): Mark[] =>
    Array.from({ length: count }, (_, index) => ({ x, y: 0.45 + (0.4 * index) / Math.max(1, count - 1), outcome: index % 2 === 0 ? 'Ace' : 'Returned' }));
  const graphic = placement('Tennis', 'serve-placement', [
    ...column(0.08, 7),
    ...column(0.25, 3),
    ...column(0.42, 4),
    ...column(0.58, 3),
    ...column(0.75, 3),
    ...column(0.92, 2),
  ]);
  const scene = surfaceScene(graphic.data);
  const marks = graphic.data.marks.map((mark) => {
    const { x, y } = markPoint('serve-placement', mark);
    return { x: x - 5.5, y: y - 5.5, width: 11, height: 11 };
  });
  const figures = flatten(scene.shapes).filter(
    (shape): shape is Extract<Shape, { kind: 'text' }> => shape.kind === 'text' && /^(?:\d+%|\(\d+\))$/.test(shape.text),
  );
  assert.deepEqual(
    figures.filter((figure) => figure.text.endsWith('%')).map((figure) => figure.text),
    ['50%', '21%', '29%', '38%', '37%', '25%'],
  );
  for (const figure of figures) {
    const box = textBox(figure);
    for (const mark of marks) assert.ok(!overlaps(box, mark), `${figure.text} keeps off the serve at ${mark.x},${mark.y}`);
    for (const other of figures.filter((word) => word !== figure && word.x !== figure.x)) {
      assert.ok(!overlaps(box, textBox(other)), `${figure.text} keeps clear of the next zone's ${other.text}`);
    }
  }
});

test('outcome shares add up to the 100% of their total row', () => {
  assert.deepEqual(shareTexts([19, 21]), ['48%', '52%']);
  assert.deepEqual(shareTexts([1, 1, 1]), ['34%', '33%', '33%']);
  assert.deepEqual(shareTexts([0, 0]), ['0%', '0%']);
  const shots = placement(
    'Basketball',
    'shot-chart',
    Array.from({ length: 40 }, (_, index) => ({ x: 0.5, y: 0.5, outcome: index < 19 ? 'Made' : 'Missed' })),
  );
  assert.deepEqual(placementView(shots).tables[0].rows.map((row) => row.cells[1]), ['48%', '52%']);
});

test('every surface draws one plot sized to the surface and painted only with design tokens', () => {
  for (const graphic of ALL) {
    const view = placementView(graphic);
    assert.deepEqual(view.plots.map((plot) => plot.fit), ['surface']);
    const scenes = [...view.plots.map((plot) => plot.scene), ...view.legend.map((entry) => entry.swatch)];
    for (const shape of scenes.flatMap((scene) => flatten(scene.shapes))) {
      if (shape.kind === 'text') continue;
      for (const paint of [shape.fill, shape.stroke]) {
        if (paint !== undefined) assert.match(paint, /^(?:var\(--[\w-]+\)|url\(#[\w-]+\)|none)$/);
      }
    }
  }
});

test('a surface-placement block in a post body comes out as a graphic segment for the page to draw', async () => {
  const segments = await renderBody(['Before.', '', '```graphic', JSON.stringify(shotMap), '```', '', 'After.'].join('\n'));
  assert.deepEqual(
    segments.map((segment) => (segment.kind === 'html' ? segment.html : segment.graphic)),
    ['<p>Before.</p>', shotMap, '<p>After.</p>'],
  );
});
