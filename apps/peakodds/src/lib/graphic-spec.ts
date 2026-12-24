// The graphics a PunterGang post body may carry ([repo.post-graphics]): a fenced
// ```graphic block holding one JSON object, {type, title, alt, sources,
// assumptions, data}, which the site's graphics renderer draws.
//
// Mirrors apps/agent/src/content/graphics.ts, where every graphic type, its
// Zod schema and its publish checks are defined; the agent validates each block
// before it publishes. This module names only the types PunterGang draws and the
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
  'implied-chance',
  'progression',
  'surface-placement',
] as const;
export type GraphicType = (typeof GRAPHIC_TYPES)[number];

export function isGraphicType(value: unknown): value is GraphicType {
  return typeof value === 'string' && (GRAPHIC_TYPES as readonly string[]).includes(value);
}

export const PROGRESSION_KINDS = ['worm', 'manhattan', 'scoring-worm', 'xg-race'] as const;
export type ProgressionKind = (typeof PROGRESSION_KINDS)[number];

/** What a progression's points are plotted against. */
export const PROGRESSION_AXIS = {
  worm: 'over',
  manhattan: 'over',
  'scoring-worm': 'minute',
  'xg-race': 'minute',
} as const satisfies Record<ProgressionKind, 'over' | 'minute'>;

export const SURFACES = ['wagon-wheel', 'pitch-map', 'shot-map', 'shot-chart', 'serve-placement'] as const;
export type Surface = (typeof SURFACES)[number];

/** The zones of each playing area a placement graphic counts by, in drawing order. */
export const SURFACE_ZONES = {
  'wagon-wheel': ['fine-leg', 'square-leg', 'mid-wicket', 'long-on', 'long-off', 'cover', 'point', 'third-man'],
  'pitch-map': ['short', 'short-of-length', 'good-length', 'full', 'yorker'],
  'shot-map': ['six-yard-box', 'penalty-area', 'outside-box'],
  'shot-chart': ['restricted-area', 'paint', 'mid-range', 'corner-three', 'above-break-three'],
  'serve-placement': ['deuce-wide', 'deuce-body', 'deuce-t', 'ad-wide', 'ad-body', 'ad-t'],
} as const satisfies Record<Surface, readonly string[]>;
export type SurfaceZone = (typeof SURFACE_ZONES)[Surface][number];

export const TIMELINE_STYLES = ['steps', 'timeline'] as const;
export type TimelineStyle = (typeof TIMELINE_STYLES)[number];

export const CALLOUT_TONES = ['note', 'risk'] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

/** The tag on a graphic whose figures are assumed rather than researched. */
export const ILLUSTRATIVE_LABEL = 'Illustrative figures';

/** How an implied-chance bar is labelled: the odds' arithmetic, never a prediction. */
export const IMPLIED_CHANCE_LABEL = 'Chance implied by the odds';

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

export interface ImpliedChanceData {
  readonly market: string;
  /** Each decimal price, with the time it was seen as ISO 8601 with its UTC offset. */
  readonly selections: ReadonlyArray<{ readonly label: string; readonly odds: number; readonly seenAt: string }>;
}

export interface ProgressionData {
  readonly kind: ProgressionKind;
  readonly series: ReadonlyArray<{
    readonly name: string;
    /** `at` is the over or minute (PROGRESSION_AXIS); every kind but a manhattan is a running total. */
    readonly points: ReadonlyArray<{ readonly at: number; readonly value: number }>;
    readonly events?: ReadonlyArray<{ readonly at: number; readonly label: string }>;
  }>;
}

export interface SurfacePlacementData {
  readonly surface: Surface;
  readonly measure: string;
  readonly unit?: string;
  readonly zones: ReadonlyArray<{ readonly zone: SurfaceZone; readonly value: number; readonly detail?: string }>;
}

export type Graphic =
  | GraphicEnvelope<'key-takeaways', KeyTakeawaysData>
  | GraphicEnvelope<'stat-tiles', StatTilesData>
  | GraphicEnvelope<'bar-chart', BarChartData>
  | GraphicEnvelope<'comparison', ComparisonData>
  | GraphicEnvelope<'timeline', TimelineData>
  | GraphicEnvelope<'worked-example', WorkedExampleData>
  | GraphicEnvelope<'callout', CalloutData>
  | GraphicEnvelope<'implied-chance', ImpliedChanceData>
  | GraphicEnvelope<'progression', ProgressionData>
  | GraphicEnvelope<'surface-placement', SurfacePlacementData>;

/** A graphic is tagged ILLUSTRATIVE_LABEL when any of its figures is assumed. */
export function isIllustrative(graphic: Pick<Graphic, 'type' | 'assumptions'>): boolean {
  return graphic.type === 'worked-example' || graphic.assumptions.length > 0;
}
