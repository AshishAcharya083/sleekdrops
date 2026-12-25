// What the graphic components in components/graphics/ draw, worked out from a
// parsed graphic block at build time: figures as text, bar widths on a fixed
// scale, and implied chances from the odds. Nothing here reads the clock.
import { formatPercent } from './format.ts';
import type { GraphicOf } from './graphic-spec.ts';
import { formatDecimalOdds, impliedChance } from './odds.ts';

/** How a figure is labelled: researched, or one of the graphic's own assumptions. */
export type FigureTone = 'fact' | 'assumption';

const FIGURE_FORMATTER = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

/** A graphic's number and its unit: '990', '0.08', '1,234.5', '7.1%' or '82 minutes'. */
export function formatFigure(value: number, unit?: string): string {
  if (unit === '%') return formatPercent(value);
  const figure = FIGURE_FORMATTER.format(value);
  return unit === undefined ? figure : `${figure} ${unit}`;
}

const NUMBER_IN_TEXT = /-?\d[\d,]*(?:\.\d+)?/g;

/** True when one of the graphic's assumptions states this number, so it is an assumption, not a researched fact. */
export function isAssumedFigure(value: number, assumptions: readonly string[]): boolean {
  return assumptions.some((assumption) =>
    [...assumption.matchAll(NUMBER_IN_TEXT)].some((match) => Number(match[0].replaceAll(',', '')) === value),
  );
}

export interface StatTileView {
  readonly label: string;
  readonly value: string;
  readonly note: string | undefined;
  readonly tone: FigureTone;
}

export function statTilesView(graphic: GraphicOf<'stat-tiles'>): StatTileView[] {
  return graphic.data.tiles.map((tile) => ({
    label: tile.label,
    value: formatFigure(tile.value, tile.unit),
    note: tile.note,
    tone: isAssumedFigure(tile.value, graphic.assumptions) ? 'assumption' : 'fact',
  }));
}

export interface BarChartView {
  readonly rows: readonly { readonly label: string; readonly value: string; readonly width: string }[];
  /** The axis under the bars: zero, the midpoint and the end of the scale; a word unit only on the end, so narrow tracks still fit them. */
  readonly ticks: readonly [string, string, string];
}

/**
 * Bars on one fixed scale from zero to a round number at or above the
 * largest bar, so a bar's length is its value, never stretched to fill the
 * track.
 */
export function barChartView({ unit, bars }: GraphicOf<'bar-chart'>['data']): BarChartView {
  const end = roundScaleEnd(Math.max(...bars.map((bar) => bar.value)));
  const tickUnit = unit === '%' ? unit : undefined;
  return {
    rows: bars.map((bar) => ({ label: bar.label, value: formatFigure(bar.value, unit), width: shareOf(bar.value, end) })),
    ticks: [formatFigure(0, tickUnit), formatFigure(end / 2, tickUnit), formatFigure(end, unit)],
  };
}

const SCALE_STEPS = [1, 2, 2.5, 5, 10];

/** The smallest of 1, 2, 2.5 or 5 times a power of ten that reaches `largest`; 1 when nothing is above zero. */
function roundScaleEnd(largest: number): number {
  if (!(largest > 0)) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(largest));
  const steps = SCALE_STEPS.map((step) => Number((step * magnitude).toPrecision(12)));
  return steps.find((end) => end >= largest) ?? largest;
}

/** A width on a 0-100% track, to one place: '45.5%'. */
function shareOf(value: number, whole: number): string {
  return `${whole > 0 ? Number(((value / whole) * 100).toFixed(1)) : 0}%`;
}

export interface ComparisonRowView {
  readonly label: string;
  readonly values: readonly [string, string];
  /** Each side's bar, scaled to the larger of the two; null unless both values are plain numbers. */
  readonly widths: readonly [string, string] | null;
}

/** A plain non-negative number, optionally grouped or a percentage: '0.35', '1,250', '54%'. */
const PLAIN_NUMBER = /^(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*%?$/;

function plainNumber(text: string): number | null {
  const match = PLAIN_NUMBER.exec(text.trim());
  return match ? Number(`${match[1].replaceAll(',', '')}${match[2] ?? ''}`) : null;
}

export function comparisonView({ rows }: GraphicOf<'comparison'>['data']): ComparisonRowView[] {
  return rows.map((row) => {
    const [left, right] = row.values.map(plainNumber);
    const larger = Math.max(left ?? 0, right ?? 0);
    const widths = left === null || right === null ? null : ([shareOf(left, larger), shareOf(right, larger)] as const);
    return { label: row.label, values: row.values, widths };
  });
}

export interface ImpliedChanceView {
  readonly rows: readonly { readonly label: string; readonly price: string; readonly chance: number }[];
  /** The rounded chances added up, as written: '105%'. Null for a single selection. */
  readonly total: string | null;
}

/** Each selection's price and the whole-percent chance it implies, worked out from the odds, never taken from the block. */
export function impliedChanceView({ selections }: GraphicOf<'implied-chance-bar'>['data']): ImpliedChanceView {
  const rows = selections.map((selection) => ({
    label: selection.label,
    price: formatDecimalOdds(selection.decimalOdds),
    chance: impliedChance(selection.decimalOdds),
  }));
  const total = rows.reduce((sum, row) => sum + row.chance, 0);
  return { rows, total: rows.length > 1 ? formatPercent(total) : null };
}

/** A stable element id for a graphic's title, the same on every build of the same block. */
export function graphicId(title: string, alt: string): string {
  // FNV-1a, 32-bit.
  let hash = 0x811c9dc5;
  for (const character of `${title}\n${alt}`) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `graphic-${hash.toString(36)}`;
}
