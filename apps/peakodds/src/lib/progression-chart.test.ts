import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Box, Scene, Shape } from './chart-shapes.ts';
import { parseGraphicBlock, type GraphicOf } from './graphic-spec.ts';
import { renderBody } from './markdown.ts';
import {
  margins,
  niceTicks,
  periodName,
  placeFlag,
  placeMomentLabel,
  placeWicketDiscs,
  powerplayOvers,
  progressionView,
  runningTotals,
  segmentMeetsBox,
  shortSideName,
  wormWinner,
} from './progression-chart.ts';

/** A sample block as the agent writes it, through the site's own parser. */
function chart(data: unknown, assumptions: string[] = []): GraphicOf<'progression-chart'> {
  const block = parseGraphicBlock(
    JSON.stringify({
      type: 'progression-chart',
      title: 'How the game went',
      alt: 'The game, period by period.',
      sources: [{ label: 'Research notes' }],
      assumptions,
      data,
    }),
  );
  assert.ok(block?.type === 'progression-chart', 'the sample block parses');
  return block;
}

const worm = chart({
  sport: 'Cricket',
  kind: 'worm',
  periodLabel: 'Over',
  series: [
    { label: 'Team A', values: [8, 6, 8, 9] },
    { label: 'Team B', values: [4, 7, 5, 9] },
  ],
  markers: [
    { series: 0, period: 1, label: 'Opener' },
    { series: 1, period: 2, label: 'Opener' },
    { series: 0, period: 3, label: 'No. 3' },
  ],
});

const manhattan = chart({
  sport: 'Cricket',
  kind: 'manhattan',
  periodLabel: 'Over',
  series: [
    { label: 'Team A', values: [8, 6, 12] },
    { label: 'Team B', values: [4, 11, 9] },
  ],
  markers: [
    { series: 1, period: 2, label: 'Wicket' },
    { series: 1, period: 2, label: 'Wicket' },
  ],
});

const basketball = chart({
  sport: 'Basketball',
  kind: 'scoring-worm',
  periodLabel: 'Quarter',
  series: [
    { label: 'Team A', values: [30, 24, 31, 27] },
    { label: 'Team B', values: [24, 33, 31, 24] },
  ],
});

const xgRace = chart({
  sport: 'Football',
  kind: 'xg-race',
  periodLabel: '15 minutes',
  series: [
    { label: 'Home', values: [0.13, 0.41, 0.18, 0.31, 0.87, 0.35] },
    { label: 'Away', values: [0.07, 0.14, 0.33, 0, 0.23, 0.13] },
  ],
  markers: [{ series: 0, period: 1, label: '23′' }],
});

function flatten(shapes: readonly Shape[]): Shape[] {
  return shapes.flatMap((shape) => (shape.kind === 'group' ? flatten(shape.shapes) : [shape]));
}

function texts(scene: Scene): string[] {
  return flatten(scene.shapes).flatMap((shape) => (shape.kind === 'text' ? [shape.text] : []));
}

function titles(scene: Scene): string[] {
  return scene.shapes.flatMap((shape) => (shape.kind === 'group' && shape.title ? [shape.title] : []));
}

test('worms and races draw the running total, starting from nothing', () => {
  assert.deepEqual(runningTotals([8, 6, 8]), [0, 8, 14, 22]);
  assert.deepEqual(runningTotals([0.13, 0.41, 0.18]), [0, 0.13, 0.54, 0.72]);
  assert.deepEqual(margins(basketball.data), [0, 6, -3, -3, 0]);
});

test('value axes step by 1, 2 or 5 times a power of ten up to a round top', () => {
  assert.deepEqual(niceTicks(176, 4), [0, 50, 100, 150, 200]);
  assert.deepEqual(niceTicks(12, 3), [0, 5, 10, 15]);
  assert.deepEqual(niceTicks(2.25, 5), [0, 0.5, 1, 1.5, 2, 2.5]);
  assert.deepEqual(niceTicks(0, 3), [0, 1]);
});

test('periods read the way fans name them', () => {
  assert.equal(periodName('Quarter', 1), 'Q2');
  assert.equal(periodName('Half', 0), '1st half');
  assert.equal(periodName('15 minutes', 2), '30-45′');
  assert.equal(periodName('Over', 4), 'Over 5');
});

test('a side keeps a short name at the end of its line', () => {
  assert.equal(shortSideName('Team A'), 'A');
  assert.equal(shortSideName('Home'), 'Home');
  assert.equal(shortSideName('Perth Scorchers'), 'PS');
  assert.equal(shortSideName('Collingwood'), 'COL');
  assert.equal(shortSideName('Team A [1]'), 'A');
});

test('a worm lists every over and every wicket with the score when it fell and who was out', () => {
  const view = progressionView(worm);
  assert.equal(view.kind, 'Worm');
  assert.equal(view.result, 'Team A 31/2 · Team B 25/1 · Team A won by 6 runs');
  assert.match(view.summary, /Team A 31, 2 wickets lost\. Team B 25, 1 wicket lost/);
  const [overs, fell] = view.tables;
  assert.deepEqual(overs.head, ['Over', 'Team A', 'Team B']);
  assert.deepEqual(overs.rows.map((row) => [row.head, ...row.cells]), [
    ['1', '8/0', '4/0'],
    ['2', '14/1', '11/0'],
    ['3', '22/1', '16/1'],
    ['4', '31/2', '25/1'],
  ]);
  assert.deepEqual(fell.head, ['Team', 'Wicket', 'Over', 'Score', 'Batter out']);
  assert.deepEqual(fell.rows.map((row) => [row.head, ...row.cells]), [
    ['Team A', '1', '2', '14/1', 'Opener'],
    ['Team A', '2', '4', '31/2', 'No. 3'],
    ['Team B', '1', '3', '16/1', 'Opener'],
  ]);
});

test('each wicket disc carries the same facts as the table on hover, in both sizes', () => {
  for (const plot of progressionView(worm).plots) {
    assert.deepEqual(titles(plot.scene), [
      'Team A wicket 1: 14/1, over 2, Opener out',
      'Team A wicket 2: 31/2, over 4, No. 3 out',
      'Team B wicket 1: 16/1, over 3, Opener out',
    ]);
  }
  assert.deepEqual(
    progressionView(worm).plots.map((plot) => plot.fit),
    ['wide', 'compact'],
  );
});

/** A worm of `overs` overs for two sides, with the given wickets. */
function oversWorm(overs: number, sides: [string, number[]][], markers: { series: number; period: number; label: string }[] = []) {
  return chart({
    sport: 'Cricket',
    kind: 'worm',
    periodLabel: 'Over',
    series: sides.map(([label, values]) => ({ label, values: values.length === overs ? values : Array.from({ length: overs }, (_, i) => values[i % values.length]) })),
    markers,
  });
}

function textShapes(scene: Scene): Extract<Shape, { kind: 'text' }>[] {
  return flatten(scene.shapes).filter((shape): shape is Extract<Shape, { kind: 'text' }> => shape.kind === 'text');
}

test('a worm shades the powerplay its innings length implies: six overs in a T20, ten in a one-day game', () => {
  assert.equal(powerplayOvers(20), 6);
  assert.equal(powerplayOvers(11), 6);
  assert.equal(powerplayOvers(50), 10);
  assert.equal(powerplayOvers(21), 10);
  assert.equal(powerplayOvers(10), null);
  assert.equal(powerplayOvers(90), null);

  const t20 = progressionView(oversWorm(20, [['Team A', [8]], ['Team B', [7]]]));
  assert.match(t20.summary, /Overs 1-6, the powerplay, are shaded\./);
  for (const plot of t20.plots) {
    const band = plot.scene.shapes.find((shape) => shape.kind === 'rect');
    assert.ok(band?.kind === 'rect', `${plot.fit}: a powerplay band`);
    const axis = flatten(plot.scene.shapes).find((shape) => shape.kind === 'line' && shape.y1 === shape.y2 && shape.strokeWidth === 2.5);
    assert.ok(axis?.kind === 'line');
    assert.equal(band.x, axis.x1, `${plot.fit}: the band starts at the first ball`);
    assert.ok(Math.abs(band.x + band.width - (axis.x1 + ((axis.x2 - axis.x1) * 6) / 20)) < 0.2, `${plot.fit}: the band ends after over 6`);
    assert.ok(texts(plot.scene).includes('Powerplay'));
  }
  const odi = progressionView(oversWorm(50, [['Team A', [6]], ['Team B', [5]]]));
  assert.match(odi.summary, /Overs 1-10, the powerplay/);
  assert.ok(!progressionView(worm).plots.some((plot) => texts(plot.scene).includes('Powerplay')), 'a four-over worm has no powerplay band');
  assert.ok(!progressionView(xgRace).plots.some((plot) => texts(plot.scene).includes('Powerplay')));
});

test('a worm names the winner, reading the first side as batting first', () => {
  const wicket = (series: number, period: number) => ({ series, period, label: 'W' });
  const defended = oversWorm(2, [['Team A', [90, 86]], ['Team B', [90, 82]]], [wicket(1, 0)]);
  assert.equal(wormWinner(defended.data), 'Team A won by 4 runs');
  const chased = oversWorm(2, [['Team A', [80, 80]], ['Team B', [90, 75]]], [wicket(1, 0), wicket(1, 1), wicket(0, 1)]);
  assert.equal(wormWinner(chased.data), 'Team B won by 8 wickets');
  assert.equal(progressionView(chased).result, 'Team A 160/1 · Team B 165/2 · Team B won by 8 wickets');
  assert.equal(wormWinner(oversWorm(2, [['Team A', [80, 80]], ['Team B', [90, 75]]]).data), 'Team B won');
  assert.equal(wormWinner(oversWorm(2, [['Team A', [80, 81]], ['Team B', [80, 80]]]).data), 'Team A won by 1 run');
  assert.equal(wormWinner(oversWorm(2, [['Team A', [80, 80]], ['Team B', [80, 80]]]).data), 'Match tied');
  assert.equal(wormWinner(manhattan.data), null, 'a Manhattan keeps its totals line');
  assert.equal(wormWinner(oversWorm(2, [['Team A', [80, 80.5]], ['Team B', [80, 80]]]).data), 'Team A won by 0.5 runs');
});

test('a side’s name and total at the end of its line stay inside the drawing, even an all-out one-day score', () => {
  const allOut = Array.from({ length: 10 }, (_, period) => ({ series: 0, period: period * 4, label: 'W' }));
  const india = Array.from({ length: 50 }, (_, over) => (over < 40 ? 7 : 6));
  const graphic = oversWorm(50, [['India', india], ['Australia', [6, 6, 7, 5]]], allOut);
  for (const plot of progressionView(graphic).plots) {
    const label = textShapes(plot.scene).find((shape) => shape.text === 'India 340/10');
    assert.ok(label, `${plot.fit}: the whole label is drawn`);
    assert.ok(label.x + label.text.length * 7.4 <= plot.scene.width, `${plot.fit}: ${label.text} ends inside the ${plot.scene.width}-unit drawing`);
  }
});

test('a moment’s label on an expected-goals race keeps off every line, the half-time rule and its label', () => {
  const race = chart({
    sport: 'Football',
    kind: 'xg-race',
    periodLabel: '15 minutes',
    series: [
      { label: 'Home', values: [0.2, 0.3, 0.1, 0.4, 0.2, 0.1] },
      { label: 'Away', values: [0.1, 0.2, 0.6, 0.2, 0.1, 0.3] },
    ],
    markers: [
      { series: 1, period: 2, label: '41′' },
      { series: 0, period: 3, label: '58′' },
    ],
  });
  for (const plot of progressionView(race).plots) {
    const scene = plot.scene;
    const lines = flatten(scene.shapes).flatMap((shape): [number, number][][] => {
      if (shape.kind === 'polyline') return [shape.points.split(' ').map((pair) => pair.split(',').map(Number) as [number, number])];
      const halfTimeRule = shape.kind === 'line' && shape.x1 === shape.x2 && shape.dash !== undefined;
      return halfTimeRule ? [[[shape.x1, shape.y1], [shape.x2, shape.y2]]] : [];
    });
    for (const label of textShapes(scene).filter((shape) => /′$/.test(shape.text) && /^\d+′$/.test(shape.text) && shape.halo)) {
      const box: Box = { x: label.x - (label.text.length * 7.4) / 2, y: label.y - 10, width: label.text.length * 7.4, height: 13 };
      for (const line of lines) {
        assert.ok(!line.some((point, index) => index > 0 && segmentMeetsBox(line[index - 1], point, box)), `${plot.fit}: ${label.text} keeps off ${JSON.stringify(line).slice(0, 40)}`);
      }
      const halfTime = textShapes(scene).find((shape) => shape.text === 'Half-time');
      assert.ok(halfTime);
      assert.ok(!(box.x < halfTime.x + 9 * 7.4 && halfTime.x < box.x + box.width && box.y < halfTime.y + 3 && halfTime.y - 10 < box.y + box.height), `${plot.fit}: ${label.text} keeps off the half-time label`);
    }
  }
});

test('a moment’s label moves off the line it would cross to the next clear side', () => {
  const frame = { left: 0, bottom: 200, width: 300 };
  const vertical: [number, number][] = [
    [100, 190],
    [100, 100],
    [200, 100],
  ];
  const below = placeMomentLabel([100, 100], 6, '41′', 1, frame, [vertical], []);
  assert.equal(below.side, 'above', 'the second side’s label skips below, where its own step runs');
  const boxed = placeMomentLabel([100, 100], 6, '41′', 0, frame, [vertical], [{ x: 80, y: 70, width: 40, height: 20 }]);
  assert.equal(boxed.side, 'left', 'a label skips a side another label already holds');
});

test('the batter column is left out when no wicket names a batter', () => {
  const [, fell] = progressionView(manhattan).tables;
  assert.deepEqual(fell.head, ['Team', 'Wicket', 'Over', 'Score']);
  assert.deepEqual(fell.rows.at(-1)?.cells, ['2', '3', '24/2']);
});

test('the key names each side and each side’s wicket disc, the second side’s line dashed', () => {
  const legend = progressionView(worm).legend;
  assert.deepEqual(legend.map((entry) => entry.label), ['Team A', 'Team B', 'Team A wicket', 'Team B wicket']);
  const dashed = flatten(legend[1].swatch.shapes).every((shape) => shape.kind === 'line' && shape.dash !== undefined);
  assert.ok(dashed, 'Team B’s key line is dashed, not only a different colour');
});

test('two wickets at the same point are nudged apart along their lines on the wide chart', () => {
  const lines = [
    [
      [0, 100],
      [10, 90],
      [20, 80],
    ],
    [
      [0, 100],
      [10, 90],
      [20, 70],
    ],
  ] as const;
  const fell = [
    { series: 0, period: 0 },
    { series: 1, period: 0 },
  ];
  const [first, second] = placeWicketDiscs(lines, fell, 'wide', { left: 0, right: 20, top: 0, bottom: 200 });
  assert.deepEqual([first.cx, first.cy, first.leaderFrom], [1, 99, null]);
  assert.deepEqual([second.cx, second.cy, second.leaderFrom], [19, 72, null]);
});

test('on the compact chart the later side’s disc moves below-right of the line on a leader', () => {
  const lines = [
    [
      [0, 100],
      [10, 90],
    ],
    [
      [0, 100],
      [10, 90],
    ],
  ] as const;
  const [first, second] = placeWicketDiscs(lines, [{ series: 0, period: 0 }, { series: 1, period: 0 }], 'compact', { left: 0, right: 100, top: 0, bottom: 200 });
  assert.deepEqual([first.cx, first.cy, first.leaderFrom], [10, 90, null]);
  assert.deepEqual([second.cx, second.cy], [21.4, 103.2]);
  assert.deepEqual(second.leaderFrom, [10, 90]);
});

test('on the compact chart a moved disc that would crowd the axis goes above-left instead', () => {
  const early = [
    [
      [0, 232],
      [30, 220],
    ],
    [
      [0, 232],
      [30, 221],
    ],
  ] as const;
  const [, second] = placeWicketDiscs(early, [{ series: 0, period: 0 }, { series: 1, period: 0 }], 'compact', { left: 0, right: 100, top: 18, bottom: 232 });
  assert.deepEqual([second.cx, second.cy, second.leaderFrom], [18.6, 207.8, [30, 221]]);
});

/** A 20-over worm with the over-by-over runs given, and its wickets as [series, period] pairs. */
function twentyOverWorm(first: number[], second: number[], fell: [number, number][]): GraphicOf<'progression-chart'> {
  return chart({
    sport: 'Cricket',
    kind: 'worm',
    periodLabel: 'Over',
    series: [
      { label: 'Team A', values: first },
      { label: 'Team B', values: second },
    ],
    markers: fell.map(([series, period]) => ({ series, period, label: 'Wicket' })),
  });
}

/** Each wicket disc's circle in a scene, by its hover title. */
function wicketCircles(scene: Scene): { title: string; cx: number; cy: number; r: number }[] {
  return scene.shapes.flatMap((shape) => {
    if (shape.kind !== 'group' || !shape.title) return [];
    const circle = flatten(shape.shapes).find((inner) => inner.kind === 'circle');
    return circle?.kind === 'circle' ? [{ title: shape.title, cx: circle.cx, cy: circle.cy, r: circle.r }] : [];
  });
}

test('wickets in the last over never cover a side’s end label, on the wide or the compact chart', () => {
  const lastOver = twentyOverWorm([...Array(19).fill(8), 11], [...Array(19).fill(8), 18], [
    [0, 19],
    [1, 19],
  ]);
  for (const plot of progressionView(lastOver).plots) {
    const labels = flatten(plot.scene.shapes).flatMap((shape) =>
      shape.kind === 'text' && /^[AB] \d+\/\d+$/.test(shape.text) ? [{ text: shape.text, x: shape.x, top: shape.y - 10, bottom: shape.y + 3 }] : [],
    );
    assert.deepEqual(labels.map((label) => label.text).sort(), ['A 163/1', 'B 170/1']);
    const discs = wicketCircles(plot.scene);
    assert.equal(discs.length, 2);
    for (const disc of discs) {
      const reach = disc.r + 1.25;
      for (const label of labels) {
        const apart = disc.cx + reach < label.x || disc.cy + reach < label.top || disc.cy - reach > label.bottom;
        assert.ok(apart, `${plot.fit}: ${disc.title} covers ${label.text}`);
      }
    }
    const [first, second] = discs;
    assert.ok(Math.hypot(first.cx - second.cx, first.cy - second.cy) >= 2 * first.r, `${plot.fit}: the two discs overlap`);
  }
});

test('two wickets in over 19 sit a disc and a bit either side of where they fell on the wide chart', () => {
  const mockup = twentyOverWorm(
    [8, 6, 8, 9, 8, 9, 7, 8, 9, 9, 7, 10, 8, 11, 10, 6, 9, 10, 12, 12],
    [4, 7, 5, 9, 6, 10, 10, 9, 8, 10, 12, 11, 11, 9, 10, 10, 8, 9, 6, 8],
    [
      [0, 1],
      [0, 6],
      [0, 11],
      [0, 15],
      [0, 17],
      [0, 18],
      [0, 19],
      [1, 2],
      [1, 7],
      [1, 13],
      [1, 16],
      [1, 18],
    ],
  );
  const wide = progressionView(mockup).plots.find((plot) => plot.fit === 'wide');
  assert.ok(wide);
  const byTitle = new Map(wicketCircles(wide.scene).map((disc) => [disc.title.split(':')[0], disc.cx]));
  assert.equal(byTitle.get('Team A wicket 6'), 555.8);
  assert.equal(byTitle.get('Team B wicket 5'), 573.8);
  assert.equal(byTitle.get('Team A wicket 7'), 592);
});

test('discs far enough apart stay on their lines where the wicket fell', () => {
  const lines = [
    [
      [0, 100],
      [50, 50],
    ],
    [
      [0, 100],
      [50, 80],
    ],
  ] as const;
  const discs = placeWicketDiscs(lines, [{ series: 0, period: 0 }, { series: 1, period: 0 }], 'wide', { left: 0, right: 50, top: 0, bottom: 200 });
  assert.deepEqual(discs.map((disc) => [disc.cx, disc.cy, disc.leaderFrom]), [
    [50, 50, null],
    [50, 80, null],
  ]);
});

const PLOT: Box = { x: 0, y: 0, width: 400, height: 200 };
const ZERO = 100;

test('a margin flag opens right of its dot, above for a lead and below for a deficit', () => {
  const flat = [
    [0, 100],
    [400, 100],
  ] as const;
  assert.deepEqual(placeFlag([200, 60], 6, 'wide', PLOT, ZERO, flat, []), { side: 'above-right', stem: 12, box: { x: 200, y: 14, width: 60, height: 34 } });
  assert.deepEqual(placeFlag([200, 140], -3, 'wide', PLOT, ZERO, flat, [])?.side, 'below-right');
  assert.deepEqual(placeFlag([200, 100], 0, 'compact', PLOT, ZERO, flat, [])?.box, { x: 200, y: 58, width: 56, height: 32 });
});

test('a flag moves to the next place when the worm runs through its first', () => {
  const rising = [
    [200, 60],
    [300, 0],
  ] as const;
  assert.equal(placeFlag([200, 60], 6, 'wide', PLOT, ZERO, rising, [])?.side, 'above-left');
});

test('a flag stays inside the plot and never crosses the zero line', () => {
  const flat = [
    [0, 100],
    [400, 100],
  ] as const;
  const atRightEdge = placeFlag([400, 60], 6, 'wide', PLOT, ZERO, flat, []);
  assert.equal(atRightEdge?.side, 'above-left');
  const nearZero = placeFlag([100, 90], 2, 'wide', PLOT, ZERO, flat, []);
  assert.ok(nearZero, 'the flag found a place');
  assert.ok(nearZero.box.y + nearZero.box.height <= ZERO, 'a lead’s flag stays above zero');
  assert.ok(nearZero.box.y >= PLOT.y);
});

test('a flag with no clear place is left off rather than drawn on the worm', () => {
  const steepPeak = [
    [0, 100],
    [100, 0],
    [200, 100],
  ] as const;
  assert.equal(placeFlag([100, 0], 6, 'wide', PLOT, ZERO, steepPeak, []), null);
});

test('a flag’s stem grows when every place at the first length is taken', () => {
  const flat = [
    [0, 100],
    [400, 100],
  ] as const;
  const blocked: Box[] = [
    { x: 100, y: 40, width: 200, height: 20 },
    { x: 0, y: 100, width: 400, height: 100 },
  ];
  const flag = placeFlag([200, 85], 6, 'wide', PLOT, ZERO, flat, blocked);
  assert.ok(flag, 'the flag found a place');
  assert.equal(flag.side, 'above-right');
  assert.equal(flag.stem, 47, 'the stem grew just far enough to clear the taken place');
  assert.ok(flag.box.y + flag.box.height + 2 <= 40, 'the flag cleared the obstacle');
});

test('a scoring worm reads the margin in words, with unsigned axis numbers and a flag at every break', () => {
  const view = progressionView(basketball);
  assert.equal(view.result, 'Team A 112-112 Team B');
  const [table] = view.tables;
  assert.deepEqual(table.head, ['Quarter', 'Team A', 'Team B', 'Score', 'Margin']);
  assert.deepEqual(table.rows.map((row) => [row.head, ...row.cells.slice(2)]), [
    ['Q1', '30-24', 'Team A by 6'],
    ['Q2', '54-57', 'Team B by 3'],
    ['Q3', '85-88', 'Team B by 3'],
    ['Q4', '112-112', 'Level'],
  ]);
  for (const plot of view.plots) {
    const words = texts(plot.scene);
    assert.ok(words.includes('Level'), 'a level break gets a Level flag');
    assert.equal(words.filter((text) => text === 'by 3').length, 2);
    assert.ok(!words.some((text) => /^[-+−]\d/.test(text)), 'no axis number or flag carries a sign');
    assert.ok(words.some((text) => text.startsWith('Team A') && words.includes(text)), 'Team A is named on the chart');
  }
  const wide = texts(view.plots[0].scene);
  assert.ok(wide.includes('Team A ahead ↑') && wide.includes('Team B ahead ↓'), 'both edges say which side is which');
  assert.deepEqual(view.legend.map((entry) => entry.label), ['Margin', 'Team A ahead', 'Team B ahead']);
});

test('no scoring-worm flag sits on the worm or across zero, in either size', () => {
  const runaway = chart({
    sport: 'Basketball',
    kind: 'scoring-worm',
    periodLabel: 'Quarter',
    series: [
      { label: 'Team A', values: [40, 10, 10, 10] },
      { label: 'Team B', values: [10, 40, 10, 10] },
    ],
  });
  for (const graphic of [basketball, runaway]) {
    for (const plot of progressionView(graphic).plots) {
      const shapes = flatten(plot.scene.shapes);
      const line = shapes.find((shape) => shape.kind === 'polyline');
      assert.ok(line?.kind === 'polyline');
      const worm = line.points.split(' ').map((pair) => pair.split(',').map(Number) as [number, number]);
      const zero = worm[0][1];
      const flags = shapes.flatMap((shape) => (shape.kind === 'rect' && shape.rx === 5 ? [shape] : []));
      assert.equal(flags.length, worm.length - 1, `${plot.fit}: a flag at every break`);
      for (const flag of flags) {
        assert.ok(
          worm.every((point, index) => index === 0 || !segmentMeetsBox(worm[index - 1], point, flag)),
          `${plot.fit}: the flag at ${flag.x},${flag.y} is clear of the worm`,
        );
        assert.ok(flag.y + flag.height <= zero || flag.y >= zero, `${plot.fit}: the flag at ${flag.x},${flag.y} keeps to one side of zero`);
      }
    }
  }
});

test('a scoring worm’s pattern and clip ids are unique on the page, even for two identical blocks', () => {
  const ids = [basketball, basketball].flatMap((graphic) => {
    const view = progressionView(graphic);
    return [...view.plots, ...view.legend.map((entry) => ({ scene: entry.swatch }))].flatMap((plot) => plot.scene.defs.map((def) => def.id));
  });
  assert.equal(ids.length, 14);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^graphic-\d+-/.test(id)), 'ids come from graphicElementId');
});

test('a Manhattan totals each side’s runs and wickets', () => {
  const [table] = progressionView(manhattan).tables;
  assert.deepEqual(table.head, ['Over', 'Team A runs', 'Team A wickets', 'Team B runs', 'Team B wickets']);
  assert.deepEqual(table.rows[2].cells, ['12', '0', '9', '2']);
  assert.deepEqual(table.foot, { head: 'Total', cells: ['26', '0', '24', '2'] });
});

test('an expected-goals race shows xG to two places, half-time and its marked moments', () => {
  const view = progressionView(xgRace);
  assert.equal(view.result, 'xG Home 2.25 · Away 0.90');
  const [table, moments] = view.tables;
  assert.deepEqual(table.rows[0], { head: '0-15′', cells: ['0.13', '0.13', '0.07', '0.07'] });
  assert.deepEqual(table.rows[5].cells, ['0.35', '2.25', '0.13', '0.90']);
  assert.deepEqual(moments.rows, [{ head: 'Home', cells: ['15-30′', '23′'] }]);
  const wide = texts(view.plots[0].scene);
  assert.ok(wide.includes('Half-time') && wide.includes('23′') && wide.includes('90′'));
});

/** The x of an expected-goals race's half-time rule, as a share of the way from the first minute tick to the last. */
function halfTimeShare(graphic: GraphicOf<'progression-chart'>, lastMinute: string): number {
  const scene = progressionView(graphic).plots[0].scene;
  const rule = flatten(scene.shapes).find((shape) => shape.kind === 'line' && shape.x1 === shape.x2 && shape.dash !== undefined);
  assert.ok(rule?.kind === 'line', 'the race marks half-time');
  const [start, end] = ['0′', lastMinute].map((text) => textShapes(scene).find((shape) => shape.text === text)?.x ?? NaN);
  return (rule.x1 - start) / (end - start);
}

test('an expected-goals race marks half-time at minute 45, mid-period where its periods do not divide it', () => {
  const race = (periodLabel: string, periods: number) =>
    chart({
      sport: 'Football',
      kind: 'xg-race',
      periodLabel,
      series: [
        { label: 'Home', values: Array.from({ length: periods }, () => 0.1) },
        { label: 'Away', values: Array.from({ length: periods }, () => 0.2) },
      ],
    });
  assert.ok(Math.abs(halfTimeShare(race('15 minutes', 8), '120′') - 45 / 120) < 0.002, 'after extra time, half-time stays at 45′');
  assert.ok(Math.abs(halfTimeShare(race('10 minutes', 9), '90′') - 0.5) < 0.002, 'ten-minute periods mark half-time halfway through the fifth');
});

test('a chart whose figures run past the largest number JavaScript holds still draws, every coordinate finite', () => {
  const huge = Number.MAX_VALUE;
  const blocks = [
    chart({ sport: 'AFL', kind: 'scoring-worm', periodLabel: 'Quarter', series: [{ label: 'Team A', values: [huge, huge] }, { label: 'Team B', values: [0, 0] }] }),
    chart({
      sport: 'Cricket',
      kind: 'worm',
      periodLabel: 'Over',
      series: [{ label: 'Team A', values: [huge, huge] }, { label: 'Team B', values: [1, huge] }],
      markers: [{ series: 0, period: 1, label: 'W' }],
    }),
    chart({ sport: 'Cricket', kind: 'manhattan', periodLabel: 'Over', series: [{ label: 'Team A', values: [huge, 1] }] }),
    chart({ sport: 'Football', kind: 'xg-race', periodLabel: '15 minutes', series: [{ label: 'Home', values: [huge, huge] }] }),
  ];
  for (const graphic of blocks) {
    const view = progressionView(graphic);
    for (const shape of view.plots.flatMap((plot) => flatten(plot.scene.shapes))) {
      for (const [key, value] of Object.entries(shape)) {
        if (typeof value === 'number') assert.ok(Number.isFinite(value), `${graphic.data.kind}: ${shape.kind} ${key} is ${value}`);
        if (key === 'points' || key === 'd') assert.doesNotMatch(String(value), /NaN|Infinity|undefined/, `${graphic.data.kind}: ${shape.kind} ${key}`);
      }
    }
    assert.ok(view.tables[0].rows.length > 0);
  }
});

test('every chart is painted only with design tokens', () => {
  for (const graphic of [worm, manhattan, basketball, xgRace]) {
    const view = progressionView(graphic);
    const scenes = [...view.plots.map((plot) => plot.scene), ...view.legend.map((entry) => entry.swatch)];
    for (const shape of scenes.flatMap((scene) => flatten(scene.shapes))) {
      if (shape.kind === 'text') continue;
      for (const paint of [shape.fill, shape.stroke]) {
        if (paint !== undefined) assert.match(paint, /^(?:var\(--[\w-]+\)|url\(#[\w-]+\)|none)$/);
      }
    }
  }
});

test('a progression-chart block in a post body comes out as a graphic segment for the page to draw', async () => {
  const segments = await renderBody(['Before.', '', '```graphic', JSON.stringify(worm), '```', '', 'After.'].join('\n'));
  assert.deepEqual(
    segments.map((segment) => (segment.kind === 'html' ? segment.html : segment.graphic)),
    ['<p>Before.</p>', worm, '<p>After.</p>'],
  );
});
