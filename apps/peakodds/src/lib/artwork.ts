// Build-time contour-map artwork for posts: no photos, club logos or player
// likenesses. The sport picks the terrain, each team name seeds its own
// summit, and the slug seeds the background hills, so the same input always
// gives the same SVG, byte for byte. The SVG names no colour: the art-* classes
// in styles/global.css paint it from the design tokens.
import type { PeakOddsPost } from './posts.ts';

export interface ArtworkInput {
  sport: string;
  home: string | null;
  away: string | null;
  slug: string;
}

/** 'card' is 5:3, for listings; 'wide' is 21:8, for the top of a post. */
export type ArtworkShape = 'card' | 'wide';

interface Frame {
  width: number;
  height: number;
  /** How far the 400 x 240 card terrain is stretched to fill the frame. */
  scaleX: number;
  scaleY: number;
}

const CARD: Frame = { width: 400, height: 240, scaleX: 1, scaleY: 1 };
const WIDE: Frame = { width: 840, height: 320, scaleX: 840 / 400, scaleY: 320 / 240 };
const FRAMES: Readonly<Record<ArtworkShape, Frame>> = { card: CARD, wide: WIDE };

const GRID_STEP = 4;
const LEVEL_COUNT = 15;
const INDEX_LEVEL_EVERY = 5;
const SIMPLIFY_TOLERANCE = 0.6;
const PIP_RADIUS = 4.5;
const TICK_INSET = 20;
const TICK_ARM = 6;
const SUMMIT_SEARCH_RADIUS = 12;
const LABEL_GAP = 10;
const LABEL_CHARACTER_WIDTH = 7.3;
/** The masthead's summit sits right of this x, clear of the text a masthead carries on its left. */
const MASTHEAD_SUMMIT_MIN_X = 494;

interface Summit {
  x: number;
  y: number;
  height: number;
  spread: number;
}

type Feature =
  | { kind: 'ridge'; x1: number; y1: number; x2: number; y2: number; height: number; spread: number }
  | { kind: 'ring'; x: number; y: number; rx: number; ry: number; height: number; width: number };

interface Terrain {
  /** The home summit, then the away summit. */
  summits: readonly [Summit, Summit];
  features: readonly Feature[];
}

type Field = (x: number, y: number) => number;

const ridge = (x1: number, y1: number, x2: number, y2: number, height: number, spread: number): Feature => ({
  kind: 'ridge',
  x1,
  y1,
  x2,
  y2,
  height,
  spread,
});
const summit = (x: number, y: number, height: number, spread: number): Summit => ({ x, y, height, spread });

/**
 * One terrain per PeakOdds category (apps/agent/src/platform/peakodds/index.ts),
 * keyed by its lower-case name. Every summit sits at x <= 152 or x >= 248, so a
 * masthead can always put its summit on the right by mirroring.
 */
const SPORT_TERRAINS: Readonly<Record<string, Terrain>> = {
  // Two summits joined by a saddle.
  football: {
    summits: [summit(139, 107, 0.92, 32), summit(250, 122, 1, 34)],
    features: [ridge(139, 107, 250, 122, 0.5, 20)],
  },
  // An oval ground ridge around two summits.
  afl: {
    summits: [summit(150, 126, 0.9, 28), summit(255, 111, 1, 28)],
    features: [{ kind: 'ring', x: 200, y: 120, rx: 165, ry: 92, height: 0.32, width: 0.09 }],
  },
  // A long ridge between two summits.
  nrl: {
    summits: [summit(120, 142, 0.88, 26), summit(274, 101, 1, 26)],
    features: [ridge(120, 142, 274, 101, 0.62, 24)],
  },
  // Two broad summits either side of a level ridge.
  'rugby union': {
    summits: [summit(132, 98, 0.9, 34), summit(262, 140, 1, 32)],
    features: [ridge(70, 118, 330, 118, 0.38, 30)],
  },
  // An oval ground ridge and a central pitch strip.
  cricket: {
    summits: [summit(118, 126, 0.86, 28), summit(276, 112, 1, 28)],
    features: [
      { kind: 'ring', x: 200, y: 120, rx: 170, ry: 96, height: 0.38, width: 0.07 },
      ridge(200, 94, 200, 146, 0.34, 6),
    ],
  },
  // Two close summits stacked up the court.
  basketball: {
    summits: [summit(150, 162, 0.9, 24), summit(252, 84, 1, 24)],
    features: [ridge(150, 162, 252, 84, 0.55, 16)],
  },
  // Two sharp summits, one per player.
  tennis: {
    summits: [summit(123, 95, 0.95, 17), summit(258, 157, 1, 17)],
    features: [],
  },
  // A fairway ridge climbing from the tee to the green.
  golf: {
    summits: [summit(100, 182, 0.62, 18), summit(292, 92, 1, 24)],
    features: [ridge(52, 206, 292, 92, 0.42, 16)],
  },
  // Two summits between level terraces.
  nfl: {
    summits: [summit(108, 120, 0.92, 30), summit(292, 120, 1, 30)],
    features: [ridge(30, 78, 370, 78, 0.22, 10), ridge(30, 162, 370, 162, 0.22, 10)],
  },
  // Two summits face to face across a short saddle.
  'combat sports': {
    summits: [summit(150, 121, 0.94, 22), summit(250, 119, 1, 22)],
    features: [ridge(150, 121, 250, 119, 0.62, 14)],
  },
};

/** Deterministic contour-line SVG markup for the same input. No photos, logos or likenesses. */
export function previewArtwork(input: ArtworkInput, shape: ArtworkShape = 'card'): string {
  const terrain = teamTerrain(sportTerrain(input.sport), input);
  const field = terrainField(terrain, input.slug);
  const frame = FRAMES[shape];
  const tops = summitTops(field, terrain);
  const peak = Math.max(...tops.map((top) => top.height));
  const pips = input.home !== null && input.away !== null
    ? [
        { ...tops[0], label: teamCode(input.home) },
        { ...tops[1], label: teamCode(input.away) },
      ]
    : [{ ...highest(tops), label: null }];

  const marks = pips.map(({ x, y, label }) => {
    const pip = { x: round(x * frame.scaleX), y: round(y * frame.scaleY) };
    return pipMarkup(pip) + (label ? labelMarkup(pip, label, frame) : '');
  });
  return svgMarkup(shape, frame, contourMarkup(field, frame, peak) + marks.join(''));
}

/** Splits '<home> v <away>' (also ' vs ') out of the title; home/away null when the title names no fixture. */
export function postArtwork(post: Pick<PeakOddsPost, 'sport' | 'title' | 'slug'>, shape: ArtworkShape = 'card'): string {
  const teams = fixtureTeams(post.title);
  return previewArtwork(
    { sport: post.sport, home: teams?.home ?? null, away: teams?.away ?? null, slug: post.slug },
    shape,
  );
}

/** The wide masthead terrain for one sport. Deterministic for the same sport. */
export function sportMastheadArtwork(sport: string): string {
  const terrain = sportTerrain(sport);
  const field = terrainField(terrain, sport.toLowerCase());
  const tops = summitTops(field, terrain);
  const top = highest(tops);
  const mirrored = top.x * WIDE.scaleX < MASTHEAD_SUMMIT_MIN_X;
  const frameField: Field = mirrored ? (x, y) => field(CARD.width - x, y) : field;
  const pip = { x: round(mirrored ? WIDE.width - top.x * WIDE.scaleX : top.x * WIDE.scaleX), y: round(top.y * WIDE.scaleY) };
  const peak = Math.max(...tops.map((candidate) => candidate.height));
  return svgMarkup('wide', WIDE, contourMarkup(frameField, WIDE, peak) + pipMarkup(pip));
}

/** The home and away team of a fixture title such as 'Harbour City v Ridgeway United: a home streak'. */
export function fixtureTeams(title: string): { home: string; away: string } | null {
  for (const clause of title.split(/\s*[:|–—,]\s*|\s+-\s+/)) {
    const [home, away, ...rest] = clause.split(/\s+(?:v|vs\.?)\s+/i);
    if (away === undefined || rest.length > 0) continue;
    const awayTeam = away.replace(FIXTURE_DESCRIPTION, '').trim();
    if (home.trim() && awayTeam) return { home: home.trim(), away: awayTeam };
  }
  return null;
}

/** Words that describe the fixture rather than name the away team: 'Okafor semi-final preview'. */
const FIXTURE_DESCRIPTION =
  /\s+(?:(?:round|game|match|week|test)\s+\d+|(?:grand\s+|semi-|quarter-|preliminary\s+|qualifying\s+|elimination\s+)?finals?|preview|tips|predictions?|odds)\b.*$/i;

/** 'Harbour City' -> 'HC', 'Brandt' -> 'BRA'. */
function teamCode(team: string): string {
  const words = team.match(/[\p{L}\p{N}]+/gu) ?? [];
  const code = words.length > 1 ? words.slice(0, 3).map((word) => word[0]).join('') : (words[0] ?? '').slice(0, 3);
  return code.toUpperCase();
}

function sportTerrain(sport: string): Terrain {
  return SPORT_TERRAINS[sport.trim().toLowerCase()] ?? fallbackTerrain(sport);
}

/** A seeded two-summit terrain for a sport with none of its own. */
function fallbackTerrain(sport: string): Terrain {
  const random = seededRandom(`sport:${sport.trim().toLowerCase()}`);
  const home = summit(between(random, 70, 150), between(random, 70, 170), 0.9, between(random, 22, 34));
  const away = summit(between(random, 252, 330), between(random, 70, 170), 1, between(random, 22, 34));
  return { summits: [home, away], features: [ridge(home.x, home.y, away.x, away.y, between(random, 0.3, 0.55), 18)] };
}

/** Moves each summit a little by its team's name, so every fixture has its own map. */
function teamTerrain(terrain: Terrain, input: ArtworkInput): Terrain {
  const [home, away] = terrain.summits;
  return { ...terrain, summits: [nudge(home, input.home), nudge(away, input.away)] };
}

function nudge(base: Summit, team: string | null): Summit {
  if (team === null) return base;
  const random = seededRandom(`team:${team.trim().toLowerCase()}`);
  return {
    x: base.x + between(random, -14, 14),
    y: base.y + between(random, -12, 12),
    height: base.height + between(random, -0.06, 0.06),
    spread: base.spread * between(random, 0.9, 1.12),
  };
}

function terrainField(terrain: Terrain, slug: string): Field {
  const random = seededRandom(`slug:${slug}`);
  const hills = Array.from({ length: 4 }, () =>
    summit(between(random, 0, CARD.width), between(random, 0, CARD.height), between(random, 0.15, 0.32), between(random, 40, 80)),
  );
  const bumps = [...terrain.summits, ...hills];
  return (x, y) =>
    bumps.reduce((sum, bump) => sum + gaussian(Math.hypot(x - bump.x, y - bump.y), bump.spread) * bump.height, 0) +
    terrain.features.reduce((sum, feature) => sum + featureHeight(feature, x, y), 0);
}

function featureHeight(feature: Feature, x: number, y: number): number {
  if (feature.kind === 'ring') {
    const radius = Math.hypot((x - feature.x) / feature.rx, (y - feature.y) / feature.ry);
    return gaussian(radius - 1, feature.width) * feature.height;
  }
  const dx = feature.x2 - feature.x1;
  const dy = feature.y2 - feature.y1;
  const along = Math.min(1, Math.max(0, ((x - feature.x1) * dx + (y - feature.y1) * dy) / (dx * dx + dy * dy)));
  const distance = Math.hypot(x - (feature.x1 + along * dx), y - (feature.y1 + along * dy));
  return gaussian(distance, feature.spread) * feature.height;
}

function gaussian(distance: number, spread: number): number {
  return Math.exp(-(distance * distance) / (2 * spread * spread));
}

interface Top {
  x: number;
  y: number;
  height: number;
}

/** Each summit's true top: the highest ground within a short climb of where it was placed. */
function summitTops(field: Field, terrain: Terrain): Top[] {
  return terrain.summits.map((start) => {
    let best = { x: start.x, y: start.y, height: field(start.x, start.y) };
    for (let step = 2; step >= 0.5; step /= 2) {
      for (let moved = true; moved; ) {
        moved = false;
        for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step], [step, step], [step, -step], [-step, step], [-step, -step]]) {
          const x = best.x + dx;
          const y = best.y + dy;
          if (Math.hypot(x - start.x, y - start.y) > SUMMIT_SEARCH_RADIUS) continue;
          const height = field(x, y);
          if (height > best.height) {
            best = { x, y, height };
            moved = true;
          }
        }
      }
    }
    return best;
  });
}

function highest(tops: readonly Top[]): Top {
  return tops.reduce((best, top) => (top.height > best.height ? top : best));
}

/** Contour lines every 1/15 of the summit's height, every fifth one an index contour. */
function contourMarkup(field: Field, frame: Frame, peak: number): string {
  const columns = Math.floor(frame.width / GRID_STEP) + 1;
  const rows = Math.floor(frame.height / GRID_STEP) + 1;
  const samples = new Float64Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      samples[row * columns + column] = field((column * GRID_STEP) / frame.scaleX, (row * GRID_STEP) / frame.scaleY) / peak;
    }
  }
  const lines: string[] = [];
  const index: string[] = [];
  for (let level = 1; level < LEVEL_COUNT; level++) {
    const path = isolines(samples, columns, rows, level / LEVEL_COUNT).map(polylinePath).join('');
    (level % INDEX_LEVEL_EVERY === 0 ? index : lines).push(path);
  }
  const ticks = tickPath(frame);
  return (
    `<path class="art-tick" vector-effect="non-scaling-stroke" d="${ticks}"/>` +
    `<path class="art-ln" vector-effect="non-scaling-stroke" d="${lines.join('')}"/>` +
    `<path class="art-ix" vector-effect="non-scaling-stroke" d="${index.join('')}"/>`
  );
}

interface Polyline {
  points: [number, number][];
  closed: boolean;
}

/**
 * Marching squares: the lines where the sampled ground crosses `level`,
 * joined into polylines. Crossings are keyed by the grid edge they lie on, so
 * neighbouring cells share them exactly.
 */
function isolines(samples: Float64Array, columns: number, rows: number, level: number): Polyline[] {
  const verticalOffset = columns * rows;
  const value = (column: number, row: number) => samples[row * columns + column];
  const horizontal = (column: number, row: number) => row * columns + column;
  const vertical = (column: number, row: number) => verticalOffset + row * columns + column;
  const neighbours = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    neighbours.set(a, [...(neighbours.get(a) ?? []), b]);
    neighbours.set(b, [...(neighbours.get(b) ?? []), a]);
  };

  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const topLeft = value(column, row);
      const topRight = value(column + 1, row);
      const bottomRight = value(column + 1, row + 1);
      const bottomLeft = value(column, row + 1);
      const corners =
        (topLeft > level ? 8 : 0) | (topRight > level ? 4 : 0) | (bottomRight > level ? 2 : 0) | (bottomLeft > level ? 1 : 0);
      if (corners === 0 || corners === 15) continue;
      const top = horizontal(column, row);
      const bottom = horizontal(column, row + 1);
      const left = vertical(column, row);
      const right = vertical(column + 1, row);
      const centreAbove = (topLeft + topRight + bottomRight + bottomLeft) / 4 > level;
      for (const [a, b] of cellSegments(corners, centreAbove, { top, right, bottom, left })) link(a, b);
    }
  }

  const point = (edge: number): [number, number] => {
    const isVertical = edge >= verticalOffset;
    const cell = isVertical ? edge - verticalOffset : edge;
    const column = cell % columns;
    const row = Math.floor(cell / columns);
    const from = value(column, row);
    const to = isVertical ? value(column, row + 1) : value(column + 1, row);
    const along = (level - from) / (to - from);
    return isVertical
      ? [column * GRID_STEP, (row + along) * GRID_STEP]
      : [(column + along) * GRID_STEP, row * GRID_STEP];
  };

  const visited = new Set<number>();
  const polylines: Polyline[] = [];
  const walk = (start: number) => {
    const edges = [start];
    visited.add(start);
    for (let current = start; ; ) {
      const next = (neighbours.get(current) ?? []).find((edge) => !visited.has(edge));
      if (next === undefined) break;
      visited.add(next);
      edges.push(next);
      current = next;
    }
    const closed = edges.length > 2 && (neighbours.get(edges[edges.length - 1]) ?? []).includes(start);
    polylines.push({ points: edges.map(point), closed });
  };
  // Open lines start at the frame's edge; whatever is left are closed loops.
  for (const [edge, linked] of neighbours) if (linked.length === 1 && !visited.has(edge)) walk(edge);
  for (const edge of neighbours.keys()) if (!visited.has(edge)) walk(edge);
  return polylines;
}

type CellEdges = Record<'top' | 'right' | 'bottom' | 'left', number>;

function cellSegments(corners: number, centreAbove: boolean, edge: CellEdges): [number, number][] {
  const { top, right, bottom, left } = edge;
  switch (corners) {
    case 1:
    case 14:
      return [[left, bottom]];
    case 2:
    case 13:
      return [[bottom, right]];
    case 3:
    case 12:
      return [[left, right]];
    case 4:
    case 11:
      return [[top, right]];
    case 6:
    case 9:
      return [[top, bottom]];
    case 7:
    case 8:
      return [[left, top]];
    case 5:
      return centreAbove ? [[left, top], [bottom, right]] : [[top, right], [left, bottom]];
    case 10:
      return centreAbove ? [[top, right], [left, bottom]] : [[left, top], [bottom, right]];
    default:
      return [];
  }
}

function polylinePath({ points, closed }: Polyline): string {
  const rounded = simplify(points).map(([x, y]) => [round(x), round(y)] as const);
  const distinct = rounded.filter(([x, y], i) => i === 0 || x !== rounded[i - 1][0] || y !== rounded[i - 1][1]);
  if (distinct.length < (closed ? 3 : 2)) return '';
  return `M${distinct.map(([x, y]) => `${x} ${y}`).join('L')}${closed ? 'Z' : ''}`;
}

/** Ramer-Douglas-Peucker: drops points that sit within the tolerance of a straight run. */
function simplify(points: [number, number][]): [number, number][] {
  if (points.length < 3) return points;
  const [ax, ay] = points[0];
  const [bx, by] = points[points.length - 1];
  const length = Math.hypot(bx - ax, by - ay);
  let farthest = 0;
  let farthestIndex = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i];
    const distance =
      length === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length;
    if (distance > farthest) {
      farthest = distance;
      farthestIndex = i;
    }
  }
  if (farthest <= SIMPLIFY_TOLERANCE) return [points[0], points[points.length - 1]];
  return [...simplify(points.slice(0, farthestIndex + 1)).slice(0, -1), ...simplify(points.slice(farthestIndex))];
}

/** Registration crosses in the four corners, as on a survey sheet. */
function tickPath(frame: Frame): string {
  const xs = [TICK_INSET, frame.width - TICK_INSET];
  const ys = [TICK_INSET, frame.height - TICK_INSET];
  return ys
    .flatMap((y) => xs.map((x) => `M${x - TICK_ARM} ${y}H${x + TICK_ARM}M${x} ${y - TICK_ARM}V${y + TICK_ARM}`))
    .join('');
}

function pipMarkup(pip: { x: number; y: number }): string {
  return `<circle class="art-pip" data-summit="" cx="${pip.x}" cy="${pip.y}" r="${PIP_RADIUS}"/>`;
}

function labelMarkup(pip: { x: number; y: number }, label: string, frame: Frame): string {
  const fitsRight = pip.x + LABEL_GAP + label.length * LABEL_CHARACTER_WIDTH <= frame.width - TICK_INSET;
  const x = fitsRight ? pip.x + LABEL_GAP : pip.x - LABEL_GAP;
  const anchor = fitsRight ? '' : ' text-anchor="end"';
  return `<text class="art-l" x="${x}" y="${pip.y + 4}"${anchor}>${escapeXml(label)}</text>`;
}

function svgMarkup(shape: ArtworkShape, frame: Frame, content: string): string {
  return (
    `<svg class="art-svg" data-art-shape="${shape}" viewBox="0 0 ${frame.width} ${frame.height}" ` +
    'preserveAspectRatio="xMidYMid slice" fill="none" stroke="currentColor" aria-hidden="true" focusable="false">' +
    `${content}</svg>`
  );
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function round(value: number): number {
  return Math.round(value);
}

/** A string hash (cyrb53, folded to 32 bits) feeding mulberry32: the same seed always gives the same sequence. */
function seededRandom(seed: string): () => number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < seed.length; i++) {
    const code = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  let state = h1 >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function between(random: () => number, min: number, max: number): number {
  return min + random() * (max - min);
}
