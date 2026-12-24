// The graphics a SleekDrops post body may carry ([repo.post-graphics]): a fenced
// ```graphic block holding one JSON object, {type, title, alt, sources,
// assumptions, data}, which the site's graphics renderer draws.
//
// Mirrors apps/agent/src/content/graphics.ts, where every graphic type, its
// Zod schema and its publish checks are defined; the agent validates each block
// before it publishes. This module names only the types SleekDrops draws and the
// shape of their data. graphic-spec.test.ts pins the same literals as the
// agent's graphics.test.ts.

export const GRAPHIC_FENCE = 'graphic';

export const GRAPHIC_TYPES = [
  'key-takeaways',
  'stat-tiles',
  'bar-chart',
  'comparison',
  'timeline',
  'worked-example',
  'callout',
  'spec-comparison',
  'score-bars',
  'value-chart',
  'pros-cons',
  'who-its-for',
  'price-snapshot',
] as const;
export type GraphicType = (typeof GRAPHIC_TYPES)[number];

export function isGraphicType(value: unknown): value is GraphicType {
  return typeof value === 'string' && (GRAPHIC_TYPES as readonly string[]).includes(value);
}

export const TIMELINE_STYLES = ['steps', 'timeline'] as const;
export type TimelineStyle = (typeof TIMELINE_STYLES)[number];

export const CALLOUT_TONES = ['note', 'risk'] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

/** The tag on a graphic whose figures are assumed rather than researched. */
export const ILLUSTRATIVE_LABEL = 'Illustrative figures';

/** SleekDrops scores are out of ten. */
export const SCORE_SCALE = 10;

export interface GraphicSource {
  readonly name: string;
  readonly url?: string;
}

interface GraphicEnvelope<T extends GraphicType, D> {
  readonly type: T;
  readonly title: string;
  /** The graphic as text, for screen readers. */
  readonly alt: string;
  readonly sources: readonly GraphicSource[];
  readonly assumptions: readonly string[];
  readonly data: D;
}

export interface KeyTakeawaysData {
  readonly items: readonly string[];
}

export interface StatTilesData {
  readonly tiles: ReadonlyArray<{
    readonly value: number;
    readonly unit?: string;
    readonly label: string;
    readonly note?: string;
    readonly approximate?: boolean;
  }>;
}

export interface BarChartData {
  readonly measure: string;
  readonly unit?: string;
  readonly bars: ReadonlyArray<{ readonly label: string; readonly value: number; readonly note?: string; readonly highlight?: boolean }>;
}

/** A comparison cell: a figure, or a word or short phrase. */
export type ComparisonCell = number | string;

export interface ComparisonData {
  readonly subjects: readonly string[];
  readonly rows: ReadonlyArray<{ readonly label: string; readonly values: readonly ComparisonCell[] }>;
}

export interface TimelineData {
  readonly style: TimelineStyle;
  readonly steps: ReadonlyArray<{ readonly label: string; readonly when?: string; readonly detail?: string }>;
}

export interface WorkedExampleData {
  readonly inputs: ReadonlyArray<{ readonly label: string; readonly value: number; readonly unit?: string }>;
  readonly working: string;
  readonly resultLabel: string;
  readonly result: number;
  readonly resultUnit?: string;
}

export interface CalloutData {
  readonly tone: CalloutTone;
  readonly points: readonly string[];
}

/** The currency and day of every price in a graphic, set whenever it shows one. */
interface SeenPrices {
  /** ISO 4217, such as AUD. */
  readonly currency: string;
  /** The day the prices were seen, as YYYY-MM-DD. */
  readonly seenOn: string;
}

export interface SpecComparisonData extends Partial<SeenPrices> {
  readonly products: ReadonlyArray<{ readonly name: string; readonly reviewed?: boolean; readonly price?: number }>;
  readonly rows: ReadonlyArray<{
    readonly label: string;
    readonly unit?: string;
    readonly values: readonly ComparisonCell[];
    /** The positions of the products best on this row. */
    readonly best?: readonly number[];
  }>;
}

/** SleekDrops' own scores, out of SCORE_SCALE. */
export interface ScoreBarsData {
  readonly scores: ReadonlyArray<{ readonly label: string; readonly score: number }>;
  readonly overall?: number;
}

export interface ValueChartData extends SeenPrices {
  /** The spec plotted against price. */
  readonly axis: { readonly label: string; readonly unit: string };
  readonly points: ReadonlyArray<{ readonly name: string; readonly price: number; readonly value: number; readonly reviewed?: boolean }>;
}

export interface ProsConsData {
  readonly pros: readonly string[];
  readonly cons: readonly string[];
}

export interface WhoItsForData extends Partial<SeenPrices> {
  readonly profiles: ReadonlyArray<{ readonly heading: string; readonly text: string; readonly price?: number }>;
}

export interface PriceSnapshotData extends SeenPrices {
  readonly prices: ReadonlyArray<{ readonly product: string; readonly retailer: string; readonly price: number; readonly was?: number }>;
}

export type Graphic =
  | GraphicEnvelope<'key-takeaways', KeyTakeawaysData>
  | GraphicEnvelope<'stat-tiles', StatTilesData>
  | GraphicEnvelope<'bar-chart', BarChartData>
  | GraphicEnvelope<'comparison', ComparisonData>
  | GraphicEnvelope<'timeline', TimelineData>
  | GraphicEnvelope<'worked-example', WorkedExampleData>
  | GraphicEnvelope<'callout', CalloutData>
  | GraphicEnvelope<'spec-comparison', SpecComparisonData>
  | GraphicEnvelope<'score-bars', ScoreBarsData>
  | GraphicEnvelope<'value-chart', ValueChartData>
  | GraphicEnvelope<'pros-cons', ProsConsData>
  | GraphicEnvelope<'who-its-for', WhoItsForData>
  | GraphicEnvelope<'price-snapshot', PriceSnapshotData>;

/** A graphic is tagged ILLUSTRATIVE_LABEL when any of its figures is assumed. */
export function isIllustrative(graphic: Pick<Graphic, 'type' | 'assumptions'>): boolean {
  return graphic.type === 'worked-example' || graphic.assumptions.length > 0;
}
