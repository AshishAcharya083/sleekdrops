// The graphic catalogue ([repo.post-graphics]): every graphic a writer may put
// in a post body and a site may draw, and the checks a graphic passes before it
// is published.
//
// A graphic is a fenced ```graphic block holding one JSON object:
//   {"type": "bar-chart", "title": "...", "alt": "...", "sources": [...],
//    "assumptions": [...], "data": {...}}
// The model writes data, never markup: each site draws the graphic from it in
// its own style, so a body never carries HTML or SVG and every graphic stays
// on-brand. Mirrors apps/peakodds/src/lib/graphic-spec.ts and
// apps/sleekdrops/src/lib/graphic-spec.ts, which name the types each site draws;
// graphics.test.ts and each site's graphic-spec.test.ts pin the same literals.
//
// Numbers are the risk. Every figure in a graphic - its numeric fields and
// every number written in its text - must appear in the research notes or in
// the graphic's own assumptions, so a reader can tell a researched number from
// an illustrative one. Prices go further: an odds price must match a price the
// research saw at that minute, and a shop price one seen that day in that
// currency.
import { z } from 'zod';
import { complianceReport, CURRENCY_AMOUNT, isDecimalOdds, type ComplianceContext } from './compliance.js';
import { isWebUrl, parseOffsetTimestamp } from './contract.js';
import { describeIssue } from '../lib/inputIssue.js';
import type { ResearchDossier } from '../pipeline/types.js';
import { PEAKODDS_PLATFORM_ID, type PeakoddsSport } from '../platform/peakodds/index.js';
import { SLEEKDROPS_PLATFORM_ID } from '../platform/sleekdrops/index.js';

/** The info string of a graphic's code fence: ```graphic. */
export const GRAPHIC_FENCE = 'graphic';

export const GRAPHIC_PLATFORMS = [PEAKODDS_PLATFORM_ID, SLEEKDROPS_PLATFORM_ID] as const;
export type GraphicPlatform = (typeof GRAPHIC_PLATFORMS)[number];

const isIn = <T extends string>(set: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (set as readonly string[]).includes(value);

export function isGraphicPlatform(value: unknown): value is GraphicPlatform {
  return isIn(GRAPHIC_PLATFORMS, value);
}

export const GRAPHIC_TYPES = [
  // Both sites
  'key-takeaways',
  'stat-tiles',
  'bar-chart',
  'comparison',
  'timeline',
  'worked-example',
  'callout',
  // PunterGang
  'implied-chance',
  'progression',
  'surface-placement',
  // SleekDrops
  'spec-comparison',
  'score-bars',
  'value-chart',
  'pros-cons',
  'who-its-for',
  'price-snapshot',
] as const;
export type GraphicType = (typeof GRAPHIC_TYPES)[number];

export function isGraphicType(value: unknown): value is GraphicType {
  return isIn(GRAPHIC_TYPES, value);
}

/** How a game unfolded. Each kind is drawn against overs or minutes. */
export const PROGRESSION_KINDS = ['worm', 'manhattan', 'scoring-worm', 'xg-race'] as const;
export type ProgressionKind = (typeof PROGRESSION_KINDS)[number];

export function isProgressionKind(value: unknown): value is ProgressionKind {
  return isIn(PROGRESSION_KINDS, value);
}

export const PROGRESSION_AXES = ['over', 'minute'] as const;
export type ProgressionAxis = (typeof PROGRESSION_AXES)[number];

export function isProgressionAxis(value: unknown): value is ProgressionAxis {
  return isIn(PROGRESSION_AXES, value);
}

export const PROGRESSION_AXIS: Readonly<Record<ProgressionKind, ProgressionAxis>> = {
  worm: 'over',
  manhattan: 'over',
  'scoring-worm': 'minute',
  'xg-race': 'minute',
};

export const PROGRESSION_KIND_SPORTS: Readonly<Record<ProgressionKind, readonly PeakoddsSport[]>> = {
  worm: ['Cricket'],
  manhattan: ['Cricket'],
  'scoring-worm': ['AFL', 'NRL', 'Rugby Union', 'Basketball'],
  'xg-race': ['Football'],
};

/** A manhattan plots each over's runs; every other kind is a running total that never falls. */
const PER_INTERVAL_KINDS: readonly ProgressionKind[] = ['manhattan'];

/** Where things happened, on the sport's playing area. */
export const SURFACES = ['wagon-wheel', 'pitch-map', 'shot-map', 'shot-chart', 'serve-placement'] as const;
export type Surface = (typeof SURFACES)[number];

export function isSurface(value: unknown): value is Surface {
  return isIn(SURFACES, value);
}

export const SURFACE_ZONES: Readonly<Record<Surface, readonly string[]>> = {
  'wagon-wheel': ['fine-leg', 'square-leg', 'mid-wicket', 'long-on', 'long-off', 'cover', 'point', 'third-man'],
  'pitch-map': ['short', 'short-of-length', 'good-length', 'full', 'yorker'],
  'shot-map': ['six-yard-box', 'penalty-area', 'outside-box'],
  'shot-chart': ['restricted-area', 'paint', 'mid-range', 'corner-three', 'above-break-three'],
  'serve-placement': ['deuce-wide', 'deuce-body', 'deuce-t', 'ad-wide', 'ad-body', 'ad-t'],
};

export const SURFACE_SPORTS: Readonly<Record<Surface, readonly PeakoddsSport[]>> = {
  'wagon-wheel': ['Cricket'],
  'pitch-map': ['Cricket'],
  'shot-map': ['Football'],
  'shot-chart': ['Basketball'],
  'serve-placement': ['Tennis'],
};

export const TIMELINE_STYLES = ['steps', 'timeline'] as const;
export type TimelineStyle = (typeof TIMELINE_STYLES)[number];

export function isTimelineStyle(value: unknown): value is TimelineStyle {
  return isIn(TIMELINE_STYLES, value);
}

export const CALLOUT_TONES = ['note', 'risk'] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

export function isCalloutTone(value: unknown): value is CalloutTone {
  return isIn(CALLOUT_TONES, value);
}

/** SleekDrops scores are out of ten. */
export const SCORE_SCALE = 10;

/** The tag a site prints on a graphic whose figures are assumed rather than researched. */
export const ILLUSTRATIVE_LABEL = 'Illustrative figures';

/** How a site labels an implied-chance bar: the odds' arithmetic, never our prediction. */
export const IMPLIED_CHANCE_LABEL = 'Chance implied by the odds';

// ------------------------------------------------------------------ field schemas

const HTML_TAG = /<\/?[a-z!][^>]*>/i;

/** Plain text a site prints: trimmed, bounded and never HTML. */
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !HTML_TAG.test(value), { message: 'must be plain text, not HTML' });

const figure = () => z.number().finite();
const amount = () => z.number().finite().nonnegative();
const unit = () => text(16);

const seenOn = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be the day the price was seen, as YYYY-MM-DD');
const currency = () => z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 currency code such as AUD');
const price = () => z.number().finite().positive();
const decimalOdds = () =>
  z.number().refine((value) => isDecimalOdds(String(value)), { message: 'must be a decimal price such as 1.85' });
const seenAt = () =>
  z.string().refine((value) => parseOffsetTimestamp(value) !== null, {
    message: 'must be the time the price was seen with its UTC offset, such as 2026-10-03T14:00:00+10:00',
  });
const score = () =>
  z
    .number()
    .min(0)
    .max(SCORE_SCALE)
    .refine((value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9, { message: 'must have at most one decimal place' });

/** A comparison cell: a figure, or a word or short phrase. */
const cell = () => z.union([figure(), text(40)]);

const reviewedOnce = (items: ReadonlyArray<{ reviewed?: boolean }>, ctx: z.RefinementCtx, key: string): void => {
  if (items.filter((item) => item.reviewed).length > 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'may mark only one item as the one reviewed' });
  }
};

/** Prices are only meaningful with the currency they are in and the day they were seen. */
const pricesDated = (
  data: { currency?: string; seenOn?: string },
  prices: ReadonlyArray<number | undefined>,
  ctx: z.RefinementCtx,
): void => {
  if (!prices.some((value) => value !== undefined)) return;
  if (data.currency === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['currency'], message: 'is required when a price is shown' });
  }
  if (data.seenOn === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['seenOn'], message: 'is required when a price is shown' });
  }
};

// ------------------------------------------------------------------ data schemas

const keyTakeawaysData = z.object({ items: z.array(text(200)).min(2).max(5) });

const statTilesData = z.object({
  tiles: z
    .array(
      z.object({
        value: figure(),
        unit: unit().optional(),
        label: text(80),
        note: text(80).optional(),
        approximate: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(4),
});

const barChartData = z.object({
  measure: text(60),
  unit: unit().optional(),
  bars: z
    .array(
      z.object({
        label: text(40),
        value: amount(),
        note: text(40).optional(),
        highlight: z.boolean().optional(),
      }),
    )
    .min(2)
    .max(10),
});

const comparisonData = z
  .object({
    subjects: z.array(text(40)).min(2).max(3),
    rows: z.array(z.object({ label: text(40), values: z.array(cell()) })).min(1).max(8),
  })
  .superRefine((data, ctx) => {
    data.rows.forEach((row, index) => {
      if (row.values.length !== data.subjects.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rows', index, 'values'],
          message: `must hold one value for each of the ${data.subjects.length} subjects`,
        });
      }
    });
  });

const timelineData = z.object({
  style: z.enum(TIMELINE_STYLES),
  steps: z
    .array(z.object({ label: text(60), when: text(40).optional(), detail: text(200).optional() }))
    .min(2)
    .max(8),
});

const workedExampleData = z.object({
  inputs: z.array(z.object({ label: text(80), value: figure(), unit: unit().optional() })).min(1).max(4),
  /** The arithmetic, in a reader's notation: "0.10 × (70 ÷ 90) = 0.078". */
  working: text(120),
  resultLabel: text(80),
  result: figure(),
  resultUnit: unit().optional(),
});

const calloutData = z.object({
  tone: z.enum(CALLOUT_TONES),
  points: z.array(text(200)).min(1).max(4),
});

const impliedChanceData = z.object({
  market: text(60),
  selections: z
    .array(z.object({ label: text(60), odds: decimalOdds(), seenAt: seenAt() }))
    .min(1)
    .max(6),
});

const progressionPosition = () => z.number().int().min(0).max(150);

const progressionData = z
  .object({
    kind: z.enum(PROGRESSION_KINDS),
    series: z
      .array(
        z.object({
          name: text(40),
          points: z.array(z.object({ at: progressionPosition(), value: amount() })).min(2).max(150),
          events: z.array(z.object({ at: progressionPosition(), label: text(30) })).max(12).optional(),
        }),
      )
      .min(1)
      .max(2),
  })
  .superRefine((data, ctx) => {
    const runningTotal = !PER_INTERVAL_KINDS.includes(data.kind);
    data.series.forEach((series, s) => {
      series.points.forEach((point, p) => {
        const previous = series.points[p - 1];
        if (!previous) return;
        if (point.at <= previous.at) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['series', s, 'points', p, 'at'],
            message: `must come after the previous point's ${PROGRESSION_AXIS[data.kind]}`,
          });
        }
        if (runningTotal && point.value < previous.value) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['series', s, 'points', p, 'value'],
            message: `is a running total in a ${data.kind}, so it never falls`,
          });
        }
      });
    });
  });

const surfacePlacementData = z
  .object({
    surface: z.enum(SURFACES),
    measure: text(60),
    unit: unit().optional(),
    zones: z
      .array(z.object({ zone: z.string(), value: amount(), detail: text(40).optional() }))
      .min(1)
      .max(8),
  })
  .superRefine((data, ctx) => {
    const zones = SURFACE_ZONES[data.surface];
    const seen = new Set<string>();
    data.zones.forEach((entry, index) => {
      if (!zones.includes(entry.zone)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['zones', index, 'zone'],
          message: `must be one of the ${data.surface} zones: ${zones.join(', ')}`,
        });
      } else if (seen.has(entry.zone)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['zones', index, 'zone'], message: 'appears twice' });
      }
      seen.add(entry.zone);
    });
  });

const specComparisonData = z
  .object({
    products: z
      .array(z.object({ name: text(60), reviewed: z.boolean().optional(), price: price().optional() }))
      .min(2)
      .max(4),
    rows: z
      .array(
        z.object({
          label: text(40),
          unit: unit().optional(),
          values: z.array(cell()),
          best: z.array(z.number().int().nonnegative()).max(4).optional(),
        }),
      )
      .min(1)
      .max(10),
    currency: currency().optional(),
    seenOn: seenOn().optional(),
  })
  .superRefine((data, ctx) => {
    reviewedOnce(data.products, ctx, 'products');
    pricesDated(data, data.products.map((product) => product.price), ctx);
    data.rows.forEach((row, index) => {
      if (row.values.length !== data.products.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rows', index, 'values'],
          message: `must hold one value for each of the ${data.products.length} products`,
        });
      }
      if (row.best?.some((column) => column >= data.products.length)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rows', index, 'best'],
          message: `must name products by their position, from 0 to ${data.products.length - 1}`,
        });
      }
    });
  });

const scoreBarsData = z.object({
  scores: z.array(z.object({ label: text(40), score: score() })).min(2).max(8),
  overall: score().optional(),
});

const valueChartData = z
  .object({
    currency: currency(),
    seenOn: seenOn(),
    /** The spec plotted against price: "Battery life", "h". */
    axis: z.object({ label: text(40), unit: unit() }),
    points: z
      .array(z.object({ name: text(60), price: price(), value: amount(), reviewed: z.boolean().optional() }))
      .min(3)
      .max(8),
  })
  .superRefine((data, ctx) => reviewedOnce(data.points, ctx, 'points'));

const prosConsData = z.object({
  pros: z.array(text(120)).min(1).max(6),
  cons: z.array(text(120)).min(1).max(6),
});

const whoItsForData = z
  .object({
    profiles: z
      .array(z.object({ heading: text(60), text: text(200), price: price().optional() }))
      .min(2)
      .max(4),
    currency: currency().optional(),
    seenOn: seenOn().optional(),
  })
  .superRefine((data, ctx) => pricesDated(data, data.profiles.map((profile) => profile.price), ctx));

const priceSnapshotData = z.object({
  currency: currency(),
  seenOn: seenOn(),
  prices: z
    .array(z.object({ product: text(60), retailer: text(40), price: price(), was: price().optional() }))
    .min(1)
    .max(6),
});

// ------------------------------------------------------------------ the catalogue

export interface GraphicTypeSpec {
  /** What the graphic shows and the data it needs, in the words a writer is given. */
  readonly description: string;
  readonly platforms: readonly GraphicPlatform[];
  /** The PunterGang sports it fits; null when it fits any article. */
  readonly sports: readonly PeakoddsSport[] | null;
  readonly data: z.ZodTypeAny;
}

const BOTH: readonly GraphicPlatform[] = GRAPHIC_PLATFORMS;
const PUNTERGANG: readonly GraphicPlatform[] = [PEAKODDS_PLATFORM_ID];
const SLEEKDROPS: readonly GraphicPlatform[] = [SLEEKDROPS_PLATFORM_ID];

const sportsOf = (bySport: Readonly<Record<string, readonly PeakoddsSport[]>>): PeakoddsSport[] => [
  ...new Set(Object.values(bySport).flat()),
];

export const GRAPHIC_CATALOGUE = {
  'key-takeaways': {
    description: 'The article\'s opening "Key takeaways" box: two to five short sentences a reader can stop after.',
    platforms: BOTH,
    sports: null,
    data: keyTakeawaysData,
  },
  'stat-tiles': {
    description: 'One to four headline figures, each a number with its unit, what it counts and an optional one-line note.',
    platforms: BOTH,
    sports: null,
    data: statTilesData,
  },
  'bar-chart': {
    description: 'Two to ten labelled amounts of one measure in one unit, drawn as bars from zero; one bar may be highlighted.',
    platforms: BOTH,
    sports: null,
    data: barChartData,
  },
  comparison: {
    description: 'Two or three subjects side by side: up to eight rows, each a label and one figure or short phrase per subject.',
    platforms: BOTH,
    sports: null,
    data: comparisonData,
  },
  timeline: {
    description: 'Two to eight steps in order, or dated events on a timeline, each with a label and an optional time and detail.',
    platforms: BOTH,
    sports: null,
    data: timelineData,
  },
  'worked-example': {
    description:
      `A made-up calculation a reader can follow: one to four assumed inputs, the arithmetic and its result. ` +
      `It is always labelled "${ILLUSTRATIVE_LABEL}", and each input comes from the research or is stated in the assumptions.`,
    platforms: BOTH,
    sports: null,
    data: workedExampleData,
  },
  callout: {
    description: 'A boxed note or "what could go wrong" list of one to four short points.',
    platforms: BOTH,
    sports: null,
    data: calloutData,
  },
  'implied-chance': {
    description:
      `The chance each selection's decimal odds imply, drawn on a 0-100% bar and labelled "${IMPLIED_CHANCE_LABEL}", ` +
      'never as a prediction. Needs one to six selections, each with the decimal price and the time it was seen with its UTC offset, from the research.',
    platforms: PUNTERGANG,
    sports: null,
    data: impliedChanceData,
  },
  progression: {
    description:
      'How a game unfolded, for one or two teams: a cricket worm (runs by over) or manhattan (runs in each over), ' +
      'a scoring worm (score by minute) for AFL, NRL, rugby union or basketball, or an expected-goals race (xG by minute) for football. ' +
      'Needs the published figure at each over or minute, and optional markers such as wickets or goals.',
    platforms: PUNTERGANG,
    sports: sportsOf(PROGRESSION_KIND_SPORTS),
    data: progressionData,
  },
  'surface-placement': {
    description:
      'Where things happened, by zone of the playing area: a cricket wagon wheel (runs by fielding region) or pitch map ' +
      '(balls by length), a football shot map, a basketball shot chart or tennis serve placement. ' +
      'Needs a published figure for each zone; never invent positions.',
    platforms: PUNTERGANG,
    sports: sportsOf(SURFACE_SPORTS),
    data: surfacePlacementData,
  },
  'spec-comparison': {
    description:
      'Two to four products side by side: up to ten spec rows with a value per product and the best marked, ' +
      'and optionally each price with its currency and the day it was seen.',
    platforms: SLEEKDROPS,
    sports: null,
    data: specComparisonData,
  },
  'score-bars': {
    description: `SleekDrops' own scores out of ${SCORE_SCALE} for one product: two to eight criteria and an optional overall score. Never another site's scores.`,
    platforms: SLEEKDROPS,
    sports: null,
    data: scoreBarsData,
  },
  'value-chart': {
    description:
      'Price against one key spec for three to eight products, each price with its currency and the day it was seen; the reviewed product may be marked.',
    platforms: SLEEKDROPS,
    sports: null,
    data: valueChartData,
  },
  'pros-cons': {
    description: 'What the product does well and where it falls short: one to six short points each.',
    platforms: SLEEKDROPS,
    sports: null,
    data: prosConsData,
  },
  'who-its-for': {
    description:
      'Two to four kinds of buyer and the product that suits each, with an optional price in a stated currency on a stated day.',
    platforms: SLEEKDROPS,
    sports: null,
    data: whoItsForData,
  },
  'price-snapshot': {
    description: 'One to six prices seen at named retailers on one day, in one currency, with an optional earlier price.',
    platforms: SLEEKDROPS,
    sports: null,
    data: priceSnapshotData,
  },
} as const satisfies Record<GraphicType, GraphicTypeSpec>;

const graphicSourceSchema = z.object({
  name: text(80),
  url: z.string().refine(isWebUrl, { message: 'must be an http(s) URL' }).optional(),
});

const envelopeSchema = z.object({
  type: z.enum(GRAPHIC_TYPES),
  title: text(90),
  /** The graphic as text, for screen readers and anyone the drawing fails. */
  alt: text(600),
  sources: z.array(graphicSourceSchema).max(4),
  /** Each figure not taken from the research, stated as the assumption it is. */
  assumptions: z.array(text(200)).max(4),
  data: z.unknown(),
});

type GraphicEnvelope = Omit<z.infer<typeof envelopeSchema>, 'type' | 'data'>;
type GraphicData = { [T in GraphicType]: z.infer<(typeof GRAPHIC_CATALOGUE)[T]['data']> };
export type Graphic = { [T in GraphicType]: GraphicEnvelope & { type: T; data: GraphicData[T] } }[GraphicType];

export type GraphicParse = { ok: true; graphic: Graphic } | { ok: false; problems: string[] };

/** A graphic block's parsed JSON checked against the catalogue; each problem names its field. */
export function parseGraphic(value: unknown): GraphicParse {
  const envelope = envelopeSchema.safeParse(value);
  if (!envelope.success) return { ok: false, problems: envelope.error.issues.map((issue) => describeIssue('', issue)) };
  const data = GRAPHIC_CATALOGUE[envelope.data.type].data.safeParse(envelope.data.data);
  if (!data.success) return { ok: false, problems: data.error.issues.map((issue) => describeIssue('data', issue)) };
  return { ok: true, graphic: { ...envelope.data, data: data.data } as Graphic };
}

/** A site tags a graphic as illustrative when any of its figures is assumed. */
export function isIllustrative(graphic: Pick<Graphic, 'type' | 'assumptions'>): boolean {
  return graphic.type === 'worked-example' || graphic.assumptions.length > 0;
}

/** Every type a platform's site draws, whatever the article is about. */
export function graphicTypesOn(platform: GraphicPlatform): GraphicType[] {
  return GRAPHIC_TYPES.filter((type) => GRAPHIC_CATALOGUE[type].platforms.includes(platform));
}

/** The types a writer may choose for an article on this platform, about this sport on PunterGang. */
export function graphicTypesFor(platform: GraphicPlatform, sport: string | null = null): GraphicType[] {
  return graphicTypesOn(platform).filter((type) => fitsSport(GRAPHIC_CATALOGUE[type].sports, sport));
}

function fitsSport(sports: readonly string[] | null, sport: string | null): boolean {
  return sports === null || (sport !== null && sports.includes(sport));
}

// ------------------------------------------------------------------ blocks in a body

export interface GraphicBlock {
  /** The 1-based line of the opening fence. */
  line: number;
  /** Opened by a bare ```graphic line at the start of a line, the only form a site draws. */
  canonical: boolean;
  /** The JSON between the fences; null when the block is never closed. */
  json: string | null;
}

const CANONICAL_FENCE = new RegExp(`^\`\`\`${GRAPHIC_FENCE}[ \\t]*$`);
/**
 * Any line a markdown processor could open a graphic code block with: ``` or
 * ~~~, indented, quoted or in a list item. Each one is checked, so a graphic
 * can never reach a site in a form this module did not see.
 */
const ANY_GRAPHIC_FENCE = new RegExp(`^[ \\t>]*(?:(?:[-*+]|\\d{1,9}[.)])[ \\t]+)?(\`{3,}|~{3,})[ \\t]*${GRAPHIC_FENCE}(?![^ \\t])`);
const CLOSING_FENCE = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;

/** Every graphic block in a markdown body, in order. */
export function graphicBlocks(body: string): GraphicBlock[] {
  const lines = body.split(/\r?\n/);
  const blocks: GraphicBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const opening = ANY_GRAPHIC_FENCE.exec(lines[i])?.[1];
    if (opening === undefined) continue;
    const closes = (line: string): boolean => {
      const fence = CLOSING_FENCE.exec(line)?.[1];
      return fence !== undefined && fence[0] === opening[0] && fence.length >= opening.length;
    };
    const canonical = CANONICAL_FENCE.test(lines[i]);
    const close = lines.findIndex((line, j) => j > i && closes(line));
    if (close === -1) {
      blocks.push({ line: i + 1, canonical, json: null });
      break;
    }
    blocks.push({ line: i + 1, canonical, json: lines.slice(i + 1, close).join('\n') });
    i = close;
  }
  return blocks;
}

// ------------------------------------------------------------------ the publish check

/** The parts of a research dossier a graphic's figures are checked against. */
export type GraphicEvidence = Pick<
  ResearchDossier,
  | 'summary'
  | 'facts'
  | 'products'
  | 'failureModes'
  | 'whoShouldNotBuy'
  | 'ownerComplaints'
  | 'priceObservations'
  | 'testedClaims'
  | 'claims'
  | 'competitorNotes'
>;

export interface GraphicCheckContext {
  platform: GraphicPlatform;
  /** The article's sport on PunterGang (its category); null elsewhere. */
  sport: string | null;
  evidence: GraphicEvidence;
  compliance: ComplianceContext;
  /** SleekDrops' own scores for this article: the only figures score bars may show. */
  ownScores?: readonly number[];
  /** The clock a seen-at time is judged against. */
  now?: Date;
}

/**
 * Everything that stops this body's graphics being published, as sentences
 * an operator or a model can act on; empty when every graphic passes.
 */
export function graphicProblems(body: string, ctx: GraphicCheckContext): string[] {
  return graphicBlocks(body).flatMap((block, index) => {
    const label = `graphic ${index + 1} (line ${block.line})`;
    return blockProblems(block, ctx).map((problem) => `${label}: ${problem}`);
  });
}

function blockProblems(block: GraphicBlock, ctx: GraphicCheckContext): string[] {
  if (!block.canonical) return ['must open with a line of exactly ```graphic, outside any list or quote'];
  if (block.json === null) return ['has no closing ``` fence'];
  let value: unknown;
  try {
    value = JSON.parse(block.json);
  } catch (err) {
    return [`is not valid JSON: ${err instanceof SyntaxError ? err.message : String(err)}`];
  }
  const parsed = parseGraphic(value);
  if (!parsed.ok) return parsed.problems;
  const { graphic } = parsed;
  const fit = fitProblems(graphic, ctx);
  if (fit.length > 0) return fit;
  return [...figureProblems(graphic, ctx), ...wordingProblems(graphic, ctx)];
}

function fitProblems(graphic: Graphic, ctx: GraphicCheckContext): string[] {
  const spec: GraphicTypeSpec = GRAPHIC_CATALOGUE[graphic.type];
  const platformName = ctx.compliance.platform.name;
  if (!spec.platforms.includes(ctx.platform)) return [`${graphic.type} is not drawn on ${platformName}`];
  const sportsFor =
    graphic.type === 'progression'
      ? { what: `a ${graphic.data.kind}`, sports: PROGRESSION_KIND_SPORTS[graphic.data.kind] }
      : graphic.type === 'surface-placement'
        ? { what: `a ${graphic.data.surface}`, sports: SURFACE_SPORTS[graphic.data.surface] }
        : { what: graphic.type, sports: spec.sports };
  if (fitsSport(sportsFor.sports, ctx.sport)) return [];
  return [`${sportsFor.what} fits only ${sportsFor.sports?.join(', ')}, not ${ctx.sport ?? 'an article with no sport'}`];
}

/**
 * What a field's numbers or words mean, by the field's name. Every data schema
 * above names its fields so: a field not listed here holds a figure when it is
 * a number and printed text when it is a string.
 */
type FieldRole = 'position' | 'odds' | 'price' | 'score' | 'derived' | 'code';

const FIELD_ROLES: Readonly<Record<string, FieldRole>> = {
  at: 'position',
  best: 'position',
  odds: 'odds',
  price: 'price',
  was: 'price',
  score: 'score',
  overall: 'score',
  result: 'derived',
  working: 'derived',
  kind: 'code',
  surface: 'code',
  zone: 'code',
  tone: 'code',
  style: 'code',
  currency: 'code',
  seenOn: 'code',
  seenAt: 'code',
};

interface Field {
  path: string;
  role: FieldRole | null;
  value: string | number;
  /** The object the field sits in, for a price's seen-at time. */
  parent: Readonly<Record<string, unknown>>;
}

function fieldsOf(value: unknown, path: string, role: FieldRole | null, parent: Record<string, unknown>): Field[] {
  if (typeof value === 'number' || typeof value === 'string') return [{ path, role, value, parent }];
  if (Array.isArray(value)) return value.flatMap((item, index) => fieldsOf(item, `${path}.${index}`, role, parent));
  if (value === null || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  return Object.entries(record).flatMap(([key, child]) => fieldsOf(child, `${path}.${key}`, FIELD_ROLES[key] ?? role, record));
}

interface PrintedText {
  path: string;
  text: string;
  /** Arithmetic over figures checked elsewhere, so its own numbers are not checked again. */
  derived: boolean;
}

/** The text a graphic prints: its title, its text version and the words in its data. */
function printedText(graphic: Graphic): PrintedText[] {
  const data = fieldsOf(graphic.data, 'data', null, {}).filter(
    (field): field is Field & { value: string } =>
      (field.role === null || field.role === 'derived') && typeof field.value === 'string',
  );
  return [
    { path: 'title', text: graphic.title, derived: false },
    { path: 'alt', text: graphic.alt, derived: false },
    ...data.map((field) => ({ path: field.path, text: field.value, derived: field.role === 'derived' })),
  ];
}

/**
 * The numbers written in a text. A digit run glued to a letter before it
 * ("T20", "IP67", "S24") is a name, not a figure; one with a unit after it
 * ("20h", "640g") is a figure. Signs are dropped: "+0.08" and "0.08" are one figure.
 */
const NUMBER_IN_TEXT = /(?<![\p{L}\d.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\d,])|(?<![\p{L}\d.,])\d+(?:\.\d+)?/gu;

export function numbersIn(textValue: string): number[] {
  return [...textValue.matchAll(NUMBER_IN_TEXT)].map((match) => Number(match[0].replaceAll(',', '')));
}

/** The research text a figure may come from. Prices are matched on their own, never from here. */
function researchText(evidence: GraphicEvidence): string[] {
  return [
    evidence.summary,
    evidence.competitorNotes,
    ...evidence.facts.map((fact) => fact.fact),
    ...evidence.products.flatMap((product) => [product.name, product.approxPrice, product.notes]),
    ...evidence.failureModes.flatMap((mode) => [mode.failure, mode.timeframe]),
    ...evidence.whoShouldNotBuy.flatMap((exclusion) => [exclusion.audience, exclusion.reason]),
    ...evidence.ownerComplaints.flatMap((complaint) => [complaint.complaint, complaint.denominator ?? '']),
    ...evidence.testedClaims.map((claim) => claim.claim),
    ...(evidence.claims ?? []).flatMap((claim) => [
      claim.metric,
      claim.claimedValue ?? '',
      claim.claimedConditions ?? '',
      claim.measuredValue ?? '',
      claim.conditions ?? '',
    ]),
  ];
}

function researchUrls(evidence: GraphicEvidence): Set<string> {
  return new Set(
    [
      ...evidence.facts.map((fact) => fact.sourceUrl),
      ...evidence.failureModes.map((mode) => mode.sourceUrl),
      ...evidence.whoShouldNotBuy.map((exclusion) => exclusion.sourceUrl),
      ...evidence.ownerComplaints.map((complaint) => complaint.sourceUrl),
      ...evidence.priceObservations.map((observation) => observation.sourceUrl),
      ...evidence.testedClaims.map((claim) => claim.sourceUrl),
      ...(evidence.claims ?? []).flatMap((claim) => [claim.claimedSourceUrl, claim.measuredSourceUrl]),
    ].filter((url): url is string => typeof url === 'string' && url !== ''),
  );
}

/**
 * Whether a platform's graphic text may quote money only as the graphic's own
 * dated prices. SleekDrops prices are shop prices that go stale by the day;
 * PunterGang's are odds, timed in their own fields, and its money wording is
 * held by the compliance rules instead.
 */
const PRICES_ONLY_IN_PRICE_FIELDS: Readonly<Record<GraphicPlatform, boolean>> = {
  [PEAKODDS_PLATFORM_ID]: false,
  [SLEEKDROPS_PLATFORM_ID]: true,
};

/** Allowance for a clock that runs a little ahead of the source that stamped the price. */
const FUTURE_TOLERANCE_MS = 10 * 60_000;

/** "2026-10-03T14:05:00+10:00" as the numbers a reader sees: 2026, 10, 3, 14, 5, ... and 2 for 2pm. */
function dateTimeParts(value: string): number[] {
  const parts = (value.match(/\d+/g) ?? []).map(Number);
  const hour = parts[3];
  return hour === undefined ? parts : [...parts, hour % 12 || 12];
}

const sameMinute = (a: Date, b: Date): boolean => Math.floor(a.getTime() / 60_000) === Math.floor(b.getTime() / 60_000);

function figureProblems(graphic: Graphic, ctx: GraphicCheckContext): string[] {
  const researched = new Set(researchText(ctx.evidence).flatMap(numbersIn));
  const assumed = new Set(graphic.assumptions.flatMap(numbersIn));
  const ownScores = new Set(ctx.ownScores ?? []);
  const now = ctx.now ?? new Date();
  const data: Record<string, unknown> = graphic.data;
  const fields = fieldsOf(graphic.data, 'data', null, {});
  // Text may repeat the graphic's own prices, scores and the day or time its prices were
  // seen, which are checked on their own below.
  const checkedOnTheirOwn = new Set(
    fields.flatMap((field) => {
      if (typeof field.value === 'number') return field.role !== null && field.role !== 'position' ? [field.value] : [];
      return /\.seen(?:On|At)$/.test(field.path) ? dateTimeParts(field.value) : [];
    }),
  );
  const problems: string[] = [];
  // Set by a drawn figure, odds or price taken from the research, which must then cite it.
  let fromResearch = false;

  const groundedBy = (value: number): 'assumption' | 'research' | null => {
    if (assumed.has(value) || ownScores.has(value)) return 'assumption';
    return researched.has(value) ? 'research' : null;
  };

  for (const field of fields) {
    if (typeof field.value !== 'number') continue;
    const { path, value } = field;
    if (field.role === null) {
      const grounding = groundedBy(value);
      if (grounding === 'research') fromResearch = true;
      if (grounding === null) problems.push(`${path} ${value} is not in the research notes or the graphic's assumptions`);
    } else if (field.role === 'odds') {
      const seen = parseOffsetTimestamp(field.parent.seenAt);
      if (seen && seen.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
        problems.push(`${path} ${value} was seen in the future, at ${String(field.parent.seenAt)}`);
        continue;
      }
      const matched = ctx.evidence.priceObservations.some((observation) => {
        const at = parseOffsetTimestamp(observation.observedAt);
        return observation.value === value && seen !== null && at !== null && sameMinute(at, seen);
      });
      if (matched) fromResearch = true;
      else problems.push(`${path} ${value} has no matching price and observation time in the research`);
    } else if (field.role === 'price') {
      const matched = ctx.evidence.priceObservations.some(
        (observation) =>
          observation.value === value && observation.currency === data.currency && observation.dateChecked === data.seenOn,
      );
      if (matched) fromResearch = true;
      else problems.push(`${path} ${String(data.currency)} ${value} has no price seen on ${String(data.seenOn)} in the research`);
    } else if (field.role === 'score' && !ownScores.has(value)) {
      problems.push(`${path} ${value} is not one of SleekDrops' own scores for this article`);
    }
  }

  for (const { path, text: printed } of printedText(graphic).filter((entry) => !entry.derived)) {
    for (const value of new Set(numbersIn(printed))) {
      if (!checkedOnTheirOwn.has(value) && groundedBy(value) === null) {
        problems.push(`${path} quotes ${value}, which is not in the research notes or the graphic's assumptions`);
      }
    }
  }

  problems.push(...sourceProblems(graphic, ctx.evidence, fromResearch));
  return problems;
}

function sourceProblems(graphic: Graphic, evidence: GraphicEvidence, fromResearch: boolean): string[] {
  const known = researchUrls(evidence);
  const cited = graphic.sources.flatMap((source) => (source.url ? [source.url] : []));
  const problems = cited
    .filter((url) => !known.has(url))
    .map((url) => `cites ${url}, which is not one of the research's sources`);
  if (fromResearch && !cited.some((url) => known.has(url))) {
    problems.push("takes figures from the research but cites none of the research's sources by URL");
  }
  return problems;
}

function wordingProblems(graphic: Graphic, ctx: GraphicCheckContext): string[] {
  const printed = printedText(graphic);
  const problems: string[] = [];
  if (PRICES_ONLY_IN_PRICE_FIELDS[ctx.platform]) {
    // Text may restate the graphic's own prices, which carry their currency and day.
    const ownPrices = new Set(
      fieldsOf(graphic.data, 'data', null, {}).flatMap((field) =>
        field.role === 'price' && typeof field.value === 'number' ? [field.value] : [],
      ),
    );
    for (const { path, text: words } of printed) {
      const amounts = [...words.matchAll(CURRENCY_AMOUNT)]
        .map((match) => match[0].trim())
        .filter((amount) => !numbersIn(amount).every((value) => ownPrices.has(value)))
        .map((amount) => `"${amount}"`);
      if (amounts.length > 0) {
        problems.push(`${path} quotes a price in text (${amounts.join(', ')}) - put it in a price field with its currency and the day it was seen`);
      }
    }
  }
  const checked = [
    ...printed.map((entry) => entry.text),
    ...graphic.assumptions,
    ...graphic.sources.map((source) => source.name),
  ].join('\n\n');
  const sourceUrls = graphic.sources.flatMap((source) => (source.url ? [source.url] : []));
  problems.push(...complianceReport(checked, ctx.compliance, { sourceUrls }).map((problem) => problem.message));
  return problems;
}
