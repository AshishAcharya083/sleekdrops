// The graphics a PunterGang post body may carry ([repo.post-graphics]): a fenced
// ```graphic block holding one JSON object with exactly the keys type, title,
// alt, sources, assumptions and data, which the site's graphics renderer draws.
//
// Mirrors apps/agent/src/content/graphics.ts, where every graphic type, its
// Zod schema, the data it needs and its publish checks are defined; the agent
// validates each block before it publishes. This module holds the schemas of
// the types PunterGang draws, so a block the site cannot draw truthfully is
// left out. graphic-spec.test.ts pins the same literal blocks as the agent's
// graphics.test.ts.
import { z } from 'zod';

export const GRAPHIC_FENCE = 'graphic';

export const GRAPHIC_TYPES = [
  'key-takeaways',
  'stat-tiles',
  'bar-chart',
  'comparison',
  'steps',
  'worked-example',
  'callout',
  'implied-chance-bar',
  'progression-chart',
  'surface-placement',
] as const;
export type GraphicType = (typeof GRAPHIC_TYPES)[number];

export function isGraphicType(value: unknown): value is GraphicType {
  return typeof value === 'string' && (GRAPHIC_TYPES as readonly string[]).includes(value);
}

export const PROGRESSION_KINDS = ['worm', 'manhattan', 'scoring-worm', 'xg-race'] as const;
export type ProgressionKind = (typeof PROGRESSION_KINDS)[number];

/** Each value is one of data/site.ts SITE_SPORTS, as the agent's catalogue names it. */
export const PROGRESSION_KIND_SPORTS: Readonly<Record<ProgressionKind, readonly string[]>> = {
  worm: ['Cricket'],
  manhattan: ['Cricket'],
  'scoring-worm': ['AFL', 'NRL', 'Rugby Union', 'Basketball'],
  'xg-race': ['Football'],
};

export const SURFACES = ['wagon-wheel', 'pitch-map', 'shot-map', 'shot-chart', 'serve-placement'] as const;
export type Surface = (typeof SURFACES)[number];

export const SURFACE_SPORTS: Readonly<Record<Surface, readonly string[]>> = {
  'wagon-wheel': ['Cricket'],
  'pitch-map': ['Cricket'],
  'shot-map': ['Football'],
  'shot-chart': ['Basketball'],
  'serve-placement': ['Tennis'],
};

export const CALLOUT_TONES = ['note', 'tip', 'warning'] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

/** The tag on a graphic whose figures are assumed rather than researched. */
export const ILLUSTRATIVE_LABEL = 'Illustrative figures';

/** How an implied-chance bar is labelled: the odds' arithmetic, never a prediction. */
export const IMPLIED_CHANCE_LABEL = 'Chance implied by the odds';

// ------------------------------------------------------------------ schemas

const HTML_TAG = /<\/?[a-z!][^>]*>/i;

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !HTML_TAG.test(value));

const figure = () => z.number().finite();
const amount = () => z.number().finite().nonnegative();
const unit = () => text(16);
const position = () => z.number().min(0).max(1);
const index = () => z.number().int().nonnegative();

const httpsUrl = () =>
  z.string().refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  });

const OFFSET_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const seenAt = () => z.string().refine((value) => OFFSET_TIMESTAMP.test(value) && !Number.isNaN(new Date(value).getTime()));
const timeZone = () =>
  z.string().refine((value) => {
    if (!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value)) return false;
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });
/** A decimal price as the agent's picks table quotes it: at most two places, 1.01 or more. */
const QUOTED_DECIMAL_ODDS = /^\d{1,4}(?:\.\d{1,2})?$/;
const decimalOdds = () =>
  z
    .number()
    .max(1001)
    .refine((value) => QUOTED_DECIMAL_ODDS.test(String(value)) && value >= 1.01);

const keyTakeawaysData = z.object({ points: z.array(text(200)).min(2).max(5) }).strict();

const statTilesData = z
  .object({
    tiles: z
      .array(z.object({ label: text(80), value: figure(), unit: unit().optional(), note: text(80).optional() }).strict())
      .min(1)
      .max(4),
  })
  .strict();

const barChartData = z
  .object({
    unit: unit().optional(),
    bars: z.array(z.object({ label: text(40), value: amount() }).strict()).min(2).max(10),
  })
  .strict();

const comparisonData = z
  .object({
    columns: z.tuple([text(40), text(40)]),
    rows: z.array(z.object({ label: text(40), values: z.tuple([text(60), text(60)]) }).strict()).min(1).max(8),
  })
  .strict();

const stepsData = z
  .object({
    steps: z
      .array(z.object({ label: text(60), detail: text(200).optional(), when: text(40).optional() }).strict())
      .min(2)
      .max(8),
  })
  .strict();

const workedExampleData = z
  .object({
    lines: z.array(z.object({ label: text(80), working: text(120) }).strict()).min(1).max(6),
    result: text(120),
  })
  .strict();

const calloutData = z.object({ tone: z.enum(CALLOUT_TONES), text: text(300) }).strict();

const impliedChanceBarData = z
  .object({
    seenAt: seenAt(),
    timeZone: timeZone(),
    selections: z.array(z.object({ label: text(60), decimalOdds: decimalOdds() }).strict()).min(1).max(6),
  })
  .strict();

const progressionChartData = z
  .object({
    sport: z.string(),
    kind: z.enum(PROGRESSION_KINDS),
    periodLabel: text(20),
    series: z
      .array(z.object({ label: text(40), values: z.array(amount()).min(1).max(150) }).strict())
      .min(1)
      .max(2),
    markers: z.array(z.object({ series: index(), period: index(), label: text(30) }).strict()).max(20).optional(),
  })
  .strict()
  .refine((data) => {
    const periods = data.series[0]?.values.length ?? 0;
    return (
      PROGRESSION_KIND_SPORTS[data.kind].includes(data.sport) &&
      data.series.every((series) => series.values.length === periods) &&
      (data.markers ?? []).every((marker) => marker.series < data.series.length && marker.period < periods)
    );
  });

const MAX_OUTCOMES = 6;

const surfacePlacementData = z
  .object({
    sport: z.string(),
    surface: z.enum(SURFACES),
    marks: z
      .array(z.object({ x: position(), y: position(), outcome: text(20), label: text(40).optional() }).strict())
      .min(1)
      .max(60),
  })
  .strict()
  .refine(
    (data) =>
      SURFACE_SPORTS[data.surface].includes(data.sport) && new Set(data.marks.map((mark) => mark.outcome)).size <= MAX_OUTCOMES,
  );

const graphicSourceSchema = z.object({ label: text(80), url: httpsUrl().optional() }).strict();

const graphicOf = <T extends GraphicType, D extends z.ZodTypeAny>(type: T, data: D) =>
  z
    .object({
      type: z.literal(type),
      title: text(90),
      alt: text(600),
      sources: z.array(graphicSourceSchema).min(1).max(4),
      assumptions: z.array(text(200)).max(4),
      data,
    })
    .strict();

const graphicBlockSchema = z.discriminatedUnion('type', [
  graphicOf('key-takeaways', keyTakeawaysData),
  graphicOf('stat-tiles', statTilesData),
  graphicOf('bar-chart', barChartData),
  graphicOf('comparison', comparisonData),
  graphicOf('steps', stepsData),
  graphicOf('worked-example', workedExampleData).extend({ assumptions: z.array(text(200)).min(1).max(4) }),
  graphicOf('callout', calloutData),
  graphicOf('implied-chance-bar', impliedChanceBarData),
  graphicOf('progression-chart', progressionChartData),
  graphicOf('surface-placement', surfacePlacementData),
]);

type Frozen<T> = T extends object ? { readonly [K in keyof T]: Frozen<T[K]> } : T;

export interface GraphicSource {
  label: string;
  url?: string;
}

/** A parsed graphic block, discriminated on its type. */
export type GraphicBlock = Frozen<z.infer<typeof graphicBlockSchema>>;
export type GraphicOf<T extends GraphicType> = Extract<GraphicBlock, { type: T }>;

/** The block between a ```graphic fence, or null when it is not one PunterGang can draw. Never throws. */
export function parseGraphicBlock(fenceBody: string): GraphicBlock | null {
  let value: unknown;
  try {
    value = JSON.parse(fenceBody);
  } catch {
    return null;
  }
  const parsed = graphicBlockSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Why parseGraphicBlock turns a fence body down, in words for the build log:
 * bad JSON, an unknown type or the first field outside its schema. Null when
 * the block parses.
 */
export function graphicBlockProblem(fenceBody: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(fenceBody);
  } catch {
    return 'is not valid JSON';
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'is not a JSON object';
  const type = 'type' in value ? value.type : undefined;
  if (!isGraphicType(type)) return `names an unknown type ${JSON.stringify(type ?? null)}`;
  const parsed = graphicBlockSchema.safeParse(value);
  if (parsed.success) return null;
  const [issue] = parsed.error.issues;
  const at = issue && issue.path.length > 0 ? ` at ${issue.path.join('.')}` : '';
  return `does not fit the ${type} schema${at}: ${issue?.message ?? 'invalid'}`;
}

/** A graphic is tagged ILLUSTRATIVE_LABEL when any of its figures is assumed. */
export function isIllustrative(graphic: Pick<GraphicBlock, 'type' | 'assumptions'>): boolean {
  return graphic.type === 'worked-example' || graphic.assumptions.length > 0;
}

/**
 * The numbers written in a text, as the agent's publish check reads them. A
 * digit run glued to a letter before it ("T20", "IP67") is a name, not a
 * figure. Signs are dropped: "+0.08" and "0.08" are one figure.
 */
const NUMBER_IN_TEXT = /(?<![\p{L}\d.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\d,])|(?<![\p{L}\d.,])\d+(?:\.\d+)?/gu;

export function numbersIn(textValue: string): number[] {
  return [...textValue.matchAll(NUMBER_IN_TEXT)].map((match) => Number(match[0].replaceAll(',', '')));
}
