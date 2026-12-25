// The drawing primitives the sport graphics are built from at build time:
// lib/progression-chart.ts and lib/sport-surfaces.ts lay a chart out as a
// Scene of these, and components/graphics/ChartSvg.astro writes it as SVG.
// Every paint is a var(--...) token from styles/tokens.css, never a colour
// literal ([peakodds.design-tokens]), and text is plain text that Astro
// escapes when it renders it.

export const INK = 'var(--color-ink)';
export const INK_2 = 'var(--color-ink-2)';
export const PAPER = 'var(--color-paper)';
export const FLARE = 'var(--color-flare)';
export const RULE = 'var(--color-rule)';
export const CREAM_2 = 'var(--color-cream-2)';
export const YOLK_2 = 'var(--color-yolk-2)';
/** The sport's fill, which the chart's frame sets from lib/listing.ts sportFill. */
export const SPORT_FILL = 'var(--sg-fill)';

export interface Paint {
  readonly fill?: string;
  readonly fillOpacity?: number;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly dash?: string;
  readonly opacity?: number;
  readonly round?: boolean;
}

/** How a text reads: axis labels, a strong label, a mark's glyph, a big share figure or a zone name. */
export type TextTone = 'axis' | 'strong' | 'glyph' | 'big' | 'zone';

export type Shape =
  | ({ readonly kind: 'rect'; x: number; y: number; width: number; height: number; rx?: number; clip?: string } & Paint)
  | ({ readonly kind: 'circle'; cx: number; cy: number; r: number } & Paint)
  | ({ readonly kind: 'line'; x1: number; y1: number; x2: number; y2: number } & Paint)
  | ({ readonly kind: 'polyline'; points: string } & Paint)
  | ({ readonly kind: 'path'; d: string; clip?: string } & Paint)
  | {
      readonly kind: 'text';
      x: number;
      y: number;
      text: string;
      anchor?: 'start' | 'middle' | 'end';
      tone?: TextTone;
      /** A paper halo behind the glyphs, for text over a fill or a line. */
      halo?: boolean;
      /** A fixed size in SVG units, for a glyph inside a mark. */
      size?: number;
      /** A move down from y in ems of the text's own size, so a line keeps its gap from another when the text grows. */
      shift?: number;
    }
  | { readonly kind: 'group'; title?: string; shapes: readonly Shape[] };

/** A pattern or clip region the shapes refer to by id. */
export type Def =
  | { readonly kind: 'hatch'; id: string; size: number; strokeWidth: number }
  | { readonly kind: 'clip'; id: string; x: number; y: number; width: number; height: number };

export interface Scene {
  readonly width: number;
  readonly height: number;
  readonly defs: readonly Def[];
  readonly shapes: readonly Shape[];
}

/**
 * The text sizes, in SVG units, a playing surface draws at in a narrow frame
 * (ChartSvg.astro sets them), where its text is largest: labels are kept
 * apart at these sizes so they stay apart at every width.
 */
export const NARROW_SURFACE_TEXT = { text: 18, big: 23, zone: 16 } as const;

export type TextShape = Extract<Shape, { kind: 'text' }>;

/** The size, in SVG units, chart text draws at unless its frame grows it (ChartShapes.astro's default). */
export const CHART_TEXT = 12;

/** How wide a character is in ems: mono text, the spaced zone names and the display figures. */
const CHAR_EMS: Readonly<Record<TextTone, number>> = { axis: 0.62, strong: 0.62, glyph: 0.62, zone: 0.68, big: 0.74 };
/** How far text reaches above and below its baseline, in ems. */
export const ASCENT_EMS = 0.8;
export const DESCENT_EMS = 0.25;

/** The room a run of text takes across, at a size, so labels can be kept apart before they are drawn. */
export function textWidth(text: string, size: number, tone: TextTone = 'strong'): number {
  return [...text].length * CHAR_EMS[tone] * size;
}

/** How tall a line of text is at a size, from above its capitals to below its baseline. */
export function textHeight(size: number): number {
  return (ASCENT_EMS + DESCENT_EMS) * size;
}

/** The box a text shape fills when drawn at `size` (its own fixed size wins), from its anchor, baseline and shift. */
export function textBox(shape: TextShape, size: number): Box {
  const tone = shape.tone ?? 'axis';
  const em = shape.size ?? size;
  const width = textWidth(shape.text, em, tone);
  const baseline = shape.y + (shape.shift ?? 0) * em;
  const x = shape.anchor === 'middle' ? shape.x - width / 2 : shape.anchor === 'end' ? shape.x - width : shape.x;
  return { x, y: baseline - ASCENT_EMS * em, width, height: textHeight(em) };
}

/** A number cut to one decimal place, so SVG coordinates stay short and stable. */
export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** A box in SVG units. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A box grown by the same amount on every side. */
export function inflate(box: Box, by: number): Box {
  return { x: box.x - by, y: box.y - by, width: box.width + 2 * by, height: box.height + 2 * by };
}

export function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** A polyline's points attribute. */
export function pointsOf(points: readonly (readonly [number, number])[]): string {
  return points.map(([x, y]) => `${round1(x)},${round1(y)}`).join(' ');
}

/** A table in a chart's text alternative: every figure the drawing shows. */
export interface DataTable {
  readonly caption: string;
  readonly head: readonly string[];
  readonly rows: readonly DataRow[];
  readonly foot?: DataRow;
}

/** A row: its header cell, then its data cells. */
export interface DataRow {
  readonly head: string;
  readonly cells: readonly string[];
}

/** One key entry: a small drawing and the words that name it. */
export interface LegendEntry {
  readonly label: string;
  readonly swatch: Scene;
}

/**
 * How a drawing is sized in its frame: 'wide' and 'compact' are the two
 * versions of a progression chart, swapped at the frame's 560px width;
 * 'surface' is a playing area capped at a readable width.
 */
export type PlotFit = 'wide' | 'compact' | 'surface';

export interface Plot {
  readonly scene: Scene;
  readonly fit: PlotFit;
}

/** Everything a sport chart shows besides what its frame already does. */
export interface SportChartView {
  /** The chart's kind, as its pill names it: 'Worm', 'Shot map'. */
  readonly kind: string;
  readonly sport: string;
  /** The one-line result under the kind, built from the figures. */
  readonly result: string;
  /** The drawing's accessible name. */
  readonly summary: string;
  readonly plots: readonly Plot[];
  readonly legend: readonly LegendEntry[];
  readonly tables: readonly DataTable[];
}

/** A key swatch: a line in one series' style. */
export function lineSwatch(strokes: readonly Paint[]): Scene {
  return {
    width: 34,
    height: 14,
    defs: [],
    shapes: strokes.map((paint) => ({ kind: 'line', x1: 1, y1: 7, x2: 33, y2: 7, ...paint })),
  };
}

/** A key swatch holding one mark, centred. */
export function markSwatch(shapes: readonly Shape[], height = 18, defs: readonly Def[] = []): Scene {
  return { width: 34, height, defs, shapes };
}
