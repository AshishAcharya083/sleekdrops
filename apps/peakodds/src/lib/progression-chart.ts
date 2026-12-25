// How a game unfolded, laid out at build time for components/graphics/
// ProgressionChart.astro: the cricket worm and Manhattan, the scoring worm
// (AFL, NRL, rugby union, basketball) and football's expected-goals race.
// A block holds each series' value per period; worms and races draw the
// running total, a Manhattan draws each period on its own, and a scoring
// worm draws the margin between two sides. Every chart comes in a wide and a
// compact version, and every figure it draws is also in its tables.
//
// Series are never told apart by colour alone: the first is a solid ink
// line or bar, the second a dashed flare line or an ink-edged flare bar, and
// the key names both.
import {
  ASCENT_EMS,
  CHART_TEXT,
  FLARE,
  INK,
  PAPER,
  RULE,
  SPORT_FILL,
  YOLK_2,
  inflate,
  lineSwatch,
  markSwatch,
  overlaps,
  pointsOf,
  round1,
  textBox,
  textHeight,
  textWidth,
  type Box,
  type DataRow,
  type DataTable,
  type LegendEntry,
  type Paint,
  type Scene,
  type Shape,
  type SportChartView,
  type TextShape,
} from './chart-shapes.ts';
import { graphicElementId } from './drawn-graphics.ts';
import { plural } from './format.ts';
import type { GraphicOf, ProgressionKind } from './graphic-spec.ts';
import { formatExpectedGoals, formatFigure } from './graphic-view.ts';

export type ProgressionChart = GraphicOf<'progression-chart'>;
type ProgressionData = ProgressionChart['data'];
type Series = ProgressionData['series'][number];
type Marker = NonNullable<ProgressionData['markers']>[number];

export type ChartSize = 'wide' | 'compact';
export const CHART_SIZES: readonly ChartSize[] = ['wide', 'compact'];

export const PROGRESSION_KIND_NAMES: Readonly<Record<ProgressionKind, string>> = {
  worm: 'Worm',
  manhattan: 'Manhattan',
  'scoring-worm': 'Scoring worm',
  'xg-race': 'Expected-goals race',
};

/** An id for one part of a drawing (a pattern, a clip), unique on the page. */
export type ElementId = (part: string) => string;

/** Everything ProgressionChart.astro draws and lists for one block. */
export function progressionView(graphic: ProgressionChart, elementId: ElementId = graphicElementId): SportChartView {
  const { data } = graphic;
  return {
    kind: PROGRESSION_KIND_NAMES[data.kind],
    sport: data.sport,
    result: progressionResult(data),
    summary: progressionSummary(data),
    plots: CHART_SIZES.map((size) => ({ scene: progressionScene(data, size, elementId), fit: size })),
    legend: progressionLegend(data, elementId),
    tables: progressionTables(data),
  };
}

// ------------------------------------------------------------------ figures

/**
 * The running total after each period, starting from 0: [0, v1, v1 + v2, ...].
 * A total past the largest number JavaScript holds stays at it, so every
 * figure and coordinate drawn from it is finite.
 */
export function runningTotals(values: readonly number[]): number[] {
  const totals = [0];
  for (const value of values) totals.push(Math.min(Number((totals[totals.length - 1] + value).toFixed(10)), Number.MAX_VALUE));
  return totals;
}

/** The first series' running total less the second's, after each period. */
export function margins(data: Pick<ProgressionData, 'series'>): number[] {
  const [first, second] = data.series.map((series) => runningTotals(series.values));
  return first.map((total, index) => Number((total - (second?.[index] ?? 0)).toFixed(10)));
}

/**
 * Axis ticks from 0 to a round number at or above max, about `count` steps
 * apart, stepping by 1, 2 or 5 times a power of ten. There are always at
 * least two, every one finite: a scale that would pass the largest number
 * JavaScript holds ends at it.
 */
export function niceTicks(max: number, count: number): number[] {
  const reach = max > 0 ? Math.min(max, Number.MAX_VALUE) : 0;
  const step = niceStep(reach, count);
  const steps = Math.max(1, Math.ceil(Number((reach / step).toFixed(10))));
  return Array.from({ length: steps + 1 }, (_, index) => Math.min(Number((index * step).toPrecision(12)), Number.MAX_VALUE));
}

/** A scale's last tick, where its axis ends. */
function scaleTop(ticks: readonly number[]): number {
  return ticks[ticks.length - 1];
}

function niceStep(max: number, count: number): number {
  if (!(max > 0)) return 1;
  const raw = max / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normal = raw / magnitude;
  const factor = normal <= 1 ? 1 : normal <= 2 ? 2 : normal <= 5 ? 5 : 10;
  return factor * magnitude;
}

/** Period ticks on a line chart: whole periods, about `count` apart. */
function periodTicks(periods: number, count: number): number[] {
  const step = Math.max(1, Math.round(niceStep(periods, count)));
  const ticks: number[] = [];
  for (let tick = 0; tick <= periods; tick += step) ticks.push(tick);
  // The last period is always named when it is at least half a step past the last tick: 50 after 40.
  if (periods - ticks[ticks.length - 1] >= step / 2) ticks.push(periods);
  return ticks;
}

/** The minutes in one period when its label names them: '15 minutes' is 15. */
export function periodMinutes(periodLabel: string): number | null {
  const match = /^(\d{1,3})\s*min/i.exec(periodLabel);
  return match ? Number(match[1]) : null;
}

/** The minute football's half-time falls at. */
const HALF_TIME_MINUTE = 45;

/**
 * Where half-time falls on an expected-goals race, in periods from kick-off:
 * minute 45 when the periods are minutes (mid-period when they do not divide
 * it), after the first of two or more halves. Null when the chart ends
 * before it or its periods say nothing of time.
 */
function halfTimePeriod(periodLabel: string, periods: number): number | null {
  const minutes = periodMinutes(periodLabel);
  if (minutes !== null) {
    const at = HALF_TIME_MINUTE / minutes;
    return at < periods ? at : null;
  }
  return periodLabel.toLowerCase() === 'half' && periods > 1 ? 1 : null;
}

/** A period as a reader names it: 'Q2' for a quarter, '2nd half', 'Over 2', '15-30′'. */
export function periodName(periodLabel: string, index: number): string {
  const n = index + 1;
  const label = periodLabel.toLowerCase();
  if (label === 'quarter') return `Q${n}`;
  if (label === 'half') return `${ordinal(n)} half`;
  const minutes = periodMinutes(periodLabel);
  if (minutes !== null) return `${index * minutes}-${n * minutes}′`;
  return `${periodLabel} ${n}`;
}

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
}

/**
 * A side's name at the end of its line, where there is little room: 'A' for
 * 'Team A', a name of up to five characters whole, else the initials of a
 * longer name or its first three letters ('Perth Scorchers' is 'PS',
 * 'Collingwood' is 'COL'). A citation marker in the label is no part of it.
 */
export function shortSideName(label: string): string {
  const words = label.split(/\s+/).filter((word) => /^[\p{L}\p{N}]/u.test(word));
  const name = words.join(' ');
  const last = words[words.length - 1] ?? '';
  if (words.length > 1 && last.length <= 2) return last;
  if (name.length <= 5) return name;
  if (words.length > 1) return words.map((word) => word[0].toUpperCase()).join('');
  return name.slice(0, 3).toUpperCase();
}

/** A side's name on a margin flag or edge label: whole up to eight characters, else shortened. */
export function flagSideName(label: string): string {
  return label.length <= 8 ? label : shortSideName(label);
}

/** A figure as the chart writes it: xG to two places, runs and points as every graphic writes a figure. */
function chartFigure(kind: ProgressionKind, value: number): string {
  return kind === 'xg-race' ? formatExpectedGoals(value) : formatFigure(value);
}

/** Cricket markers are wickets; a bare 'W' or 'Wicket' names no batter. */
const UNNAMED_WICKET = /^(?:w|wkt|wicket|out)$/i;

function isCricket(kind: ProgressionKind): boolean {
  return kind === 'worm' || kind === 'manhattan';
}

/** A side's wickets in the order they fell, each with its number and the score then. */
export interface Wicket {
  readonly series: number;
  readonly period: number;
  /** 1 for the side's first wicket. */
  readonly number: number;
  readonly score: string;
  /** Who was out, when the block names them. */
  readonly batter: string | null;
}

/** Every marker on a cricket chart as a wicket, the first side's first. */
export function wickets(data: ProgressionData): Wicket[] {
  const named = (data.markers ?? []).some((marker) => !UNNAMED_WICKET.test(marker.label));
  return data.series.flatMap((series, seriesIndex) => {
    const totals = runningTotals(series.values);
    return sideMarkers(data, seriesIndex).map((marker, index) => ({
      series: seriesIndex,
      period: marker.period,
      number: index + 1,
      score: `${chartFigure(data.kind, totals[marker.period + 1])}/${index + 1}`,
      batter: named ? marker.label : null,
    }));
  });
}

/** One side's markers in period order. */
function sideMarkers(data: ProgressionData, series: number): Marker[] {
  return (data.markers ?? []).filter((marker) => marker.series === series).sort((a, b) => a.period - b.period);
}

function total(series: Series): number {
  return runningTotals(series.values).at(-1) ?? 0;
}

/** How many wickets a side lost up to and including a period. */
function wicketsBy(data: ProgressionData, series: number, period: number): number {
  return sideMarkers(data, series).filter((marker) => marker.period <= period).length;
}

function hasMarkers(data: ProgressionData): boolean {
  return (data.markers ?? []).length > 0;
}

/** A side's total as the result line writes it: '176/7' with wickets, '2.25' for xG. */
function sideTotal(data: ProgressionData, series: number): string {
  const figure = chartFigure(data.kind, total(data.series[series]));
  return isCricket(data.kind) && hasMarkers(data) ? `${figure}/${sideMarkers(data, series).length}` : figure;
}

/** The margin as words: 'Team A by 6', or 'Level'. */
export function marginWords(data: Pick<ProgressionData, 'series' | 'kind'>, margin: number): string {
  if (margin === 0) return 'Level';
  const leader = data.series[margin > 0 ? 0 : 1];
  return `${leader?.label ?? ''} by ${chartFigure(data.kind, Math.abs(margin))}`;
}

function isMarginWorm(data: ProgressionData): boolean {
  return data.kind === 'scoring-worm' && data.series.length === 2;
}

/**
 * How many opening overs a cricket worm shades as the powerplay. The block
 * names no format, so it is read from the innings length: six overs in a
 * T20 (11 to 20 overs), ten in a one-day game (21 to 50). A shorter or longer
 * game gets no band.
 */
export function powerplayOvers(overs: number): number | null {
  if (overs > 10 && overs <= 20) return 6;
  if (overs > 20 && overs <= 50) return 10;
  return null;
}

function wormPowerplay(data: ProgressionData): number | null {
  return data.kind === 'worm' ? powerplayOvers(data.series[0].values.length) : null;
}

const WICKETS_IN_AN_INNINGS = 10;

/**
 * Who won a two-innings worm, reading the first series as the side that
 * batted first: 'Team A won by 4 runs', 'Team B won by 5 wickets' (or 'Team B
 * won' when no wickets are marked), 'Match tied'. Null for one innings.
 */
export function wormWinner(data: ProgressionData): string | null {
  if (data.kind !== 'worm' || data.series.length !== 2) return null;
  const [first, second] = data.series;
  const runs = total(first) - total(second);
  if (runs > 0) return `${first.label} won by ${formatFigure(runs)} ${runs === 1 ? 'run' : 'runs'}`;
  if (runs === 0) return 'Match tied';
  const left = WICKETS_IN_AN_INNINGS - sideMarkers(data, 1).length;
  if (!hasMarkers(data) || left < 1) return `${second.label} won`;
  return `${second.label} won by ${plural(left, 'wicket')}`;
}

// ------------------------------------------------------------------ words

/** The one-line result: 'Team A 176/7 · Team B 172/5', 'Team A 112-105 Team B'. */
export function progressionResult(data: ProgressionData): string {
  const [first, second] = data.series;
  if (isMarginWorm(data) && second) {
    return `${first.label} ${sideTotal(data, 0)}-${sideTotal(data, 1)} ${second.label}`;
  }
  const sides = data.series.map((series, index) => `${series.label} ${sideTotal(data, index)}`).join(' · ');
  if (data.kind === 'xg-race') return `xG ${sides}`;
  const winner = wormWinner(data);
  return winner === null ? sides : `${sides} · ${winner}`;
}

/** The drawing's accessible name: what it shows and where each side finished. */
export function progressionSummary(data: ProgressionData): string {
  const period = data.periodLabel.toLowerCase();
  const tableNote = 'Every figure is in the tables below.';
  if (isMarginWorm(data)) {
    const breaks = margins(data)
      .slice(1)
      .map((margin, index) => `${periodName(data.periodLabel, index)}: ${marginWords(data, margin)}`)
      .join('; ');
    return `Scoring worm of the margin by ${period}, ${data.series[0].label} above the line and ${data.series[1].label} below. ${breaks}. ${tableNote}`;
  }
  const sides = data.series.map((series, index) => {
    const lost = sideMarkers(data, index).length;
    const wicketWords = isCricket(data.kind) && hasMarkers(data) ? `, ${lost} ${lost === 1 ? 'wicket' : 'wickets'} lost` : '';
    return `${series.label} ${chartFigure(data.kind, total(series))}${wicketWords}`;
  });
  const what = {
    worm: `Worm of cumulative runs by ${period}`,
    manhattan: `Manhattan of runs in each ${period}`,
    'scoring-worm': `Running score by ${period}`,
    'xg-race': `Expected-goals race, cumulative xG by ${period}`,
  }[data.kind];
  const powerplay = wormPowerplay(data);
  const band = powerplay === null ? '' : ` Overs 1-${powerplay}, the powerplay, are shaded.`;
  return `${what}. ${sides.join('. ')}.${band} ${tableNote}`;
}

// ------------------------------------------------------------------ tables

/** The text alternative: every figure per period, then every marker. */
export function progressionTables(data: ProgressionData): DataTable[] {
  const tables = [periodTable(data)];
  if (hasMarkers(data)) tables.push(isCricket(data.kind) ? wicketTable(data) : markerTable(data));
  return tables;
}

function periodTable(data: ProgressionData): DataTable {
  const rowHead = (index: number): string =>
    data.kind === 'scoring-worm' || data.kind === 'xg-race' ? periodName(data.periodLabel, index) : String(index + 1);
  const totals = data.series.map((series) => runningTotals(series.values));
  const figure = (value: number): string => chartFigure(data.kind, value);
  const periods = data.series[0].values.map((_, index) => index);
  const withWickets = isCricket(data.kind) && hasMarkers(data);

  if (data.kind === 'worm') {
    return {
      caption: withWickets ? `Runs and wickets at the end of each ${data.periodLabel.toLowerCase()}` : `Runs at the end of each ${data.periodLabel.toLowerCase()}`,
      head: [data.periodLabel, ...data.series.map((series) => series.label)],
      rows: periods.map((period) => ({
        head: rowHead(period),
        cells: totals.map((side, series) => figure(side[period + 1]) + (withWickets ? `/${wicketsBy(data, series, period)}` : '')),
      })),
    };
  }

  if (data.kind === 'manhattan') {
    const head = data.series.flatMap((series) => (withWickets ? [`${series.label} runs`, `${series.label} wickets`] : [`${series.label} runs`]));
    const cellsAt = (period: number): string[] =>
      data.series.flatMap((series, index) => {
        const runs = figure(series.values[period]);
        if (!withWickets) return [runs];
        const fell = sideMarkers(data, index).filter((marker) => marker.period === period).length;
        return [runs, String(fell)];
      });
    const foot: DataRow = {
      head: 'Total',
      cells: data.series.flatMap((series, index) =>
        withWickets ? [figure(total(series)), String(sideMarkers(data, index).length)] : [figure(total(series))],
      ),
    };
    return {
      caption: withWickets ? `Runs and wickets in each ${data.periodLabel.toLowerCase()}` : `Runs in each ${data.periodLabel.toLowerCase()}`,
      head: [data.periodLabel, ...head],
      rows: periods.map((period) => ({ head: rowHead(period), cells: cellsAt(period) })),
      foot,
    };
  }

  if (isMarginWorm(data)) {
    const gaps = margins(data);
    return {
      caption: `Points in each ${data.periodLabel.toLowerCase()}, the score and the margin at each break`,
      head: [data.periodLabel, ...data.series.map((series) => series.label), 'Score', 'Margin'],
      rows: periods.map((period) => ({
        head: rowHead(period),
        cells: [
          ...data.series.map((series) => figure(series.values[period])),
          totals.map((side) => figure(side[period + 1])).join('-'),
          marginWords(data, gaps[period + 1]),
        ],
      })),
    };
  }

  return {
    caption: `Each side's ${data.kind === 'xg-race' ? 'xG' : 'points'} in each ${data.periodLabel.toLowerCase()} and the running total`,
    head: [data.periodLabel, ...data.series.flatMap((series) => [series.label, `${series.label} total`])],
    rows: periods.map((period) => ({
      head: rowHead(period),
      cells: data.series.flatMap((series, index) => [figure(series.values[period]), figure(totals[index][period + 1])]),
    })),
  };
}

function wicketTable(data: ProgressionData): DataTable {
  const fell = wickets(data);
  const named = fell.some((wicket) => wicket.batter !== null);
  return {
    caption: 'Every wicket, in the order it fell',
    head: ['Team', 'Wicket', data.periodLabel, 'Score', ...(named ? ['Batter out'] : [])],
    rows: fell.map((wicket) => ({
      head: data.series[wicket.series].label,
      cells: [String(wicket.number), String(wicket.period + 1), wicket.score, ...(named ? [wicket.batter ?? ''] : [])],
    })),
  };
}

function markerTable(data: ProgressionData): DataTable {
  const markers = data.series.flatMap((_, series) => sideMarkers(data, series));
  return {
    caption: 'Every marked moment',
    head: ['Team', data.periodLabel, 'Moment'],
    rows: markers.map((marker) => ({
      head: data.series[marker.series].label,
      cells: [periodName(data.periodLabel, marker.period), marker.label],
    })),
  };
}

// ------------------------------------------------------------------ key

/** Each side's line: solid ink, then dashed flare on an ink casing. */
function sideStrokes(series: number, dash: string): Paint[] {
  if (series === 0) return [{ stroke: INK, strokeWidth: 3.5, round: true }];
  return [
    { stroke: INK, strokeWidth: 6.5, dash },
    { stroke: FLARE, strokeWidth: 3.5, dash },
  ];
}

const KEY_DASH = '9 5';
const LINE_DASH = '10 6';

const BAR_PAINTS: readonly Paint[] = [{ fill: INK }, { fill: FLARE, stroke: INK }];

/** A wicket disc's fill: paper for the first side, flare for the second. */
const WICKET_FILLS = [PAPER, FLARE] as const;

function progressionLegend(data: ProgressionData, elementId: ElementId): LegendEntry[] {
  if (isMarginWorm(data)) {
    const hatch = elementId('key-hatch');
    return [
      { label: 'Margin', swatch: lineSwatch(sideStrokes(0, KEY_DASH)) },
      { label: `${data.series[0].label} ahead`, swatch: markSwatch([{ kind: 'rect', x: 9, y: 2, width: 16, height: 14, fill: SPORT_FILL, stroke: INK, strokeWidth: 2 }]) },
      {
        label: `${data.series[1].label} ahead`,
        swatch: markSwatch(
          [{ kind: 'rect', x: 9, y: 2, width: 16, height: 14, fill: `url(#${hatch})`, stroke: INK, strokeWidth: 2 }],
          18,
          [{ kind: 'hatch', id: hatch, size: 5, strokeWidth: 1.4 }],
        ),
      },
    ];
  }

  const sides: LegendEntry[] = data.series.map((series, index) => ({
    label: series.label,
    swatch:
      data.kind === 'manhattan'
        ? markSwatch([{ kind: 'rect', x: 11, y: 1, width: 12, height: 12, ...BAR_PAINTS[index], strokeWidth: 2 }], 14)
        : lineSwatch(sideStrokes(index, KEY_DASH)),
  }));
  if (!hasMarkers(data)) return sides;

  if (data.kind === 'worm') {
    return [
      ...sides,
      ...data.series.map((series, index) => ({
        label: `${series.label} wicket`,
        swatch: markSwatch(wicketDisc(17, 9, 7.5, 10, WICKET_FILLS[index])),
      })),
    ];
  }
  if (data.kind === 'manhattan') {
    return [...sides, { label: `Wicket in the ${data.periodLabel.toLowerCase()}`, swatch: markSwatch([{ kind: 'circle', cx: 17, cy: 7, r: 4.5, fill: INK }], 14) }];
  }
  if (data.kind === 'xg-race') {
    return [...sides, { label: 'Marked moment, with its label', swatch: markSwatch(ringedDot(17, 9, 7.5, 3)) }];
  }
  return [...sides, ...data.series.map((series, index) => ({ label: `${series.label} moment`, swatch: markSwatch(diamond(17, 9, 7, WICKET_FILLS[index])) }))];
}

// ------------------------------------------------------------------ drawing

interface Frame {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const LINE_FRAMES: Readonly<Record<ChartSize, Frame>> = {
  wide: { width: 680, height: 300, left: 48, top: 22, right: 592, bottom: 248 },
  compact: { width: 340, height: 290, left: 34, top: 18, right: 262, bottom: 232 },
};

const BAR_FRAMES: Readonly<Record<ChartSize, Frame>> = {
  wide: { width: 680, height: 280, left: 44, top: 18, right: 668, bottom: 232 },
  compact: { width: 340, height: 250, left: 30, top: 14, right: 330, bottom: 206 },
};

const MARGIN_FRAMES: Readonly<Record<ChartSize, Frame>> = {
  wide: { width: 680, height: 300, left: 46, top: 30, right: 664, bottom: 262 },
  compact: { width: 340, height: 280, left: 34, top: 26, right: 326, bottom: 240 },
};

/** How many value ticks each size aims for, by kind. */
const VALUE_TICKS: Readonly<Record<ChartSize, number>> = { wide: 4, compact: 2 };

/** One drawing of the chart at one size. */
export function progressionScene(data: ProgressionData, size: ChartSize, elementId: ElementId = graphicElementId): Scene {
  if (data.kind === 'manhattan') return manhattanScene(data, size);
  if (isMarginWorm(data)) return marginWormScene(data, size, elementId);
  return lineScene(data, size);
}

const GRID: Paint = { stroke: RULE, strokeWidth: 1.5, dash: '3 4' };
const AXIS: Paint = { stroke: INK, strokeWidth: 2.5 };
const DIVIDER: Paint = { stroke: INK, strokeWidth: 1.5, dash: '6 5' };

function valueAxis(frame: Frame, ticks: readonly number[], yOf: (value: number) => number, format: (tick: number) => string): Shape[] {
  return [
    ...ticks.filter((tick) => tick !== 0).map((tick): Shape => ({ kind: 'line', x1: frame.left, y1: round1(yOf(tick)), x2: frame.right, y2: round1(yOf(tick)), ...GRID })),
    ...ticks.map((tick): Shape => ({ kind: 'text', x: frame.left - 7, y: round1(yOf(tick) + 4), text: format(tick), anchor: 'end', tone: 'axis' })),
  ];
}

/** The gap between a line's end and the side's name and total written after it. */
const END_LABEL_GAP = 10;

/**
 * A line chart's frame, its plot narrowed where a side's end label would
 * otherwise run past the drawing's right edge ('India 340/10').
 */
function lineFrame(data: ProgressionData, size: ChartSize): Frame {
  const frame = LINE_FRAMES[size];
  const widest = Math.max(...data.series.map((_, series) => labelWidth(endLabelText(data, series))));
  const roomForLabels = Math.floor(frame.width - END_LABEL_GAP - widest - 2);
  return { ...frame, right: Math.min(frame.right, Math.max(roomForLabels, (frame.left + frame.right) / 2)) };
}

/** Worms and races: one running total per side, with its markers on its own line. */
function lineScene(data: ProgressionData, size: ChartSize): Scene {
  const frame = lineFrame(data, size);
  const totals = data.series.map((series) => runningTotals(series.values));
  const periods = data.series[0].values.length;
  const ticks = niceTicks(Math.max(...totals.flat()), data.kind === 'xg-race' ? VALUE_TICKS[size] + 1 : VALUE_TICKS[size]);
  const top = scaleTop(ticks);
  const xOf = (index: number): number => frame.left + ((frame.right - frame.left) * index) / periods;
  const yOf = (value: number): number => frame.bottom - (frame.bottom - frame.top) * (value / top);
  const stepped = data.kind === 'xg-race';
  const lines = totals.map((side) => sidePoints(side, xOf, yOf, stepped));
  const minutes = periodMinutes(data.periodLabel);

  const shapes: Shape[] = [];
  const powerplay = wormPowerplay(data);
  if (powerplay !== null) {
    shapes.push(
      { kind: 'rect', x: frame.left, y: frame.top, width: round1(xOf(powerplay) - frame.left), height: frame.bottom - frame.top, fill: YOLK_2, opacity: 0.7 },
      { kind: 'text', x: frame.left + 6, y: frame.top + 16, text: 'Powerplay', tone: 'axis' },
    );
  }
  shapes.push(...valueAxis(frame, ticks, yOf, formatFigure));
  const halfTimeAt = data.kind === 'xg-race' ? halfTimePeriod(data.periodLabel, periods) : null;
  const halfTime: HalfTime | null = halfTimeAt === null ? null : halfTimeMark(round1(xOf(halfTimeAt)), frame);
  if (halfTime) shapes.push(...halfTime.shapes);
  shapes.push(
    { kind: 'line', x1: frame.left, y1: frame.bottom, x2: frame.right, y2: frame.bottom, ...AXIS },
    { kind: 'line', x1: frame.left, y1: frame.top, x2: frame.left, y2: frame.bottom, ...AXIS },
    ...periodTicks(periods, size === 'wide' ? 6 : 3).map((tick): Shape => ({
      kind: 'text',
      x: round1(xOf(tick)),
      y: frame.bottom + 18,
      text: minutes === null ? String(tick) : `${tick * minutes}′`,
      anchor: 'middle',
      tone: 'axis',
    })),
    {
      kind: 'text',
      x: round1((frame.left + frame.right) / 2),
      y: frame.height - 4,
      text: minutes === null ? data.periodLabel : 'Minute',
      anchor: 'middle',
      tone: 'axis',
    },
  );
  const ends = endLabels(data, lines, frame);
  lines.forEach((points, index) => shapes.push(...sideLine(points, index)));
  shapes.push(...lineMarkers(data, size, lines, totals, xOf, yOf, frame, halfTime, ends.map((end) => end.box)));
  shapes.push(...ends.map((end) => end.text));
  return { width: frame.width, height: frame.height, defs: [], shapes };
}

/** The half-time rule on an expected-goals race, and what its label and rule cover. */
interface HalfTime {
  readonly shapes: readonly Shape[];
  readonly rule: readonly Point[];
  readonly label: Box;
}

function halfTimeMark(x: number, frame: Frame): HalfTime {
  const label: TextShape = { kind: 'text', x: x + 6, y: frame.top + 12, text: 'Half-time', tone: 'axis' };
  return {
    shapes: [{ kind: 'line', x1: x, y1: frame.top, x2: x, y2: frame.bottom, ...DIVIDER }, label],
    rule: [
      [x, frame.top],
      [x, frame.bottom],
    ],
    label: textBox(label, CHART_TEXT),
  };
}

type Point = readonly [number, number];

function sidePoints(totals: readonly number[], xOf: (i: number) => number, yOf: (v: number) => number, stepped: boolean): Point[] {
  if (!stepped) return totals.map((value, index) => [xOf(index), yOf(value)]);
  const points: Point[] = [[xOf(0), yOf(0)]];
  for (let index = 1; index < totals.length; index++) {
    points.push([xOf(index), yOf(totals[index - 1])], [xOf(index), yOf(totals[index])]);
  }
  return points;
}

function sideLine(points: readonly Point[], series: number): Shape[] {
  const attribute = pointsOf(points);
  return sideStrokes(series, LINE_DASH).map((paint): Shape => ({ kind: 'polyline', points: attribute, fill: 'none', ...paint }));
}

/** The W disc a wicket is drawn as. */
function wicketDisc(cx: number, cy: number, r: number, glyph: number, fill: string): Shape[] {
  return [
    { kind: 'circle', cx: round1(cx), cy: round1(cy), r, fill, stroke: INK, strokeWidth: 2.5 },
    { kind: 'text', x: round1(cx), y: round1(cy + glyph * 0.45), text: 'W', anchor: 'middle', tone: 'glyph', size: glyph },
  ];
}

function ringedDot(cx: number, cy: number, r: number, inner: number): Shape[] {
  return [
    { kind: 'circle', cx: round1(cx), cy: round1(cy), r, fill: PAPER, stroke: INK, strokeWidth: 2.5 },
    { kind: 'circle', cx: round1(cx), cy: round1(cy), r: inner, fill: INK },
  ];
}

function diamond(cx: number, cy: number, r: number, fill: string): Shape[] {
  const d = `M${round1(cx)},${round1(cy - r)} L${round1(cx + r)},${round1(cy)} L${round1(cx)},${round1(cy + r)} L${round1(cx - r)},${round1(cy)} Z`;
  return [{ kind: 'path', d, fill, stroke: INK, strokeWidth: 2.2 }];
}

/** The y of a side's line at x, read between its points. */
function yOnLine(points: readonly Point[], x: number): number {
  for (let index = 1; index < points.length; index++) {
    const [x1, y1] = points[index - 1];
    const [x2, y2] = points[index];
    if (x >= x1 && x <= x2 && x2 > x1) return y1 + ((y2 - y1) * (x - x1)) / (x2 - x1);
  }
  return points[points.length - 1][1];
}

/** Where one wicket disc sits: on its side's line, or off it on a leader. */
export interface DiscPlacement {
  readonly series: number;
  readonly cx: number;
  readonly cy: number;
  /** The point on the line a disc moved off its line is joined to. */
  readonly leaderFrom: Point | null;
}

const WICKET_RADIUS: Readonly<Record<ChartSize, number>> = { wide: 8, compact: 6 };

/** Where a disc moved off its line may go, in radii from where it fell, in the order tried. */
const LEADER_OFFSETS: readonly (readonly [number, number])[] = [
  [1.9, 2.2],
  [-1.9, -2.2],
  [-1.9, 2.2],
  [1.9, -2.2],
];
/** How much further out each later round of leader spots reaches. */
const LEADER_REACHES = [1, 1.5, 2] as const;
/** Half a disc's ink ring, which sits outside its radius. */
const DISC_RING = 1.25;

/**
 * Wicket discs on each side's line in the over they fell. Where two discs
 * would overlap (closer than two radii), the wide chart moves them a radius
 * and a bit apart along their own lines, and the compact chart keeps the
 * earlier disc on its line and moves the later side's off it on a leader:
 * below-right, then above-left, below-left and above-right, then the same
 * further out. A moved disc stays inside the plot and off every obstacle,
 * such as the sides' end labels; where the wide chart's move along the line
 * cannot, the later disc takes a leader too.
 */
export function placeWicketDiscs(
  points: readonly (readonly Point[])[],
  fell: readonly Pick<Wicket, 'series' | 'period'>[],
  size: ChartSize,
  bounds: Pick<Frame, 'left' | 'right' | 'top' | 'bottom'>,
  obstacles: readonly Box[] = [],
): DiscPlacement[] {
  const r = WICKET_RADIUS[size];
  const reach = r + DISC_RING;
  const placed: { series: number; cx: number; cy: number; leaderFrom: Point | null; moved: boolean }[] = [];
  const along = (series: number, x: number): Point | null =>
    x < bounds.left || x > bounds.right ? null : [x, yOnLine(points[series], x)];
  const clashing = ([cx, cy]: Point): number => placed.findIndex((other) => Math.hypot(other.cx - cx, other.cy - cy) < 2 * r);
  const offObstacles = ([cx, cy]: Point): boolean =>
    !obstacles.some((box) => overlaps({ x: cx - reach, y: cy - reach, width: 2 * reach, height: 2 * reach }, box));
  const offLine = ([x, y]: Point): Point | null => {
    for (const distance of LEADER_REACHES) {
      for (const [dx, dy] of LEADER_OFFSETS) {
        const spot: Point = [x + dx * distance * r, y + dy * distance * r];
        const inPlot = spot[0] - r >= bounds.left && spot[0] <= bounds.right && spot[1] - r >= bounds.top && spot[1] + 2 * r <= bounds.bottom;
        if (inPlot && clashing(spot) < 0 && offObstacles(spot)) return spot;
      }
    }
    return null;
  };
  /** The earlier disc moved back along its line and the later one on along its own, when both still fit. */
  const nudgedApart = (earlierIndex: number, series: number, x: number): { earlier: Point; later: Point } | null => {
    const earlier = placed[earlierIndex];
    if (earlier.moved || earlier.leaderFrom !== null) return null;
    const nudge = r + 1;
    const earlierSpot = along(earlier.series, earlier.cx - nudge);
    const laterSpot = along(series, x + nudge);
    if (!earlierSpot || !laterSpot) return null;
    const others = placed.filter((_, index) => index !== earlierIndex);
    const clear = (spot: Point): boolean => offObstacles(spot) && !others.some((other) => Math.hypot(other.cx - spot[0], other.cy - spot[1]) < 2 * r);
    const apart = Math.hypot(earlierSpot[0] - laterSpot[0], earlierSpot[1] - laterSpot[1]) >= 2 * r;
    return apart && clear(earlierSpot) && clear(laterSpot) ? { earlier: earlierSpot, later: laterSpot } : null;
  };

  for (const wicket of fell) {
    const fellAt = points[wicket.series][wicket.period + 1];
    const disc = { series: wicket.series, cx: fellAt[0], cy: fellAt[1], leaderFrom: null as Point | null, moved: false };
    const earlierIndex = clashing(fellAt);
    if (earlierIndex >= 0) {
      const apart = size === 'wide' ? nudgedApart(earlierIndex, wicket.series, fellAt[0]) : null;
      const leaderSpot = apart ? null : offLine(fellAt);
      if (apart) {
        const earlier = placed[earlierIndex];
        [earlier.cx, earlier.cy] = apart.earlier;
        earlier.moved = true;
        [disc.cx, disc.cy] = apart.later;
        disc.moved = true;
      } else if (leaderSpot) {
        [disc.cx, disc.cy] = leaderSpot;
        disc.leaderFrom = fellAt;
      }
    }
    placed.push(disc);
  }
  return placed.map(({ series, cx, cy, leaderFrom }) => ({ series, cx: round1(cx), cy: round1(cy), leaderFrom }));
}

function lineMarkers(
  data: ProgressionData,
  size: ChartSize,
  lines: readonly Point[][],
  totals: readonly number[][],
  xOf: (i: number) => number,
  yOf: (v: number) => number,
  frame: Frame,
  halfTime: HalfTime | null,
  endLabelBoxes: readonly Box[],
): Shape[] {
  if (!hasMarkers(data)) return [];

  if (data.kind === 'worm') {
    const fell = wickets(data);
    const r = WICKET_RADIUS[size];
    const discs = placeWicketDiscs(lines, fell, size, frame, endLabelBoxes);
    return fell.map((wicket, index): Shape => {
      const disc = discs[index];
      const batter = wicket.batter === null ? '' : `, ${wicket.batter} out`;
      const leader: Shape[] = disc.leaderFrom
        ? [{ kind: 'line', x1: round1(disc.leaderFrom[0]), y1: round1(disc.leaderFrom[1]), x2: disc.cx, y2: disc.cy, stroke: INK, strokeWidth: 2 }]
        : [];
      return {
        kind: 'group',
        title: `${data.series[wicket.series].label} wicket ${wicket.number}: ${wicket.score}, ${data.periodLabel.toLowerCase()} ${wicket.period + 1}${batter}`,
        shapes: [...leader, ...wicketDisc(disc.cx, disc.cy, r, size === 'wide' ? 10 : 8, WICKET_FILLS[wicket.series])],
      };
    });
  }

  const markers = data.series.flatMap((_, series) => sideMarkers(data, series));
  const at = (marker: Marker): Point => [xOf(marker.period + 1), yOf(totals[marker.series][marker.period + 1])];
  const r = size === 'wide' ? 8 : 6.5;
  const rules = halfTime ? [halfTime.rule] : [];
  const taken: Box[] = [
    ...(halfTime ? [halfTime.label] : []),
    ...endLabelBoxes,
    ...markers.map((marker) => {
      const [cx, cy] = at(marker);
      return { x: cx - r, y: cy - r, width: 2 * r, height: 2 * r };
    }),
  ];
  return markers.map((marker): Shape => {
    const [cx, cy] = at(marker);
    const title = `${data.series[marker.series].label}: ${marker.label}, ${periodName(data.periodLabel, marker.period)}`;
    if (data.kind === 'xg-race') {
      const label = placeMomentLabel([cx, cy], r, marker.label, marker.series, frame, [...lines, ...rules], taken);
      taken.push(label.box);
      return {
        kind: 'group',
        title,
        shapes: [...ringedDot(cx, cy, r, size === 'wide' ? 3.1 : 2.5), label.text],
      };
    }
    return { kind: 'group', title, shapes: diamond(cx, cy, size === 'wide' ? 7 : 5.5, WICKET_FILLS[marker.series]) };
  });
}

/** Where a moment's label may sit beside its dot, in the order tried for the first side. */
const MOMENT_LABEL_SIDES = ['above', 'below', 'left', 'right'] as const;
type MomentLabelSide = (typeof MOMENT_LABEL_SIDES)[number];

/** How tall a label is, from just above its capitals to just below its baseline. */
const LABEL_HEIGHT = textHeight(CHART_TEXT);
/** How far a label's baseline sits below the top of its box. */
const LABEL_ASCENT = ASCENT_EMS * CHART_TEXT;

/** How wide a label is at the size chart text draws at. */
function labelWidth(text: string): number {
  return textWidth(text, CHART_TEXT);
}

/**
 * A moment's label on an expected-goals race, on the first side of its dot
 * that keeps clear of every line, the half-time rule and its label, the other
 * dots and the labels already placed: above, then below (below first for the
 * second side), then left and right. With no clear side it takes the first.
 */
export function placeMomentLabel(
  dot: Point,
  r: number,
  text: string,
  series: number,
  frame: Pick<Frame, 'left' | 'bottom' | 'width'>,
  lines: readonly (readonly Point[])[],
  taken: readonly Box[],
): { text: TextShape; box: Box; side: MomentLabelSide } {
  const [cx, cy] = dot;
  const width = labelWidth(text);
  const order: readonly MomentLabelSide[] = series === 0 ? MOMENT_LABEL_SIDES : ['below', 'above', 'right', 'left'];
  const boxOf = (side: MomentLabelSide): Box => {
    if (side === 'above') return { x: cx - width / 2, y: cy - r - 4 - LABEL_HEIGHT, width, height: LABEL_HEIGHT };
    if (side === 'below') return { x: cx - width / 2, y: cy + r + 4, width, height: LABEL_HEIGHT };
    const y = cy - LABEL_HEIGHT / 2;
    return side === 'left' ? { x: cx - r - 5 - width, y, width, height: LABEL_HEIGHT } : { x: cx + r + 5, y, width, height: LABEL_HEIGHT };
  };
  const clear = (box: Box): boolean =>
    box.x >= frame.left &&
    box.y >= 0 &&
    box.x + box.width <= frame.width &&
    box.y + box.height <= frame.bottom &&
    !taken.some((other) => overlaps(box, other)) &&
    !lines.some((line) => wormMeetsBox(line, box));
  const side = order.find((candidate) => clear(boxOf(candidate))) ?? order[0];
  const box = boxOf(side);
  return {
    side,
    box,
    text: { kind: 'text', x: round1(box.x + width / 2), y: round1(box.y + LABEL_ASCENT), text, anchor: 'middle', tone: 'strong', halo: true },
  };
}

function endLabelText(data: ProgressionData, series: number): string {
  return `${shortSideName(data.series[series].label)} ${sideTotal(data, series)}`;
}

/** Each side's name and total at the end of its line, kept at least a line apart, with the box each covers. */
function endLabels(data: ProgressionData, lines: readonly Point[][], frame: Frame): { text: Shape; box: Box }[] {
  const gap = 17;
  const labels = lines
    .map((points, series) => ({ series, y: points[points.length - 1][1] + 4 }))
    .sort((a, b) => a.y - b.y);
  if (labels.length === 2 && labels[1].y - labels[0].y < gap) {
    const middle = (labels[0].y + labels[1].y) / 2;
    labels[0].y = middle - gap / 2;
    labels[1].y = middle + gap / 2;
  }
  return labels.map(({ series, y }) => {
    const x = frame.right + END_LABEL_GAP;
    const baseline = round1(Math.max(frame.top + 4, y));
    const text: TextShape = { kind: 'text', x, y: baseline, text: endLabelText(data, series), tone: 'strong' };
    return { text, box: textBox(text, CHART_TEXT) };
  });
}

/** A Manhattan: each side's bar for every period, a dot over the bar for each wicket in it. */
function manhattanScene(data: ProgressionData, size: ChartSize): Scene {
  const frame = BAR_FRAMES[size];
  const periods = data.series[0].values.length;
  const ticks = niceTicks(Math.max(...data.series.flatMap((series) => series.values)), 3);
  const top = scaleTop(ticks);
  const yOf = (value: number): number => frame.bottom - (frame.bottom - frame.top) * (value / top);
  const group = (frame.right - frame.left) / periods;
  const sides = data.series.length;
  const barWidth = sides === 2 ? group * 0.36 : group * 0.6;
  const barGap = sides === 2 ? group * 0.06 : 0;
  const offset = (group - sides * barWidth - (sides - 1) * barGap) / 2;
  const dotRadius = size === 'wide' ? 4.5 : 3;
  const labelStep = periods <= 10 ? 1 : Math.max(1, Math.round(niceStep(periods, 4)));

  const shapes: Shape[] = [...valueAxis(frame, ticks, yOf, formatFigure)];
  for (let period = 0; period < periods; period++) {
    const groupLeft = frame.left + group * period + offset;
    data.series.forEach((series, index) => {
      const x = groupLeft + index * (barWidth + barGap);
      const y = yOf(series.values[period]);
      shapes.push({
        kind: 'rect',
        x: round1(x),
        y: round1(y),
        width: round1(barWidth),
        height: round1(frame.bottom - y),
        ...BAR_PAINTS[index],
        strokeWidth: BAR_PAINTS[index].stroke ? (size === 'wide' ? 2 : 1.5) : undefined,
      });
      const fell = sideMarkers(data, index).filter((marker) => marker.period === period);
      fell.forEach((marker, stack) => {
        shapes.push({
          kind: 'group',
          title: `${series.label} wicket in ${data.periodLabel.toLowerCase()} ${period + 1}: ${marker.label}`,
          shapes: [{ kind: 'circle', cx: round1(x + barWidth / 2), cy: round1(y - dotRadius - 3 - stack * (2 * dotRadius + 2)), r: dotRadius, fill: INK }],
        });
      });
    });
    const n = period + 1;
    if (n === 1 || n % labelStep === 0) {
      shapes.push({ kind: 'text', x: round1(frame.left + group * (period + 0.5)), y: frame.bottom + 18, text: String(n), anchor: 'middle', tone: 'axis' });
    }
  }
  shapes.push(
    { kind: 'line', x1: frame.left, y1: frame.bottom, x2: frame.right, y2: frame.bottom, ...AXIS },
    { kind: 'text', x: round1((frame.left + frame.right) / 2), y: frame.height - 4, text: data.periodLabel, anchor: 'middle', tone: 'axis' },
  );
  return { width: frame.width, height: frame.height, defs: [], shapes };
}

// ------------------------------------------------------------------ scoring worm

/** Where a margin flag opens from its dot. */
export type FlagSide = 'above-right' | 'above-left' | 'below-right' | 'below-left';

const FLAG_SIZES: Readonly<Record<ChartSize, { width: number; height: number; stem: number }>> = {
  wide: { width: 60, height: 34, stem: 12 },
  compact: { width: 56, height: 32, stem: 10 },
};

/** The gap a flag keeps from the worm, other flags and the edge labels. */
const FLAG_CLEARANCE = 2;

/** How far past the default stem a flag may grow before it gives up its place. */
const MAX_EXTRA_STEM = 40;

export interface FlagPlacement {
  readonly side: FlagSide;
  readonly stem: number;
  readonly box: Box;
}

/**
 * Where a margin flag goes so it never sits on the worm: it opens right of
 * its dot, above for a lead and below for a deficit. Each candidate, in
 * order above-right, above-left, below-right, below-left (below first for a
 * deficit), must stay inside the plot, keep to its own side of the zero line,
 * miss the worm and every obstacle; when none fits, the stem grows a unit
 * at a time and the order is tried again. A flag with no clear place at all
 * is null, never drawn over the worm.
 */
export function placeFlag(
  dot: Point,
  margin: number,
  size: ChartSize,
  plot: Box,
  zero: number,
  worm: readonly Point[],
  obstacles: readonly Box[],
): FlagPlacement | null {
  const { width, height, stem: firstStem } = FLAG_SIZES[size];
  const order: readonly FlagSide[] =
    margin < 0 ? ['below-right', 'below-left', 'above-right', 'above-left'] : ['above-right', 'above-left', 'below-right', 'below-left'];
  const boxAt = (side: FlagSide, stem: number): Box => ({
    x: side.endsWith('right') ? dot[0] : dot[0] - width,
    y: side.startsWith('above') ? dot[1] - stem - height : dot[1] + stem,
    width,
    height,
  });
  for (let stem = firstStem; stem <= firstStem + MAX_EXTRA_STEM; stem++) {
    for (const side of order) {
      const box = boxAt(side, stem);
      if (flagFits(box, margin, plot, zero, worm, obstacles)) return { side, stem, box };
    }
  }
  return null;
}

/** Inside the plot and on the margin's own side of zero; a level flag may take either side. */
function staysInPlace(box: Box, margin: number, plot: Box, zero: number): boolean {
  const inside = box.x >= plot.x && box.y >= plot.y && box.x + box.width <= plot.x + plot.width && box.y + box.height <= plot.y + plot.height;
  const above = box.y + box.height <= zero;
  const below = box.y >= zero;
  const ownSide = margin > 0 ? above : margin < 0 ? below : above || below;
  return inside && ownSide;
}

function flagFits(box: Box, margin: number, plot: Box, zero: number, worm: readonly Point[], obstacles: readonly Box[]): boolean {
  if (!staysInPlace(box, margin, plot, zero)) return false;
  const padded = inflate(box, FLAG_CLEARANCE);
  if (obstacles.some((other) => overlaps(padded, other))) return false;
  return !wormMeetsBox(worm, padded);
}

function wormMeetsBox(worm: readonly Point[], box: Box): boolean {
  return worm.some((point, index) => index > 0 && segmentMeetsBox(worm[index - 1], point, box));
}

function insideBox([x, y]: Point, box: Box): boolean {
  return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
}

/** Whether a line segment touches a box: an end inside it, or a crossing of one of its edges. */
export function segmentMeetsBox(from: Point, to: Point, box: Box): boolean {
  if (insideBox(from, box) || insideBox(to, box)) return true;
  const corners: Point[] = [
    [box.x, box.y],
    [box.x + box.width, box.y],
    [box.x + box.width, box.y + box.height],
    [box.x, box.y + box.height],
  ];
  return corners.some((corner, index) => segmentsCross(from, to, corner, corners[(index + 1) % 4]));
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const turn = (p: Point, q: Point, r: Point): number => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return turn(a, b, c) !== turn(a, b, d) && turn(c, d, a) !== turn(c, d, b);
}

/** The scoring worm: the margin after each break, the first side above zero and the second below. */
function marginWormScene(data: ProgressionData, size: ChartSize, elementId: ElementId): Scene {
  const frame = MARGIN_FRAMES[size];
  const gaps = margins(data);
  const periods = gaps.length - 1;
  const zero = (frame.top + frame.bottom) / 2;
  const half = zero - frame.top;
  const xOf = (index: number): number => frame.left + ((frame.right - frame.left) * index) / periods;
  const hatch = elementId('hatch');
  const up = elementId('clip-up');
  const down = elementId('clip-down');
  const [first, second] = data.series;
  const edges = edgeLabels(first.label, second.label, size, frame, hatch);
  const { ticks, worm, flags } = marginLayout(gaps, size, frame, xOf, edges.boxes);
  const top = scaleTop(ticks);
  const yOf = (margin: number): number => zero - half * (margin / top);
  const area = `M${worm.map(([x, y]) => `${x},${y}`).join(' L')} L${frame.right},${round1(zero)} L${frame.left},${round1(zero)} Z`;

  const shapes: Shape[] = [
    ...ticks
      .filter((tick) => tick !== 0)
      .flatMap((tick): Shape[] => [
        { kind: 'line', x1: frame.left, y1: round1(yOf(tick)), x2: frame.right, y2: round1(yOf(tick)), ...GRID },
        { kind: 'line', x1: frame.left, y1: round1(yOf(-tick)), x2: frame.right, y2: round1(yOf(-tick)), ...GRID },
      ]),
    ...[...ticks.slice(1).reverse().map((tick) => -tick), ...ticks].map((tick): Shape => ({
      kind: 'text',
      x: frame.left - 7,
      y: round1(yOf(tick) + 4),
      text: chartFigure(data.kind, Math.abs(tick)),
      anchor: 'end',
      tone: 'axis',
    })),
    { kind: 'path', d: area, fill: SPORT_FILL, clip: up },
    { kind: 'path', d: area, fill: `url(#${hatch})`, clip: down },
  ];
  for (let index = 1; index < periods; index++) {
    shapes.push({ kind: 'line', x1: round1(xOf(index)), y1: frame.top, x2: round1(xOf(index)), y2: frame.bottom, ...DIVIDER });
  }
  for (let index = 0; index < periods; index++) {
    shapes.push({ kind: 'text', x: round1((xOf(index) + xOf(index + 1)) / 2), y: frame.top - 10, text: periodName(data.periodLabel, index), anchor: 'middle', tone: 'strong' });
  }
  shapes.push(
    { kind: 'line', x1: frame.left, y1: round1(zero), x2: frame.right, y2: round1(zero), ...AXIS },
    { kind: 'line', x1: frame.left, y1: frame.top, x2: frame.left, y2: frame.bottom, ...AXIS },
    { kind: 'polyline', points: pointsOf(worm), fill: 'none', stroke: INK, strokeWidth: 3.5, round: true },
  );

  for (let index = 1; index <= periods; index++) {
    const dot = worm[index];
    const margin = gaps[index];
    const flag = flags[index - 1];
    if (flag) {
      const stemEnd = flag.side.startsWith('above') ? flag.box.y + flag.box.height : flag.box.y;
      const lines = margin === 0 ? ['Level'] : [flagSideName((margin > 0 ? first : second).label), `by ${chartFigure(data.kind, Math.abs(margin))}`];
      const middle = flag.box.x + flag.box.width / 2;
      const firstBaseline = flag.box.y + (lines.length === 1 ? flag.box.height / 2 + 4 : flag.box.height / 2 - 3);
      shapes.push(
        { kind: 'line', x1: dot[0], y1: dot[1], x2: dot[0], y2: round1(stemEnd), stroke: INK, strokeWidth: 2.5 },
        { kind: 'rect', x: round1(flag.box.x), y: round1(flag.box.y), width: flag.box.width, height: flag.box.height, rx: 5, fill: PAPER, stroke: INK, strokeWidth: 2 },
        ...lines.map((text, line): Shape => ({ kind: 'text', x: round1(middle), y: round1(firstBaseline + line * 13), text, anchor: 'middle', tone: 'strong' })),
      );
    }
    shapes.push({ kind: 'circle', cx: dot[0], cy: dot[1], r: FLAG_DOT_RADIUS, fill: INK });
  }
  shapes.push(...edges.shapes, ...scoringMarkers(data, size, xOf, frame));

  return {
    width: frame.width,
    height: frame.height,
    defs: [
      { kind: 'hatch', id: hatch, size: 7, strokeWidth: 1.6 },
      { kind: 'clip', id: up, x: frame.left, y: frame.top, width: frame.right - frame.left, height: round1(half) },
      { kind: 'clip', id: down, x: frame.left, y: round1(zero), width: frame.right - frame.left, height: round1(half) },
    ],
    shapes,
  };
}

const FLAG_DOT_RADIUS = 4.5;

/** How far past the widest margin a scoring worm's scale may grow to make room for its flags. */
const MAX_SCALE_GROWTH = 4;

interface MarginLayout {
  readonly ticks: readonly number[];
  readonly worm: readonly Point[];
  /** The flag at each break after the start; null where no place is clear. */
  readonly flags: readonly (FlagPlacement | null)[];
}

/**
 * A scoring worm's scale and its flags. The scale starts at the round number
 * at or above the widest margin and grows a step at a time until every flag
 * has a clear place and the worm keeps out of the edge labels. A flag that
 * still has none at the largest scale is left off; its margin is in the table.
 */
function marginLayout(
  gaps: readonly number[],
  size: ChartSize,
  frame: Frame,
  xOf: (index: number) => number,
  edgeBoxes: readonly Box[],
): MarginLayout {
  const reach = Math.max(...gaps.map(Math.abs));
  const largestTop = Math.max(reach, 1) * MAX_SCALE_GROWTH;
  let layout = marginLayoutAt(niceTicks(reach, 3), gaps, size, frame, xOf, edgeBoxes);
  while (!isClear(layout, edgeBoxes)) {
    const top = scaleTop(layout.ticks);
    const wider = niceTicks(top * 1.2, 3);
    // A scale already at the largest number JavaScript holds cannot grow.
    if (top >= largestTop || !(scaleTop(wider) > top)) break;
    layout = marginLayoutAt(wider, gaps, size, frame, xOf, edgeBoxes);
  }
  return layout;
}

function isClear(layout: MarginLayout, edgeBoxes: readonly Box[]): boolean {
  return layout.flags.every((flag) => flag !== null) && !edgeBoxes.some((box) => wormMeetsBox(layout.worm, inflate(box, FLAG_CLEARANCE)));
}

function marginLayoutAt(
  ticks: readonly number[],
  gaps: readonly number[],
  size: ChartSize,
  frame: Frame,
  xOf: (index: number) => number,
  edgeBoxes: readonly Box[],
): MarginLayout {
  const top = scaleTop(ticks);
  const zero = (frame.top + frame.bottom) / 2;
  const half = zero - frame.top;
  const worm: Point[] = gaps.map((margin, index) => [round1(xOf(index)), round1(zero - half * (margin / top))]);
  const plot: Box = { x: frame.left, y: frame.top, width: frame.right - frame.left, height: frame.bottom - frame.top };
  const dots = worm.map(([x, y]) => ({ x: x - FLAG_DOT_RADIUS, y: y - FLAG_DOT_RADIUS, width: 2 * FLAG_DOT_RADIUS, height: 2 * FLAG_DOT_RADIUS }));
  const placed: Box[] = [...edgeBoxes];
  const flags = gaps.slice(1).map((margin, offset) => {
    const index = offset + 1;
    const otherDots = dots.filter((_, other) => other !== 0 && other !== index);
    const flag = placeFlag(worm[index], margin, size, plot, zero, worm, [...placed, ...otherDots]);
    if (flag) placed.push(flag.box);
    return flag;
  });
  return { ticks, worm, flags };
}

/** The swatch and words at the top and bottom edges that say which side is which. */
function edgeLabels(firstLabel: string, secondLabel: string, size: ChartSize, frame: Frame, hatch: string): { shapes: Shape[]; boxes: Box[] } {
  const x = size === 'wide' ? frame.left + 8 : frame.left + 3;
  const textX = x + (size === 'wide' ? 18 : 16);
  const rows = (label: string, arrow: string): string[] =>
    size === 'wide' ? [`${flagSideName(label)} ahead ${arrow}`] : [flagSideName(label), `ahead ${arrow}`];
  const sides = [
    { lines: rows(firstLabel, '↑'), swatchY: frame.top + 6, fill: SPORT_FILL },
    { lines: rows(secondLabel, '↓'), swatchY: frame.bottom - 18 - (size === 'wide' ? 0 : 13), fill: `url(#${hatch})` },
  ];
  const shapes: Shape[] = [];
  const boxes: Box[] = [];
  for (const side of sides) {
    shapes.push(
      { kind: 'rect', x, y: side.swatchY, width: 12, height: 12, fill: side.fill, stroke: INK, strokeWidth: 2 },
      ...side.lines.map((text, line): Shape => ({ kind: 'text', x: textX, y: side.swatchY + 10.5 + line * 13, text, tone: 'strong', halo: true })),
    );
    boxes.push({ x, y: side.swatchY, width: textX - x + Math.max(...side.lines.map(labelWidth)), height: 12 + (side.lines.length - 1) * 13 });
  }
  return { shapes, boxes };
}

/** A scoring worm's marked moments, as diamonds under the period they fell in. */
function scoringMarkers(data: ProgressionData, size: ChartSize, xOf: (i: number) => number, frame: Frame): Shape[] {
  const markers = data.series.flatMap((_, series) => sideMarkers(data, series));
  const seen = new Map<number, number>();
  return markers.map((marker): Shape => {
    const stack = seen.get(marker.period) ?? 0;
    seen.set(marker.period, stack + 1);
    const cx = (xOf(marker.period) + xOf(marker.period + 1)) / 2 + stack * 14;
    return {
      kind: 'group',
      title: `${data.series[marker.series].label}: ${marker.label}, ${periodName(data.periodLabel, marker.period)}`,
      shapes: diamond(cx, frame.bottom + 14, size === 'wide' ? 6 : 5, WICKET_FILLS[marker.series]),
    };
  });
}
