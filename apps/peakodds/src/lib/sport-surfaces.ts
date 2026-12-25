// Where things happened, drawn on the sport's own playing area at build time
// for components/graphics/SurfacePlacement.astro: the cricket wagon wheel and
// pitch map, the football shot map, the basketball shot chart and the tennis
// serve placement. Surfaces are keyed by the block's `surface`, never by
// sport, and each maps a mark's 0..1 x and y the way the agent's catalogue
// describes it (apps/agent/src/content/graphics.ts):
//   wagon-wheel      the ground from above, batter at (0.5, 0.5), bowler's end at y=0
//   pitch-map        the strip from behind the bowler, bowler's popping crease at y=0,
//                    batter's stumps at y=1, middle stump at x=0.5
//   shot-map         the attacking half, goal centred at y=0, halfway line at y=1
//   shot-chart       a half court, basket centred at the top (y=0), halfway line at y=1
//   serve-placement  the receiver's service boxes from behind the server, service line
//                    at y=0, net at y=1, centre service line at x=0.5
// Outcomes are told apart by the shape of their mark and the key's words,
// never by colour alone, and every mark is counted in the tables.
import {
  CREAM_2,
  FLARE,
  INK,
  INK_2,
  NARROW_SURFACE_TEXT,
  PAPER,
  SPORT_FILL,
  YOLK_2,
  inflate,
  markSwatch,
  overlaps,
  round1,
  type Box,
  type DataTable,
  type Paint,
  type Scene,
  type Shape,
  type SportChartView,
  type TextTone,
} from './chart-shapes.ts';
import { formatPercent, plural } from './format.ts';
import type { GraphicOf, Surface } from './graphic-spec.ts';

export type SurfacePlacement = GraphicOf<'surface-placement'>;
type PlacementData = SurfacePlacement['data'];
type Mark = PlacementData['marks'][number];

export const SURFACE_NAMES: Readonly<Record<Surface, string>> = {
  'wagon-wheel': 'Wagon wheel',
  'pitch-map': 'Pitch map',
  'shot-map': 'Shot map',
  'shot-chart': 'Shot chart',
  'serve-placement': 'Serve placement',
};

/** What one mark is on each surface. */
const MARK_NOUNS: Readonly<Record<Surface, { one: string; many: string }>> = {
  'wagon-wheel': { one: 'shot', many: 'shots' },
  'pitch-map': { one: 'ball', many: 'balls' },
  'shot-map': { one: 'shot', many: 'shots' },
  'shot-chart': { one: 'shot', many: 'shots' },
  'serve-placement': { one: 'serve', many: 'serves' },
};

/** How each drawing is oriented, as its accessible name says it. */
const SURFACE_VIEWS: Readonly<Record<Surface, string>> = {
  'wagon-wheel': "the ground from above, bowler's end at the top",
  'pitch-map': "the pitch from behind the bowler, batter's stumps at the bottom",
  'shot-map': 'the attacking half of the pitch, goal at the top',
  'shot-chart': 'a half court, basket at the top',
  'serve-placement': "the receiver's service boxes from behind the server, net at the bottom",
};

/** Everything SurfacePlacement.astro draws and lists for one block. */
export function placementView(graphic: SurfacePlacement): SportChartView {
  const { data } = graphic;
  const outcomes = rankedOutcomes(data.marks);
  return {
    kind: SURFACE_NAMES[data.surface],
    sport: data.sport,
    result: placementResult(data, outcomes),
    summary: placementSummary(data, outcomes),
    plots: [{ scene: surfaceScene(data, outcomes), fit: 'surface' }],
    legend: outcomes.map((outcome, rank) => ({ label: outcomeWords(outcome), swatch: outcomeSwatch(data.surface, rank) })),
    tables: placementTables(data, outcomes),
  };
}

// ------------------------------------------------------------------ outcomes

/** Outcomes that are the point of a chart: a goal, a made shot, an ace, a wicket, a six. */
const HEADLINE_OUTCOME = /^(?:goals?|made|makes?|aces?|wickets?|w|out|bowled|caught|lbw|sixe?s?|winners?|tr(?:y|ies)|scored)$/i;

/**
 * The block's outcomes in the order the key lists them and marks are styled:
 * run counts from most to fewest, otherwise headline outcomes first, then the
 * rest in the order they first appear.
 */
export function rankedOutcomes(marks: readonly Pick<Mark, 'outcome'>[]): string[] {
  const seen = [...new Set(marks.map((mark) => mark.outcome))];
  if (seen.every((outcome) => /^\d+$/.test(outcome))) return seen.sort((a, b) => Number(b) - Number(a));
  return [...seen.filter((outcome) => HEADLINE_OUTCOME.test(outcome)), ...seen.filter((outcome) => !HEADLINE_OUTCOME.test(outcome))];
}

/** An outcome as the key names it: a run count reads '1 run' or '4 runs'. */
export function outcomeWords(outcome: string): string {
  if (!/^\d+$/.test(outcome)) return outcome;
  return outcome === '1' ? '1 run' : `${outcome} runs`;
}

/** A mark's shape by its outcome's rank: no two outcomes share one. */
export const MARK_SHAPES = ['disc', 'cross', 'ring', 'diamond', 'square', 'triangle'] as const;
export type MarkShape = (typeof MARK_SHAPES)[number];

function markShape(shape: MarkShape, cx: number, cy: number, r: number): Shape[] {
  const x = round1(cx);
  const y = round1(cy);
  switch (shape) {
    case 'disc':
      return [{ kind: 'circle', cx: x, cy: y, r, fill: INK, stroke: PAPER, strokeWidth: 1.5 }];
    case 'cross': {
      const arm = round1(r * 0.8);
      return [
        { kind: 'path', d: `M${x - arm},${y - arm} L${x + arm},${y + arm} M${x + arm},${y - arm} L${x - arm},${y + arm}`, stroke: PAPER, strokeWidth: 5, round: true },
        { kind: 'path', d: `M${x - arm},${y - arm} L${x + arm},${y + arm} M${x + arm},${y - arm} L${x - arm},${y + arm}`, stroke: INK_2, strokeWidth: 2.5, round: true },
      ];
    }
    case 'ring':
      return [{ kind: 'circle', cx: x, cy: y, r, fill: PAPER, stroke: INK, strokeWidth: 2.5 }];
    case 'diamond': {
      const s = round1(r * 1.2);
      return [{ kind: 'path', d: `M${x},${y - s} L${x + s},${y} L${x},${y + s} L${x - s},${y} Z`, fill: FLARE, stroke: INK, strokeWidth: 2 }];
    }
    case 'square': {
      const s = round1(r * 0.85);
      return [{ kind: 'rect', x: x - s, y: y - s, width: 2 * s, height: 2 * s, fill: PAPER, stroke: INK, strokeWidth: 2 }];
    }
    case 'triangle': {
      const s = round1(r * 1.15);
      return [{ kind: 'path', d: `M${x},${y - s} L${x + s},${round1(y + s * 0.8)} L${x - s},${round1(y + s * 0.8)} Z`, fill: INK_2, stroke: PAPER, strokeWidth: 1.5 }];
    }
  }
}

/** A wagon wheel's shot lines by outcome rank, strongest first. */
const WAGON_STROKES: readonly (readonly Paint[])[] = [
  [
    { stroke: INK, strokeWidth: 6.5, dash: '9 5' },
    { stroke: FLARE, strokeWidth: 3.5, dash: '9 5' },
  ],
  [{ stroke: INK, strokeWidth: 3.5, round: true }],
  [{ stroke: INK_2, strokeWidth: 1.5, round: true }],
  [{ stroke: INK, strokeWidth: 2.5, dash: '2 5', round: true }],
  [{ stroke: INK_2, strokeWidth: 2.5, dash: '10 4' }],
  [{ stroke: INK, strokeWidth: 1, round: true }],
];

function outcomeSwatch(surface: Surface, rank: number): Scene {
  if (surface !== 'wagon-wheel') return markSwatch(markShape(MARK_SHAPES[rank], 17, 9, 6));
  return markSwatch([
    ...WAGON_STROKES[rank].map((paint): Shape => ({ kind: 'line', x1: 1, y1: 9, x2: 25, y2: 9, ...paint })),
    ...markShape(MARK_SHAPES[rank], 28, 9, 4.5),
  ]);
}

// ------------------------------------------------------------------ surfaces

interface Area {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Surfacing {
  readonly width: number;
  readonly height: number;
  /** Where x and y from 0 to 1 land. */
  readonly area: Area;
  readonly markings: readonly Shape[];
  /** How big a mark is drawn. */
  readonly markRadius: number;
}

/** A mark's place in the drawing. */
export function markPoint(surface: Surface, mark: Pick<Mark, 'x' | 'y'>): { x: number; y: number } {
  const { area } = SURFACINGS[surface];
  return { x: round1(area.x + mark.x * area.width), y: round1(area.y + mark.y * area.height) };
}

const AREA_STROKE: Paint = { stroke: INK, strokeWidth: 2.5 };

const SURFACINGS: Readonly<Record<Surface, Surfacing>> = {
  'wagon-wheel': {
    width: 440,
    height: 470,
    area: { x: 30, y: 42, width: 380, height: 380 },
    markRadius: 4.5,
    markings: [
      { kind: 'circle', cx: 220, cy: 232, r: 190, fill: SPORT_FILL, stroke: INK, strokeWidth: 3 },
      { kind: 'circle', cx: 220, cy: 232, r: 176, fill: 'none', stroke: INK, strokeWidth: 2, dash: '2 5', round: true },
      { kind: 'circle', cx: 220, cy: 232, r: 86, fill: 'none', stroke: INK, strokeWidth: 1.5, dash: '6 5', opacity: 0.55 },
      { kind: 'rect', x: 211, y: 162, width: 18, height: 80, rx: 2, fill: CREAM_2, stroke: INK, strokeWidth: 2 },
      { kind: 'text', x: 220, y: 18, text: 'Bowler’s end', anchor: 'middle', tone: 'strong' },
    ],
  },
  'pitch-map': {
    width: 420,
    height: 520,
    area: { x: 150, y: 40, width: 120, height: 430 },
    markRadius: 6,
    markings: [
      { kind: 'rect', x: 150, y: 40, width: 120, height: 430, rx: 4, fill: CREAM_2, stroke: INK, strokeWidth: 2.5 },
      { kind: 'text', x: 210, y: 28, text: 'Bowler’s end', anchor: 'middle', tone: 'strong' },
      { kind: 'text', x: 210, y: 506, text: 'Batter’s stumps', anchor: 'middle', tone: 'strong' },
    ],
  },
  'shot-map': {
    width: 470,
    height: 410,
    area: { x: 14, y: 34, width: 442, height: 341 },
    markRadius: 6.5,
    markings: [
      { kind: 'rect', x: 14, y: 34, width: 442, height: 341, fill: SPORT_FILL, stroke: INK, strokeWidth: 3 },
      ...[0, 2, 4].map((stripe): Shape => ({ kind: 'rect', x: 14, y: round1(34 + stripe * 68.2), width: 442, height: 68.2, fill: INK, opacity: 0.05 })),
      { kind: 'rect', x: 103.9, y: 34, width: 262.2, height: 107.3, fill: 'none', ...AREA_STROKE },
      { kind: 'rect', x: 175.5, y: 34, width: 119, height: 35.8, fill: 'none', ...AREA_STROKE },
      { kind: 'circle', cx: 235, cy: 105.5, r: 3, fill: INK },
      { kind: 'path', d: 'M187.4,141.3 A59.5,59.5 0 0 0 282.6,141.3', fill: 'none', ...AREA_STROKE },
      { kind: 'path', d: 'M175.5,375 A59.5,59.5 0 0 1 294.5,375', fill: 'none', ...AREA_STROKE },
      { kind: 'circle', cx: 235, cy: 375, r: 3, fill: INK },
      { kind: 'rect', x: 211.2, y: 21, width: 47.6, height: 13, fill: PAPER, ...AREA_STROKE },
      { kind: 'text', x: 235, y: 400, text: 'Halfway line', anchor: 'middle', tone: 'strong' },
    ],
  },
  'shot-chart': {
    width: 520,
    height: 490,
    area: { x: 10, y: 10, width: 500, height: 470 },
    markRadius: 6.5,
    markings: [
      { kind: 'rect', x: 10, y: 10, width: 500, height: 470, fill: SPORT_FILL, stroke: INK, strokeWidth: 3 },
      { kind: 'rect', x: 180, y: 10, width: 160, height: 190, fill: PAPER, fillOpacity: 0.45, ...AREA_STROKE },
      { kind: 'path', d: 'M200,200 A60,60 0 0 0 320,200', fill: 'none', ...AREA_STROKE },
      { kind: 'path', d: 'M40,10 L40,152 A237.5,237.5 0 0 0 480,152 L480,10', fill: 'none', ...AREA_STROKE },
      { kind: 'path', d: 'M220,62.5 A40,40 0 0 0 300,62.5', fill: 'none', stroke: INK, strokeWidth: 1.5 },
      { kind: 'line', x1: 230, y1: 50, x2: 290, y2: 50, stroke: INK, strokeWidth: 3 },
      { kind: 'circle', cx: 260, cy: 62.5, r: 7.5, fill: 'none', ...AREA_STROKE },
      { kind: 'path', d: 'M200,480 A60,60 0 0 1 320,480', fill: 'none', ...AREA_STROKE },
    ],
  },
  'serve-placement': {
    width: 360,
    height: 345,
    area: { x: 20, y: 48, width: 320, height: 249 },
    markRadius: 5.5,
    markings: [
      { kind: 'rect', x: 20, y: 48, width: 320, height: 249, fill: SPORT_FILL, stroke: INK, strokeWidth: 3 },
      ...[1 / 6, 1 / 3, 2 / 3, 5 / 6].map((at): Shape => ({
        kind: 'line',
        x1: round1(20 + 320 * at),
        y1: 48,
        x2: round1(20 + 320 * at),
        y2: 297,
        stroke: INK,
        strokeWidth: 1.2,
        dash: '3 4',
        opacity: 0.6,
      })),
      { kind: 'line', x1: 180, y1: 48, x2: 180, y2: 297, ...AREA_STROKE },
      { kind: 'line', x1: 8, y1: 297, x2: 352, y2: 297, stroke: INK, strokeWidth: 5 },
      { kind: 'text', x: 100, y: 318, text: 'Deuce box', anchor: 'middle', tone: 'strong' },
      { kind: 'text', x: 260, y: 318, text: 'Ad box', anchor: 'middle', tone: 'strong' },
      { kind: 'text', x: 180, y: 338, text: 'Net · server’s view', anchor: 'middle', tone: 'axis' },
    ],
  },
};

// ------------------------------------------------------------------ zones

interface Zoning {
  /** The zone column's heading in the table. */
  readonly heading: string;
  readonly caption: string;
  readonly zones: readonly string[];
  readonly zoneOf: (mark: Pick<Mark, 'x' | 'y'>) => string;
}

/** The pitch from the bowler's popping crease to the batter's stumps, in metres. */
const PITCH_METRES = 18.9;

/** Length bands by distance from the batter's stumps, in metres, fullest first. */
const LENGTH_BANDS: readonly { name: string; from: number; to: number }[] = [
  { name: 'Yorker', from: 0, to: 2 },
  { name: 'Full', from: 2, to: 6 },
  { name: 'Good length', from: 6, to: 8 },
  { name: 'Short of a length', from: 8, to: 10 },
  { name: 'Short', from: 10, to: PITCH_METRES },
];

function lengthBand(mark: Pick<Mark, 'y'>): string {
  const fromStumps = (1 - mark.y) * PITCH_METRES;
  return (LENGTH_BANDS.find((band) => fromStumps < band.to) ?? LENGTH_BANDS[LENGTH_BANDS.length - 1]).name;
}

const SERVE_ZONES = ['Deuce · Wide', 'Deuce · Body', 'Deuce · T', 'Ad · T', 'Ad · Body', 'Ad · Wide'] as const;

/** Which sixth of the service boxes a serve landed in, left to right as the server sees them. */
function serveZone(mark: Pick<Mark, 'x'>): string {
  return SERVE_ZONES[Math.min(SERVE_ZONES.length - 1, Math.floor(mark.x * SERVE_ZONES.length))];
}

const ZONINGS: Readonly<Record<Surface, Zoning>> = {
  'wagon-wheel': {
    heading: 'Side',
    caption: 'Scoring shots by side of the ground, bowler’s end at the top',
    zones: ['Left of the pitch', 'In line with the pitch', 'Right of the pitch'],
    zoneOf: (mark) => (Math.abs(mark.x - 0.5) < 0.02 ? 'In line with the pitch' : mark.x < 0.5 ? 'Left of the pitch' : 'Right of the pitch'),
  },
  'pitch-map': {
    heading: 'Length',
    caption: 'Balls by length',
    zones: [...LENGTH_BANDS].reverse().map((band) => band.name),
    zoneOf: lengthBand,
  },
  'shot-map': {
    heading: 'Area',
    caption: 'Shots by area of the pitch',
    zones: ['Six-yard box', 'Penalty area', 'Outside the box'],
    zoneOf: (mark) => {
      const across = Math.abs(mark.x * 68 - 34);
      const out = mark.y * 52.5;
      if (across <= 9.16 && out <= 5.5) return 'Six-yard box';
      if (across <= 20.16 && out <= 16.5) return 'Penalty area';
      return 'Outside the box';
    },
  },
  'shot-chart': {
    heading: 'Zone',
    caption: 'Shots by zone',
    zones: ['Paint', 'Mid-range', 'Three-point'],
    zoneOf: (mark) => {
      const across = mark.x * 50 - 25;
      const out = mark.y * 47;
      if (Math.abs(across) <= 8 && out <= 19) return 'Paint';
      const beyondArc = Math.hypot(across, out - 5.25) > 23.75;
      const inCorner = Math.abs(across) > 22 && out <= 14.2;
      return beyondArc || inCorner ? 'Three-point' : 'Mid-range';
    },
  },
  'serve-placement': {
    heading: 'Box · Zone',
    caption: 'Serves by box and zone',
    zones: SERVE_ZONES,
    zoneOf: serveZone,
  },
};

/** The zone a mark falls in on its surface: a length, an area, a court zone. */
export function zoneOf(surface: Surface, mark: Pick<Mark, 'x' | 'y'>): string {
  return ZONINGS[surface].zoneOf(mark);
}

// ------------------------------------------------------------------ words and tables

function countOf(marks: readonly Mark[], outcome: string): number {
  return marks.filter((mark) => mark.outcome === outcome).length;
}

/**
 * Each count's share of their total as a whole percent, the remainders handed
 * out largest first so the shares always add up to 100%.
 */
export function shareTexts(counts: readonly number[]): string[] {
  const whole = counts.reduce((sum, count) => sum + count, 0);
  if (whole === 0) return counts.map(() => formatPercent(0));
  const exact = counts.map((count) => (count / whole) * 100);
  const shares = exact.map(Math.floor);
  const leftOver = 100 - shares.reduce((sum, value) => sum + value, 0);
  const byRemainder = exact.map((value, index) => ({ index, remainder: value - shares[index] })).sort((a, b) => b.remainder - a.remainder);
  for (const { index } of byRemainder.slice(0, leftOver)) shares[index] += 1;
  return shares.map((value) => formatPercent(value));
}

function placementResult(data: PlacementData, outcomes: readonly string[]): string {
  const noun = MARK_NOUNS[data.surface];
  return [plural(data.marks.length, noun.one, noun.many), ...outcomes.map((outcome) => `${outcomeWords(outcome)}: ${countOf(data.marks, outcome)}`)].join(' · ');
}

function placementSummary(data: PlacementData, outcomes: readonly string[]): string {
  const noun = MARK_NOUNS[data.surface];
  const counts = outcomes.map((outcome) => `${outcomeWords(outcome)}: ${countOf(data.marks, outcome)}`).join(', ');
  return `${SURFACE_NAMES[data.surface]} of ${plural(data.marks.length, noun.one, noun.many)} on ${SURFACE_VIEWS[data.surface]}. ${counts}. Every mark is counted in the tables below.`;
}

/** The text alternative: marks by outcome, then by the zone they fell in. */
export function placementTables(data: PlacementData, outcomes: readonly string[] = rankedOutcomes(data.marks)): DataTable[] {
  const noun = MARK_NOUNS[data.surface];
  const many = noun.many[0].toUpperCase() + noun.many.slice(1);
  const labelled = data.marks.some((mark) => mark.label !== undefined);
  const counts = outcomes.map((outcome) => countOf(data.marks, outcome));
  const shares = shareTexts(counts);
  const byOutcome: DataTable = {
    caption: `${many} by outcome`,
    head: ['Outcome', many, 'Share', ...(labelled ? ['Notes'] : [])],
    rows: outcomes.map((outcome, index) => {
      const notes = data.marks.filter((mark) => mark.outcome === outcome && mark.label !== undefined).map((mark) => mark.label);
      return { head: outcomeWords(outcome), cells: [String(counts[index]), shares[index], ...(labelled ? [notes.join('; ')] : [])] };
    }),
    foot: { head: 'Total', cells: [String(data.marks.length), '100%', ...(labelled ? [''] : [])] },
  };

  const zoning = ZONINGS[data.surface];
  const byZone: DataTable = {
    caption: zoning.caption,
    head: [zoning.heading, many, ...outcomes.map(outcomeWords)],
    rows: zoning.zones.map((zone) => {
      const inZone = data.marks.filter((mark) => zoning.zoneOf(mark) === zone);
      return { head: zone, cells: [String(inZone.length), ...outcomes.map((outcome) => String(countOf(inZone, outcome)))] };
    }),
    foot: { head: 'Total', cells: [String(data.marks.length), ...outcomes.map((outcome) => String(countOf(data.marks, outcome)))] },
  };
  return [byOutcome, byZone];
}

// ------------------------------------------------------------------ drawing

/** Labels are written beside marks only while there are few enough to stay readable. */
const MAX_DRAWN_LABELS = 8;

/** The surface, its zone figures where it has them, every mark and the labels of a few. */
export function surfaceScene(data: PlacementData, outcomes: readonly string[] = rankedOutcomes(data.marks)): Scene {
  const surfacing = SURFACINGS[data.surface];
  const rankOf = (mark: Mark): number => outcomes.indexOf(mark.outcome);
  // The headline outcome is drawn last, so it sits on top.
  const order = [...data.marks].sort((a, b) => rankOf(b) - rankOf(a));
  const zones = zoneFigures(data);
  const shapes: Shape[] = [...surfacing.markings, ...zones.under];

  if (data.surface === 'wagon-wheel') {
    const batter = markPoint(data.surface, { x: 0.5, y: 0.5 });
    for (const mark of order) {
      const end = markPoint(data.surface, mark);
      const rank = rankOf(mark);
      shapes.push(...WAGON_STROKES[rank].map((paint): Shape => ({ kind: 'line', x1: batter.x, y1: batter.y, x2: end.x, y2: end.y, ...paint })));
      shapes.push(...wagonEnd(mark, rank, end));
    }
    shapes.push({ kind: 'circle', cx: batter.x, cy: batter.y, r: 6, fill: INK });
  } else {
    for (const mark of order) {
      const point = markPoint(data.surface, mark);
      shapes.push(...markShape(MARK_SHAPES[rankOf(mark)], point.x, point.y, surfacing.markRadius));
    }
  }

  shapes.push(...zones.over);
  const labels = markLabels(data, rankOf);
  if (labels.length <= MAX_DRAWN_LABELS) shapes.push(...placeMarkLabels(data, labels, shapes, rankOf));
  return { width: surfacing.width, height: surfacing.height, defs: [], shapes };
}

/** A wagon wheel shot's end: the strongest outcome's in a disc naming it, the rest as their mark. */
function wagonEnd(mark: Mark, rank: number, end: { x: number; y: number }): Shape[] {
  if (rank === 0 && mark.outcome.length <= 2) {
    return [
      { kind: 'circle', cx: end.x, cy: end.y, r: 10, fill: PAPER, stroke: INK, strokeWidth: 2.5 },
      { kind: 'text', x: end.x, y: round1(end.y + 4), text: mark.outcome, anchor: 'middle', tone: 'glyph', size: 11 },
    ];
  }
  return markShape(MARK_SHAPES[rank], end.x, end.y, SURFACINGS['wagon-wheel'].markRadius);
}

/** How far a mark reaches from its centre, so labels keep off it. */
function markReach(surface: Surface, mark: Mark, rank: number): number {
  if (surface === 'wagon-wheel' && rank === 0 && mark.outcome.length <= 2) return 10;
  return SURFACINGS[surface].markRadius * 1.25;
}

/** The words written beside one spot: marks at the same spot share one label. */
interface MarkLabel {
  readonly point: { x: number; y: number };
  readonly text: string;
  readonly reach: number;
  readonly onRight: boolean;
}

/** The labelled marks' words, headline outcomes first, one label per spot. */
function markLabels(data: PlacementData, rankOf: (mark: Mark) => number): MarkLabel[] {
  const spots: { point: { x: number; y: number }; marks: Mark[] }[] = [];
  const labelled = data.marks.filter((mark) => mark.label !== undefined).sort((a, b) => rankOf(a) - rankOf(b));
  for (const mark of labelled) {
    const point = markPoint(data.surface, mark);
    const spot = spots.find((other) => Math.hypot(other.point.x - point.x, other.point.y - point.y) < SURFACINGS[data.surface].markRadius);
    if (spot) spot.marks.push(mark);
    else spots.push({ point, marks: [mark] });
  }
  return spots.map(({ point, marks }) => ({
    point,
    text: marks.map((mark) => mark.label).join(' · '),
    reach: Math.max(...marks.map((mark) => markReach(data.surface, mark, rankOf(mark)))),
    onRight: marks[0].x <= 0.7,
  }));
}

/** How wide a character is in ems: mono text, the spaced zone names and the display figures. */
const CHAR_EMS: Readonly<Record<TextTone, number>> = { axis: 0.62, strong: 0.62, glyph: 0.62, zone: 0.68, big: 0.74 };
/** How far text reaches above and below its baseline, in ems. */
const ASCENT_EMS = 0.8;
const DESCENT_EMS = 0.25;
/** The paper halo around a label, and the gap it keeps from its mark. */
const HALO = 2;
const LABEL_GAP = 5;
/** How much further than its first place a label may move from its mark, a step at a time. */
const LABEL_STEPS = [0, 10, 20, 32, 46, 62];

type TextShape = Extract<Shape, { kind: 'text' }>;

function narrowSize(tone: TextTone): number {
  if (tone === 'big') return NARROW_SURFACE_TEXT.big;
  if (tone === 'zone') return NARROW_SURFACE_TEXT.zone;
  return NARROW_SURFACE_TEXT.text;
}

/** The room a text takes at its largest, in a narrow frame. */
export function textBox(shape: TextShape): Box {
  const tone = shape.tone ?? 'axis';
  const size = shape.size ?? narrowSize(tone);
  const width = [...shape.text].length * CHAR_EMS[tone] * size;
  const baseline = shape.y + (shape.shift ?? 0) * size;
  const x = shape.anchor === 'middle' ? shape.x - width / 2 : shape.anchor === 'end' ? shape.x - width : shape.x;
  return { x, y: baseline - ASCENT_EMS * size, width, height: (ASCENT_EMS + DESCENT_EMS) * size };
}

/** Right or left of the mark, above or below it, then the corners: x and y of 1 or -1 lead away from it. */
const LABEL_DIRECTIONS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 1],
  [-1, -1],
  [-1, 1],
];

/** One place a label may take: its text, and the box it fills at its largest. */
interface LabelPlace {
  readonly text: TextShape;
  readonly box: Box;
  readonly moved: boolean;
}

function labelPlace(label: MarkLabel, [dx, dy]: readonly [number, number], extra: number): LabelPlace {
  const size = NARROW_SURFACE_TEXT.text;
  const width = [...label.text].length * CHAR_EMS.strong * size;
  const height = (ASCENT_EMS + DESCENT_EMS) * size;
  const reach = (label.reach + LABEL_GAP + extra) * (dx !== 0 && dy !== 0 ? 0.85 : 1);
  const { x: px, y: py } = label.point;
  const left = dx > 0 ? px + reach : dx < 0 ? px - reach - width : px - width / 2;
  const top = dy < 0 ? py - reach - height : dy > 0 ? py + reach : py - height / 2;
  // The text hangs from its box's edge nearest the mark in ems of its own
  // size, so it stays beside the mark at the smaller size on a wide screen.
  const text: TextShape = {
    kind: 'text',
    x: round1(dx > 0 ? left : dx < 0 ? left + width : px),
    y: round1(dy < 0 ? top + height : dy > 0 ? top : py),
    shift: dy < 0 ? -DESCENT_EMS : dy > 0 ? ASCENT_EMS : (ASCENT_EMS - DESCENT_EMS) / 2,
    text: label.text,
    anchor: dx > 0 ? 'start' : dx < 0 ? 'end' : 'middle',
    tone: 'strong',
    halo: true,
  };
  return { text, box: { x: left, y: top, width, height }, moved: extra > 0 };
}

function overlapArea(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * Each label in the first place, nearest its mark, where it stays inside the
 * drawing and clear of every mark, every other text and the labels already
 * placed. A label moved out from its mark is joined to it by a leader. With no
 * clear place it takes the one it overlaps least, so no label is ever lost.
 */
function placeMarkLabels(data: PlacementData, labels: readonly MarkLabel[], drawn: readonly Shape[], rankOf: (mark: Mark) => number): Shape[] {
  const surfacing = SURFACINGS[data.surface];
  const obstacles: Box[] = [
    ...drawn.filter((shape): shape is TextShape => shape.kind === 'text').map(textBox),
    ...data.marks.map((mark) => {
      const point = markPoint(data.surface, mark);
      const reach = markReach(data.surface, mark, rankOf(mark));
      return { x: point.x - reach, y: point.y - reach, width: 2 * reach, height: 2 * reach };
    }),
  ];
  const inside = (box: Box): boolean => box.x >= 0 && box.y >= 0 && box.x + box.width <= surfacing.width && box.y + box.height <= surfacing.height;
  const crowding = (box: Box): number => obstacles.reduce((sum, other) => sum + overlapArea(inflate(box, HALO), other), 0);

  return labels.flatMap((label): Shape[] => {
    const directions = label.onRight ? LABEL_DIRECTIONS : LABEL_DIRECTIONS.map(([dx, dy]): [number, number] => [-dx, dy]);
    const places = LABEL_STEPS.flatMap((extra) => directions.map((direction) => labelPlace(label, direction, extra))).filter((place) => inside(place.box));
    const place =
      places.find((candidate) => crowding(candidate.box) === 0) ??
      places.reduce<LabelPlace | undefined>((best, candidate) => (best === undefined || crowding(candidate.box) < crowding(best.box) ? candidate : best), undefined) ??
      labelPlace(label, directions[0], 0);
    obstacles.push(place.box);
    return place.moved ? [leaderTo(label, place.box), place.text] : [place.text];
  });
}

/** A thin line from a mark's edge to the label moved away from it. */
function leaderTo(label: MarkLabel, box: Box): Shape {
  const { x, y } = label.point;
  const toX = Math.min(Math.max(x, box.x), box.x + box.width);
  const toY = Math.min(Math.max(y, box.y), box.y + box.height);
  const length = Math.hypot(toX - x, toY - y);
  const from = (label.reach + 1) / length;
  return { kind: 'line', x1: round1(x + (toX - x) * from), y1: round1(y + (toY - y) * from), x2: round1(toX), y2: round1(toY), stroke: INK, strokeWidth: 1.5, round: true };
}

/** Zone backdrops drawn under the marks, and the figures written over them. */
interface ZoneFigures {
  readonly under: readonly Shape[];
  readonly over: readonly Shape[];
}

/** The share of marks in each zone, drawn where a surface reads by zone: lengths and serve zones. */
function zoneFigures(data: PlacementData): ZoneFigures {
  if (data.surface === 'pitch-map') return { under: lengthBandFigures(data.marks), over: [] };
  if (data.surface === 'serve-placement') return serveZoneFigures(data.marks);
  return { under: [], over: [] };
}

function lengthBandFigures(marks: readonly Mark[]): Shape[] {
  const { area } = SURFACINGS['pitch-map'];
  const counts = LENGTH_BANDS.map((band) => marks.filter((mark) => lengthBand(mark) === band.name).length);
  const shares = shareTexts(counts);
  return LENGTH_BANDS.flatMap((band, index): Shape[] => {
    const top = area.y + area.height * (1 - Math.min(band.to, PITCH_METRES) / PITCH_METRES);
    const bottom = area.y + area.height * (1 - band.from / PITCH_METRES);
    const middle = (top + bottom) / 2;
    const words = band.name === 'Short of a length' ? ['Short of', 'a length'] : [band.name];
    return [
      { kind: 'rect', x: area.x + 8, y: round1(top + 3), width: area.width - 16, height: round1(bottom - top - 6), fill: index % 2 === 0 ? PAPER : YOLK_2, stroke: INK, strokeWidth: 1.5 },
      { kind: 'text', x: area.x - 14, y: round1(middle - 3), text: shares[index], anchor: 'end', tone: 'big' },
      { kind: 'text', x: area.x - 14, y: round1(middle - 3), shift: 1.1, text: `(${counts[index]})`, anchor: 'end', tone: 'axis' },
      ...words.map((text, line): Shape => ({
        kind: 'text',
        x: area.x + area.width + 14,
        y: round1(middle + 4 + (line - (words.length - 1) / 2) * 15),
        text,
        tone: 'zone',
      })),
    ];
  });
}

function serveZoneFigures(marks: readonly Mark[]): ZoneFigures {
  const { area } = SURFACINGS['serve-placement'];
  const column = area.width / SERVE_ZONES.length;
  const tallest = area.height * 0.62;
  const under: Shape[] = [];
  const over: Shape[] = [];
  const counts = SERVE_ZONES.map((zone) => marks.filter((mark) => serveZone(mark) === zone).length);
  const reach = SURFACINGS['serve-placement'].markRadius * 1.25;
  const markBoxes = marks.map((mark): Box => {
    const point = markPoint('serve-placement', mark);
    return { x: point.x - reach, y: point.y - reach, width: 2 * reach, height: 2 * reach };
  });
  const placed: Box[] = [];
  const boxes = [counts.slice(0, 3), counts.slice(3)];
  const shares = boxes.flatMap(shareTexts);
  SERVE_ZONES.forEach((zone, index) => {
    const inBox = boxes[index < 3 ? 0 : 1].reduce((sum, count) => sum + count, 0);
    const count = counts[index];
    const centre = area.x + column * (index + 0.5);
    under.push({ kind: 'text', x: round1(centre), y: area.y - 12, text: zone.split(' · ')[1], anchor: 'middle', tone: 'zone' });
    if (inBox === 0) return;
    const height = tallest * (count / inBox);
    const top = area.y + area.height - height;
    under.push({ kind: 'rect', x: round1(centre - column / 2 + 6), y: round1(top), width: round1(column - 12), height: round1(height), fill: INK, opacity: 0.16 });
    const figure = placeShareFigure(round1(centre), top - 6, shares[index], count, markBoxes, placed);
    placed.push(figure.box);
    over.push(...figure.shapes);
  });
  return { under, over };
}

/** How far a zone's share figure may move up or down its column, a step at a time, to keep off the serves. */
const SHARE_STEPS = [0, ...Array.from({ length: 16 }, (_, index) => 12 * (index + 1)).flatMap((step) => [step, -step])];

/**
 * A serve zone's share and count, written at the top of its bar or, where that
 * would cover a serve or crowd the next zone's figure, at the nearest clear
 * height in its column inside the court. With no clear height it keeps the
 * bar top.
 */
function placeShareFigure(x: number, baseline: number, share: string, count: number, marks: readonly Box[], placed: readonly Box[]): { shapes: TextShape[]; box: Box } {
  const { area } = SURFACINGS['serve-placement'];
  const figureAt = (y: number): { shapes: TextShape[]; box: Box } => {
    const shapes: TextShape[] = [
      { kind: 'text', x, y: round1(y), shift: -0.9, text: share, anchor: 'middle', tone: 'big', halo: true },
      { kind: 'text', x, y: round1(y), text: `(${count})`, anchor: 'middle', tone: 'axis', halo: true },
    ];
    const [top, bottom] = shapes.map(textBox);
    const x0 = Math.min(top.x, bottom.x);
    const box = { x: x0, y: top.y, width: Math.max(top.x + top.width, bottom.x + bottom.width) - x0, height: bottom.y + bottom.height - top.y };
    return { shapes, box };
  };
  const inCourt = (box: Box): boolean => box.y >= area.y + 2 && box.y + box.height <= area.y + area.height - 2;
  const offServes = (box: Box): boolean => !marks.some((mark) => overlaps(inflate(box, HALO), mark));
  const apartBy = (gap: number) => (box: Box): boolean => offServes(box) && !placed.some((other) => overlaps(inflate(box, gap), other));
  const figures = SHARE_STEPS.map((step) => figureAt(baseline + step)).filter((figure) => inCourt(figure.box));
  // Best with a clear gap to the next zone's figure, then just apart from it,
  // then at least off the serves.
  for (const clear of [apartBy(2 * HALO), apartBy(0), offServes]) {
    const figure = figures.find((candidate) => clear(candidate.box));
    if (figure) return figure;
  }
  return figureAt(baseline);
}

