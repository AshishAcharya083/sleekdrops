// The graphics a SleekDrops post body may carry ([repo.post-graphics]): a fenced
// ```graphic block holding one JSON object with exactly the keys type, title,
// alt, sources, assumptions and data, which the site's graphics renderer draws.
//
// Mirrors apps/agent/src/content/graphics.ts, where every graphic type, its
// Zod schema, the data it needs and its publish checks are defined; the agent
// validates each block before it publishes. This module holds the schemas of
// the types SleekDrops draws, so a block the site cannot draw truthfully is
// left out. graphic-spec.test.ts pins the same literal blocks as the agent's
// graphics.test.ts.
import { z } from 'zod';
import { isCheckDay } from './trust.ts';

export const GRAPHIC_FENCE = 'graphic';

export const GRAPHIC_TYPES = [
  'key-takeaways',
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

/** SleekDrops scores are out of five, as its reviews give them (lib/trust.ts formatScore). */
export const SCORE_SCALE = 5;

/** The tag on a graphic whose figures are assumed rather than researched. */
export const ILLUSTRATIVE_LABEL = 'Illustrative figures';

// ------------------------------------------------------------------ schemas

const HTML_TAG = /<\/?[a-z!][^>]*>/i;

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !HTML_TAG.test(value));

const httpsUrl = () =>
  z.string().refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  });

const date = () => z.string().refine(isCheckDay);
const currency = () => z.string().regex(/^[A-Z]{3}$/);
const price = () => z.number().finite().positive();
const score = () =>
  z
    .number()
    .min(0)
    .max(SCORE_SCALE)
    .refine((value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9);

const keyTakeawaysData = z.object({ points: z.array(text(200)).min(2).max(5) }).strict();

const specComparisonData = z
  .object({
    products: z.array(text(60)).min(2).max(4),
    rows: z.array(z.object({ label: text(40), values: z.array(text(60)) }).strict()).min(1).max(10),
  })
  .strict()
  .refine((data) => data.rows.every((row) => row.values.length === data.products.length));

const scoreBarsData = z
  .object({
    product: text(60),
    scores: z.array(z.object({ label: text(40), score: score() }).strict()).min(2).max(8),
  })
  .strict();

const valueChartData = z
  .object({
    date: date(),
    currency: currency(),
    items: z.array(z.object({ product: text(60), price: price(), score: score() }).strict()).min(3).max(8),
  })
  .strict();

const prosConsData = z
  .object({ pros: z.array(text(120)).min(1).max(6), cons: z.array(text(120)).min(1).max(6) })
  .strict();

const whoItsForData = z
  .object({ goodFor: z.array(text(120)).min(1).max(5), notFor: z.array(text(120)).min(1).max(5) })
  .strict();

const priceSnapshotData = z
  .object({
    date: date(),
    currency: currency(),
    prices: z.array(z.object({ retailer: text(40), price: price(), note: text(80).optional() }).strict()).min(1).max(6),
  })
  .strict();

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
  graphicOf('spec-comparison', specComparisonData),
  graphicOf('score-bars', scoreBarsData),
  graphicOf('value-chart', valueChartData),
  graphicOf('pros-cons', prosConsData),
  graphicOf('who-its-for', whoItsForData),
  graphicOf('price-snapshot', priceSnapshotData),
]);

type Frozen<T> = T extends object ? { readonly [K in keyof T]: Frozen<T[K]> } : T;

export interface GraphicSource {
  label: string;
  url?: string;
}

/** A parsed graphic block, discriminated on its type. */
export type GraphicBlock = Frozen<z.infer<typeof graphicBlockSchema>>;
export type GraphicOf<T extends GraphicType> = Extract<GraphicBlock, { type: T }>;

/** The block between a ```graphic fence, or null when it is not one SleekDrops can draw. Never throws. */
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

/** Why parseGraphicBlock turns a fence body down, in words the pipeline can act on, or null when it accepts it. */
export function graphicBlockProblem(fenceBody: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(fenceBody);
  } catch {
    return 'it is not valid JSON';
  }
  const type = typeof value === 'object' && value !== null && 'type' in value ? value.type : undefined;
  if (!isGraphicType(type)) return `this site does not draw a graphic of type ${JSON.stringify(type ?? null)}`;
  return graphicBlockSchema.safeParse(value).success ? null : `it does not match the ${type} schema`;
}

/** A graphic is tagged ILLUSTRATIVE_LABEL when any of its figures is assumed. */
export function isIllustrative(graphic: Pick<GraphicBlock, 'assumptions'>): boolean {
  return graphic.assumptions.length > 0;
}
