/**
 * The value chart's scatter plot - price along the bottom, SleekDrops' research
 * score up the side - drawn as inline SVG at build time.
 *
 * Two drawings share the data: a wide one, and a taller phone one whose
 * viewBox keeps every label at a readable size on a narrow screen. The page
 * shows one or the other at 700px (see ArticleBody.astro). Both are
 * aria-hidden: the figure's text alternative and its figures table carry the
 * same data as text. Every colour is a class that ArticleBody styles from the
 * design tokens, so no colour is written here.
 */

import { formatPrice } from './format.ts';
import { h, type HastElement } from './hast.ts';

export interface PlotPoint {
  label: string;
  price: number;
  score: number;
  isPick: boolean;
}

interface PlotLayout {
  className: string;
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  dotRadius: number;
  pickRadius: number;
  ringRadius: number;
  priceTicks: number;
  scoreTitle: { x: number; y: number; text: string };
  priceTitleY: number;
  /** Where the better-corner hint sits, or null where there is no room for it. */
  hint: { x: number; y: number } | null;
}

const WIDE: PlotLayout = {
  className: 'graphic-plot-wide',
  width: 640,
  height: 320,
  left: 56,
  right: 616,
  top: 20,
  bottom: 270,
  dotRadius: 7,
  pickRadius: 9,
  ringRadius: 15,
  priceTicks: 5,
  scoreTitle: { x: 64, y: 12, text: 'Research score out of 5' },
  priceTitleY: 312,
  hint: { x: 72, y: 44 },
};

const PHONE: PlotLayout = {
  className: 'graphic-plot-phone',
  width: 340,
  height: 290,
  left: 40,
  right: 330,
  top: 30,
  bottom: 240,
  dotRadius: 6,
  pickRadius: 7.5,
  ringRadius: 13,
  priceTicks: 4,
  scoreTitle: { x: 40, y: 16, text: 'Research score out of 5' },
  priceTitleY: 280,
  hint: null,
};

const MAX_SCORE = 5;
const BETTER_CORNER = 'Cheaper, higher score';

// Rough advance widths, enough to keep a label inside the drawing and off its
// neighbours: Manrope 600 at 13px, JetBrains Mono at 11px, the hint at 11px.
const LABEL_CHAR_PX = 7.8;
const TICK_CHAR_PX = 6.7;
const HINT_CHAR_PX = 8.4;
const LABEL_LINE_PX = 15;

const STEP_FACTORS = [1, 2, 2.5, 5];

/**
 * Round ticks spanning min to max: three to `maxTicks` of them, on a step of
 * 1, 2, 2.5 or 5 times a power of ten, kept within floor and ceiling.
 */
export function niceTicks(min: number, max: number, maxTicks: number, floor = 0, ceiling = Infinity): number[] {
  // An axis whose values are all equal is widened around them, but never past the scale's limits.
  const spread = min === max ? Math.abs(min) * 0.1 || 1 : 0;
  const low = Math.max(Math.min(floor, min), min - spread);
  const high = Math.min(Math.max(ceiling, max), max + spread);
  const firstMagnitude = 10 ** Math.floor(Math.log10((high - low) / Math.max(1, maxTicks - 1)));
  // Each power of ten up from the first guess; a wide span on a short axis can need a larger step.
  for (let magnitude = firstMagnitude; magnitude <= firstMagnitude * 1e6; magnitude *= 10) {
    for (const factor of STEP_FACTORS) {
      const step = factor * magnitude;
      const lo = Math.max(floor, Math.floor(low / step) * step);
      const hi = Math.ceil(high / step) * step;
      if (hi > ceiling + 1e-9) continue;
      const count = Math.round((hi - lo) / step) + 1;
      if (count > maxTicks) continue;
      const ticksOf = (size: number) =>
        Array.from({ length: Math.round((hi - lo) / size) + 1 }, (_, i) => Number((lo + i * size).toFixed(10)));
      return count < 3 ? ticksOf(step / 2) : ticksOf(step);
    }
  }
  throw new Error(`no round ticks fit ${min}..${max} within ${floor}..${ceiling}`);
}

/** The two drawings of one chart. */
export function valueChartPlots(points: readonly PlotPoint[], currency: string): HastElement[] {
  return [WIDE, PHONE].map((layout) => plot(points, currency, layout));
}

function plot(points: readonly PlotPoint[], currency: string, layout: PlotLayout): HastElement {
  const prices = points.map((point) => point.price);
  const scores = points.map((point) => point.score);
  const priceTicks = niceTicks(...padded(Math.min(...prices), Math.max(...prices), 0, Infinity), layout.priceTicks);
  const scoreTicks = niceTicks(...padded(Math.min(...scores), Math.max(...scores), 0, MAX_SCORE), 5, 0, MAX_SCORE);
  const x = scale(priceTicks, layout.left, layout.right);
  const y = scale(scoreTicks, layout.bottom, layout.top);

  const dots = points.map((point) => ({ ...point, cx: round(x(point.price)), cy: round(y(point.score)) }));
  const labels = placeLabels(dots, layout);
  const hint = layout.hint && cornerIsClear(layout.hint, dots, labels) ? layout.hint : null;

  return h('svg', { className: [layout.className], viewBox: `0 0 ${layout.width} ${layout.height}`, ariaHidden: 'true', focusable: 'false' }, [
    h('g', { className: ['grid'] }, [
      ...scoreTicks.slice(1).map((tick) => line(layout.left, y(tick), layout.right, y(tick))),
      ...priceTicks.slice(1).map((tick) => line(x(tick), layout.top, x(tick), layout.bottom)),
    ]),
    line(layout.left, layout.bottom, layout.right, layout.bottom, 'axis-line'),
    line(layout.left, layout.top, layout.left, layout.bottom, 'axis-line'),
    h('g', { textAnchor: 'end' }, scoreTicks.map((tick) => text(String(tick), layout.left - 8, y(tick) + 4, 'tick'))),
    h('g', { textAnchor: 'middle' }, priceTicks.map((tick) => priceTick(formatPrice(tick, currency), x(tick), layout))),
    text(`Price, ${currency}`, (layout.left + layout.right) / 2, layout.priceTitleY, 'tick', 'middle'),
    text(layout.scoreTitle.text, layout.scoreTitle.x, layout.scoreTitle.y, 'tick'),
    hint && text(BETTER_CORNER, hint.x, hint.y, 'hint'),
    ...dots.filter((dot) => !dot.isPick).map((dot) => circle(dot.cx, dot.cy, layout.dotRadius, 'dot')),
    ...dots
      .filter((dot) => dot.isPick)
      .flatMap((dot) => [circle(dot.cx, dot.cy, layout.ringRadius, 'pick-ring'), circle(dot.cx, dot.cy, layout.pickRadius, 'pick-dot')]),
    ...labels.map((label) => text(label.text, label.x, label.y, label.isPick ? 'pick-label' : undefined, label.anchor)),
  ]);
}

interface PlacedLabel {
  text: string;
  x: number;
  y: number;
  anchor: 'start' | 'end';
  isPick: boolean;
  /** The label's horizontal extent, for overlap checks. */
  from: number;
  to: number;
}

/** A label right of each dot, flipped left near the right edge and nudged down off any label it would cover. */
function placeLabels(dots: ReadonlyArray<PlotPoint & { cx: number; cy: number }>, layout: PlotLayout): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  for (const dot of [...dots].sort((a, b) => a.cy - b.cy)) {
    const gap = (dot.isPick ? layout.ringRadius : layout.dotRadius) + 6;
    const width = dot.label.length * LABEL_CHAR_PX;
    const flips = dot.cx + gap + width > layout.width - 4;
    const x = round(flips ? dot.cx - gap : dot.cx + gap);
    const [from, to] = flips ? [x - width, x] : [x, x + width];
    let y = round(dot.cy + (dot.isPick ? -3.5 : 4.5));
    for (const other of placed) {
      if (from < other.to && other.from < to && Math.abs(y - other.y) < LABEL_LINE_PX) y = round(other.y + LABEL_LINE_PX);
    }
    placed.push({ text: dot.label, x, y: Math.min(y, layout.bottom - 4), anchor: flips ? 'end' : 'start', isPick: dot.isPick, from, to });
  }
  return placed;
}

/** The hint is drawn only where no dot or label would sit under it. */
function cornerIsClear(
  hint: { x: number; y: number },
  dots: ReadonlyArray<{ cx: number; cy: number }>,
  labels: readonly PlacedLabel[],
): boolean {
  const right = hint.x + BETTER_CORNER.length * HINT_CHAR_PX;
  const [top, bottom] = [hint.y - 22, hint.y + 22];
  return (
    dots.every((dot) => dot.cx < hint.x - 20 || dot.cx > right + 20 || dot.cy < top || dot.cy > bottom) &&
    labels.every((label) => label.to < hint.x || label.from > right || label.y < top || label.y > bottom)
  );
}

/** A tick label kept inside the drawing at either end of the axis. */
function priceTick(label: string, at: number, layout: PlotLayout): HastElement {
  const half = (label.length * TICK_CHAR_PX) / 2;
  const x = Math.min(Math.max(at, half + 2), layout.width - half - 2);
  return text(label, x, layout.bottom + 20, 'tick');
}

/** Room around the data so no dot sits on an axis, kept inside the scale's limits. */
function padded(min: number, max: number, floor: number, ceiling: number): [number, number] {
  const pad = (max - min) * 0.08;
  return [Math.max(floor, min - pad), Math.min(ceiling, max + pad)];
}

function scale(ticks: readonly number[], from: number, to: number): (value: number) => number {
  const [lo, hi] = [ticks[0], ticks[ticks.length - 1]];
  return (value) => from + ((value - lo) / (hi - lo)) * (to - from);
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function line(x1: number, y1: number, x2: number, y2: number, className?: string): HastElement {
  return h('line', { ...(className ? { className: [className] } : {}), x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2) });
}

function circle(cx: number, cy: number, r: number, className: string): HastElement {
  return h('circle', { className: [className], cx, cy, r });
}

function text(value: string, x: number, y: number, className?: string, anchor?: 'start' | 'middle' | 'end'): HastElement {
  return h(
    'text',
    {
      ...(className ? { className: [className] } : {}),
      x: round(x),
      y: round(y),
      ...(anchor && anchor !== 'start' ? { textAnchor: anchor } : {}),
    },
    [value],
  );
}

