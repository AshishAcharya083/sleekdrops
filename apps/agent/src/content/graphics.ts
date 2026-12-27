// The graphic catalogue ([repo.post-graphics]): every graphic a writer may put
// in a post body and a site may draw, and the checks a graphic passes before it
// is published.
//
// A graphic is a fenced ```graphic block holding one JSON object with exactly
// these keys:
//   {"type": "bar-chart", "title": "...", "alt": "...", "sources": [...],
//    "assumptions": [...], "data": {...}}
// The model writes data, never markup: each site draws the graphic from it in
// its own style, so a body never carries HTML or SVG and every graphic stays
// on-brand. Mirrors apps/peakodds/src/lib/graphic-spec.ts and
// apps/sleekdrops/src/lib/graphic-spec.ts, which hold the schemas of the types
// each site draws; graphics.test.ts and each site's graphic-spec.test.ts pin
// the same literal blocks.
//
// Numbers are the risk. Every figure in a graphic - its numeric fields and
// every number written in its text - must appear in the research notes or in
// the graphic's own assumptions, so a reader can tell a researched number from
// an illustrative one. Prices go further: an odds price must match a price the
// research saw at that minute, and a shop price one seen that day in that
// currency.
import { z } from 'zod';
import {
  complianceReport,
  CURRENCY_AMOUNT,
  FUTURE_TOLERANCE_MS,
  isDecimalOdds,
  researchSawOddsAt,
  type ComplianceContext,
} from './compliance.js';
import { parseOffsetTimestamp, RAW_MERCHANT } from './contract.js';
import { KEY_TAKEAWAYS } from './readability.js';
import { isCalendarDay } from '../lib/calendarDate.js';
import { describeIssue } from '../lib/inputIssue.js';
import { type FieldValues, shapeOf } from '../llm/replyShape.js';
import type { ResearchDossier } from '../pipeline/types.js';
import { PEAKODDS_PLATFORM_ID, PEAKODDS_SPORTS, type PeakoddsSport } from '../platform/peakodds/index.js';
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

/** How a game unfolded. */
export const PROGRESSION_KINDS = ['worm', 'manhattan', 'scoring-worm', 'xg-race'] as const;
export type ProgressionKind = (typeof PROGRESSION_KINDS)[number];

export function isProgressionKind(value: unknown): value is ProgressionKind {
  return isIn(PROGRESSION_KINDS, value);
}

export const PROGRESSION_KIND_SPORTS: Readonly<Record<ProgressionKind, readonly PeakoddsSport[]>> = {
  worm: ['Cricket'],
  manhattan: ['Cricket'],
  'scoring-worm': ['AFL', 'NRL', 'Rugby Union', 'Basketball'],
  'xg-race': ['Football'],
};

/** Where things happened, on the sport's playing area. */
export const SURFACES = ['wagon-wheel', 'pitch-map', 'shot-map', 'shot-chart', 'serve-placement'] as const;
export type Surface = (typeof SURFACES)[number];

export function isSurface(value: unknown): value is Surface {
  return isIn(SURFACES, value);
}

export const SURFACE_SPORTS: Readonly<Record<Surface, readonly PeakoddsSport[]>> = {
  'wagon-wheel': ['Cricket'],
  'pitch-map': ['Cricket'],
  'shot-map': ['Football'],
  'shot-chart': ['Basketball'],
  'serve-placement': ['Tennis'],
};

export const CALLOUT_TONES = ['note', 'tip', 'warning'] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

export function isCalloutTone(value: unknown): value is CalloutTone {
  return isIn(CALLOUT_TONES, value);
}

/** SleekDrops scores are out of five, as its reviews give them. */
export const SCORE_SCALE = 5;

/** The tag a site prints on a graphic whose figures are assumed rather than researched. */
export const ILLUSTRATIVE_LABEL = 'Illustrative figures';

/** How PunterGang labels an implied-chance bar: the odds' arithmetic, never our prediction. */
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
const position = () => z.number().min(0).max(1);
const index = () => z.number().int().nonnegative();

const httpsUrl = () =>
  z.string().refine(
    (value) => {
      try {
        return new URL(value).protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'must be an https URL' },
  );

const date = () => z.string().refine(isCalendarDay, { message: 'must be the day the price was seen, as YYYY-MM-DD' });
const currency = () => z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 currency code such as AUD');
const price = () => z.number().finite().positive();
/** A decimal price as a picks table quotes it, within what PunterGang's lib/odds.ts turns into a chance. */
const decimalOdds = () =>
  z
    .number()
    .max(1001)
    .refine((value) => isDecimalOdds(String(value)), { message: 'must be a decimal price of 1.01 or more, such as 1.85' });
const seenAt = () =>
  z.string().refine((value) => parseOffsetTimestamp(value) !== null, {
    message: 'must be the time the price was seen with its UTC offset, such as 2026-12-24T19:30:00+11:00',
  });
const timeZone = () =>
  z.string().refine(
    (value) => {
      if (!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value)) return false;
      try {
        new Intl.DateTimeFormat('en', { timeZone: value });
        return true;
      } catch {
        return false;
      }
    },
    { message: 'must be an IANA time zone such as Australia/Sydney' },
  );
const score = () =>
  z
    .number()
    .min(0)
    .max(SCORE_SCALE)
    .refine((value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9, { message: 'must have at most one decimal place' });

const issue = (ctx: z.RefinementCtx, path: (string | number)[], message: string): void =>
  ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });

// ------------------------------------------------------------------ data schemas

const keyTakeawaysData = z
  .object({ points: z.array(text(200)).min(KEY_TAKEAWAYS.leastPoints).max(KEY_TAKEAWAYS.maxPoints) })
  .strict();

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
    /** Each step of the arithmetic, in a reader's notation: "Stake × odds", "$10 × 1.85 = $18.50". */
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
    sport: z.enum(PEAKODDS_SPORTS),
    kind: z.enum(PROGRESSION_KINDS),
    periodLabel: text(20),
    series: z
      .array(z.object({ label: text(40), values: z.array(amount()).min(1).max(150) }).strict())
      .min(1)
      .max(2),
    markers: z.array(z.object({ series: index(), period: index(), label: text(30) }).strict()).max(20).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const sports = PROGRESSION_KIND_SPORTS[data.kind];
    if (!sports.includes(data.sport)) issue(ctx, ['kind'], `a ${data.kind} fits only ${sports.join(', ')}, not ${data.sport}`);
    const periods = data.series[0]?.values.length ?? 0;
    data.series.forEach((series, s) => {
      if (series.values.length !== periods) {
        issue(ctx, ['series', s, 'values'], `must hold one value for each of the ${periods} periods, as the first series does`);
      }
    });
    data.markers?.forEach((marker, m) => {
      if (marker.series >= data.series.length) {
        issue(ctx, ['markers', m, 'series'], `must name a series by its position, from 0 to ${data.series.length - 1}`);
      }
      if (marker.period >= periods) {
        issue(ctx, ['markers', m, 'period'], `must name a period by its position, from 0 to ${periods - 1}`);
      }
    });
  });

/** A placement graphic's legend groups marks by outcome, each drawn with its own shape. */
const MAX_OUTCOMES = 6;

const surfacePlacementData = z
  .object({
    sport: z.enum(PEAKODDS_SPORTS),
    surface: z.enum(SURFACES),
    marks: z
      .array(z.object({ x: position(), y: position(), outcome: text(20), label: text(40).optional() }).strict())
      .min(1)
      .max(60),
  })
  .strict()
  .superRefine((data, ctx) => {
    const sports = SURFACE_SPORTS[data.surface];
    if (!sports.includes(data.sport)) issue(ctx, ['surface'], `a ${data.surface} fits only ${sports.join(', ')}, not ${data.sport}`);
    if (new Set(data.marks.map((mark) => mark.outcome)).size > MAX_OUTCOMES) {
      issue(ctx, ['marks'], `may group marks into at most ${MAX_OUTCOMES} outcomes`);
    }
  });

const specComparisonData = z
  .object({
    products: z.array(text(60)).min(2).max(4),
    rows: z.array(z.object({ label: text(40), values: z.array(text(60)) }).strict()).min(1).max(10),
  })
  .strict()
  .superRefine((data, ctx) => {
    data.rows.forEach((row, r) => {
      if (row.values.length !== data.products.length) {
        issue(ctx, ['rows', r, 'values'], `must hold one value for each of the ${data.products.length} products`);
      }
    });
  });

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

// ------------------------------------------------------------------ the catalogue

export interface GraphicTypeSpec {
  readonly type: string;
  /** What the graphic shows and the data it needs, in the words a writer is given. */
  readonly description: string;
  readonly platforms: readonly GraphicPlatform[];
  /** The PunterGang sports it fits, or 'all' when it fits any article. */
  readonly sports: readonly PeakoddsSport[] | 'all';
  readonly data: z.ZodTypeAny;
}

const PUNTERGANG: readonly GraphicPlatform[] = [PEAKODDS_PLATFORM_ID];
const BOTH: readonly GraphicPlatform[] = GRAPHIC_PLATFORMS;
const SLEEKDROPS: readonly GraphicPlatform[] = [SLEEKDROPS_PLATFORM_ID];

const sportsOf = (bySport: Readonly<Record<string, readonly PeakoddsSport[]>>): PeakoddsSport[] =>
  PEAKODDS_SPORTS.filter((sport) => Object.values(bySport).some((sports) => sports.includes(sport)));

/**
 * How a writer places a mark on each playing area. The site draws from the
 * same orientation, so these words are fixed by the graphic block contract.
 */
const SURFACE_ORIENTATION = [
  'x and y are in 0..1 inclusive. x runs left to right and y top to bottom, as the drawing is seen:',
  "- wagon-wheel: the ground from above, batter at (0.5, 0.5), bowler's end towards y=0. A mark is where the shot finished.",
  "- pitch-map: the strip seen from behind the bowler, y=0 at the bowler's popping crease, y=1 at the batter's stumps, x=0.5 on middle stump. A mark is where the ball pitched.",
  '- shot-map: the attacking half, goal centred at the top (y=0), halfway line at y=1. A mark is where the shot was taken.',
  '- shot-chart: a half court, basket centred at the top (y=0), halfway line at y=1.',
  "- serve-placement: the receiver's service boxes seen from behind the server, service line at y=0, net at y=1, centre service line at x=0.5.",
  'outcome is a short plain label (4, Goal, Made, Ace).',
].join('\n');

/** Every graphic a writer may choose and a site may draw, in the order writers are offered them. */
export const GRAPHIC_TYPES = [
  // General
  {
    type: 'key-takeaways',
    description: 'The article\'s opening "Key takeaways" box: points, two to five short sentences a reader can stop after.',
    platforms: BOTH,
    sports: 'all',
    data: keyTakeawaysData,
  },
  {
    type: 'stat-tiles',
    description: 'One to four headline figures: tiles, each a label, a number value, an optional unit and an optional one-line note.',
    platforms: PUNTERGANG,
    sports: 'all',
    data: statTilesData,
  },
  {
    type: 'bar-chart',
    description: 'Two to ten bars, each a label and an amount of one measure (zero or more), in one optional unit.',
    platforms: PUNTERGANG,
    sports: 'all',
    data: barChartData,
  },
  {
    type: 'comparison',
    description: 'Two subjects side by side: two columns, then up to eight rows, each a label and one short value per column.',
    platforms: PUNTERGANG,
    sports: 'all',
    data: comparisonData,
  },
  {
    type: 'steps',
    description: 'Two to eight steps in order, or dated events on a timeline: each a label with an optional detail and an optional when.',
    platforms: PUNTERGANG,
    sports: 'all',
    data: stepsData,
  },
  {
    type: 'worked-example',
    description:
      'A made-up calculation a reader can follow: one to six lines, each a label and its working, then the result. ' +
      'The site always labels it as a made-up example, so it needs at least one assumption stating its inputs.',
    platforms: PUNTERGANG,
    sports: 'all',
    data: workedExampleData,
  },
  {
    type: 'callout',
    description: 'One boxed point of up to 300 characters, with a tone of note, tip or warning.',
    platforms: PUNTERGANG,
    sports: 'all',
    data: calloutData,
  },
  // PunterGang
  {
    type: 'implied-chance-bar',
    description:
      `The chance each selection's decimal odds imply, which the site works out and labels "${IMPLIED_CHANCE_LABEL}", never as a prediction. ` +
      'Needs one to six selections, each a label and its decimal odds from the research, plus seenAt, the time the prices were seen ' +
      'with its UTC offset (2026-12-24T19:30:00+11:00), and timeZone, its IANA name (Australia/Sydney).',
    platforms: PUNTERGANG,
    sports: 'all',
    data: impliedChanceBarData,
  },
  {
    type: 'progression-chart',
    description:
      'How a game unfolded, for one or two series of the same length: a cricket worm (the running total of runs) or manhattan ' +
      '(runs in each over), a scoring-worm for AFL, NRL, Rugby Union or Basketball (the running margin), or an xg-race ' +
      '(running expected goals) for Football. Needs the sport, the kind, a periodLabel (Over, Quarter, Half, 15 minutes), ' +
      'each series as what it scored in each period from published figures, and optional markers such as wickets, each ' +
      'naming its series and period by 0-based position.\n' +
      'Every kind takes the amount scored in each period, never a running total: the site adds them up itself, so for ' +
      'overs 1-3 scored 8, 7 and 12 write [8, 7, 12], not [8, 15, 27]. Series start at the first period of the match or ' +
      "innings, and the site prints each series' sum as its score. A worm with two series is read as both teams' completed " +
      'innings and the site names the winner from them, so two series only for two whole innings; part of an innings is one series.',
    platforms: PUNTERGANG,
    sports: sportsOf(PROGRESSION_KIND_SPORTS),
    data: progressionChartData,
  },
  {
    type: 'surface-placement',
    description:
      'Where things happened, drawn on the playing area: a cricket wagon-wheel or pitch-map, a football shot-map, ' +
      'a basketball shot-chart or tennis serve-placement. Needs the sport, the surface and up to 60 marks, each an x, y, ' +
      'outcome and optional label, placed only where a researched page published them; never invent positions.\n' +
      SURFACE_ORIENTATION,
    platforms: PUNTERGANG,
    sports: sportsOf(SURFACE_SPORTS),
    data: surfacePlacementData,
  },
  // SleekDrops
  {
    type: 'spec-comparison',
    description: 'Two to four products side by side: up to ten spec rows, each a label and one value per product.',
    platforms: SLEEKDROPS,
    sports: 'all',
    data: specComparisonData,
  },
  {
    type: 'score-bars',
    description: `SleekDrops' own scores out of ${SCORE_SCALE} for one product: two to eight criteria, each a label and a score. Never another site's scores.`,
    platforms: SLEEKDROPS,
    sports: 'all',
    data: scoreBarsData,
  },
  {
    type: 'value-chart',
    description:
      `Price against SleekDrops' own score out of ${SCORE_SCALE} for three to eight products, with the date (YYYY-MM-DD) the prices were seen and their currency (AUD).`,
    platforms: SLEEKDROPS,
    sports: 'all',
    data: valueChartData,
  },
  {
    type: 'pros-cons',
    description: 'What the product does well and where it falls short: one to six short points each.',
    platforms: SLEEKDROPS,
    sports: 'all',
    data: prosConsData,
  },
  {
    type: 'who-its-for',
    description: 'Who the product suits and who it does not: one to five short points each.',
    platforms: SLEEKDROPS,
    sports: 'all',
    data: whoItsForData,
  },
  {
    type: 'price-snapshot',
    description:
      'One to six prices seen at named retailers, each with an optional note, with the date (YYYY-MM-DD) they were seen and their currency (AUD).',
    platforms: SLEEKDROPS,
    sports: 'all',
    data: priceSnapshotData,
  },
] as const satisfies readonly GraphicTypeSpec[];

export type GraphicType = (typeof GRAPHIC_TYPES)[number]['type'];
type GraphicTypeEntry<T extends GraphicType> = Extract<(typeof GRAPHIC_TYPES)[number], { type: T }>;

export const GRAPHIC_TYPE_IDS = GRAPHIC_TYPES.map((entry) => entry.type) as [GraphicType, ...GraphicType[]];

export function isGraphicType(value: unknown): value is GraphicType {
  return isIn(GRAPHIC_TYPE_IDS, value);
}

const SPEC_BY_TYPE: ReadonlyMap<GraphicType, (typeof GRAPHIC_TYPES)[number]> = new Map(
  GRAPHIC_TYPES.map((entry) => [entry.type, entry]),
);

/** The catalogue entry of a type. */
export function graphicTypeSpec<T extends GraphicType>(type: T): GraphicTypeEntry<T> {
  return SPEC_BY_TYPE.get(type) as GraphicTypeEntry<T>;
}

const graphicSourceSchema = z.object({ label: text(80), url: httpsUrl().optional() }).strict();

const envelopeSchema = z
  .object({
    type: z.enum(GRAPHIC_TYPE_IDS),
    title: text(90),
    /** The graphic as text, for screen readers and anyone the drawing fails. */
    alt: text(600),
    sources: z.array(graphicSourceSchema).min(1).max(4),
    /** Each figure not taken from the research, stated as the assumption it is. */
    assumptions: z.array(text(200)).max(4),
    data: z.unknown(),
  })
  .strict()
  .superRefine((graphic, ctx) => {
    if (graphic.type === 'worked-example' && graphic.assumptions.length === 0) {
      issue(ctx, ['assumptions'], 'must state at least one assumption, because a worked example is made up');
    }
  });

type GraphicEnvelope = Omit<z.infer<typeof envelopeSchema>, 'type' | 'data'>;
type GraphicData = { [T in GraphicType]: z.infer<GraphicTypeEntry<T>['data']> };
export type Graphic = { [T in GraphicType]: GraphicEnvelope & { type: T; data: GraphicData[T] } }[GraphicType];

export type GraphicParse = { ok: true; graphic: Graphic } | { ok: false; problems: string[] };

function describeGraphicIssue(prefix: string, zodIssue: z.ZodIssue): string {
  if (zodIssue.code !== 'unrecognized_keys') return describeIssue(prefix, zodIssue);
  const path = [prefix, ...zodIssue.path].filter((part) => part !== '').join('.');
  return zodIssue.keys.map((key) => `${[path, key].filter((part) => part !== '').join('.')}: is not a field of this graphic`).join(', ');
}

/** A graphic block's parsed JSON checked against the catalogue; each problem names its field. */
export function parseGraphic(value: unknown): GraphicParse {
  const envelope = envelopeSchema.safeParse(value);
  if (!envelope.success) return { ok: false, problems: envelope.error.issues.map((zodIssue) => describeGraphicIssue('', zodIssue)) };
  const data = graphicTypeSpec(envelope.data.type).data.safeParse(envelope.data.data);
  if (!data.success) return { ok: false, problems: data.error.issues.map((zodIssue) => describeGraphicIssue('data', zodIssue)) };
  return { ok: true, graphic: { ...envelope.data, data: data.data } as Graphic };
}

/** A site tags a graphic as illustrative when any of its figures is assumed. */
export function isIllustrative(graphic: Pick<Graphic, 'type' | 'assumptions'>): boolean {
  return graphic.type === 'worked-example' || graphic.assumptions.length > 0;
}

/** Every type a platform's site draws, whatever the article is about. */
export function graphicTypesOn(platform: GraphicPlatform): GraphicType[] {
  return GRAPHIC_TYPES.filter((entry) => entry.platforms.includes(platform)).map((entry) => entry.type);
}

/** The types a writer may choose for an article on this platform, about this sport on PunterGang. */
export function graphicTypesFor(platform: GraphicPlatform, sport: string | null = null): GraphicType[] {
  return graphicTypesOn(platform).filter((type) => fitsSport(graphicTypeSpec(type).sports, sport));
}

function fitsSport(sports: readonly string[] | 'all', sport: string | null): boolean {
  return sports === 'all' || (sport !== null && sports.includes(sport));
}

// ------------------------------------------------------------------ what a writer is offered

/** How many graphics an article carries besides its key takeaways. */
export const GRAPHICS_PER_ARTICLE = { min: 2, max: 5 } as const;

/** Types that show SleekDrops' own scores, offered only to an article that has some. */
const OWN_SCORE_TYPES: ReadonlySet<GraphicType> = new Set<GraphicType>(['score-bars', 'value-chart']);

/** What decides the graphics one article may carry. */
export interface GraphicMenu {
  platform: GraphicPlatform;
  /** The article's sport on PunterGang; null elsewhere. */
  sport: PeakoddsSport | null;
  /** SleekDrops' own scores for the article, the only scores a graphic may show. */
  ownScores: readonly number[];
}

/** The sport a platform's article is about, read from its category. */
const SPORT_OF: Readonly<Record<GraphicPlatform, (category: string) => PeakoddsSport | null>> = {
  [PEAKODDS_PLATFORM_ID]: (category) => (PEAKODDS_SPORTS.find((sport) => sport === category) ?? null),
  [SLEEKDROPS_PLATFORM_ID]: () => null,
};

/** The menu for an article on this platform in this category; null on a platform that draws no graphics. */
export function articleGraphicMenu(platformId: string, category: string): GraphicMenu | null {
  if (!isGraphicPlatform(platformId)) return null;
  // No stage scores a product yet, so no article has a score a graphic may show.
  return { platform: platformId, sport: SPORT_OF[platformId](category), ownScores: [] };
}

/** The types a writer may choose for this article. */
export function graphicTypesOffered(menu: GraphicMenu): GraphicType[] {
  return graphicTypesFor(menu.platform, menu.sport).filter((type) => menu.ownScores.length > 0 || !OWN_SCORE_TYPES.has(type));
}

/** The values an enumerated field may take in this article, where the article narrows them. */
function fieldValuesFor(menu: GraphicMenu): FieldValues {
  const { sport } = menu;
  if (sport === null) return {};
  return {
    sport: [sport],
    kind: PROGRESSION_KINDS.filter((kind) => PROGRESSION_KIND_SPORTS[kind].includes(sport)),
    surface: SURFACES.filter((surface) => SURFACE_SPORTS[surface].includes(sport)),
  };
}

/** Each type this article may carry, what it shows and the data it needs, as a writer reads them. */
export function graphicMenuText(menu: GraphicMenu): string {
  const values = fieldValuesFor(menu);
  return graphicTypesOffered(menu)
    .map((type) => {
      const spec: GraphicTypeSpec = graphicTypeSpec(type);
      return `- ${type}: ${spec.description.replaceAll('\n', '\n  ')}\n  data: ${shapeOf(spec.data, values)}`;
    })
    .join('\n');
}

/** What every field of a graphic holds, for whoever writes or repairs one. */
export const GRAPHIC_FIELD_RULES: readonly string[] = [
  '"type" is one of the types listed for this piece, and "data" holds exactly the fields its shape shows, no others ("?" marks an optional field).',
  '"title": what the graphic shows, in up to 90 characters.',
  '"alt": the graphic as text for a reader who cannot see it, in up to 600 characters: what it shows and the figures that matter.',
  '"sources": one to four, each a "label" and the "url" of the dossier source its figures came from - the one place a body carries a source\'s url. A graphic that takes any figure from the dossier cites at least one of those sources by its url, and never a url the dossier does not carry.',
  `"assumptions": up to four. Every figure that is not in the dossier is stated here as the assumption it is, and the site then tags the graphic "${ILLUSTRATIVE_LABEL}". [] when every figure comes from the dossier.`,
  "Every number in the title, the alt and the data is in the dossier or in the graphic's own assumptions. Never invent, estimate, round or convert a figure to fill a graphic, and never copy a source's whole table: show the figures the point needs.",
  'Plain text in every field: no HTML, markdown, SVG, image or [n] citation marker - "sources" is how a graphic cites.',
  'Every word is held to the same editorial and compliance rules as the article.',
];

/** What an editor revising a draft is told about the graphics already in it. */
export const GRAPHIC_EDIT_RULE =
  'Keep every graphic block - its ' + '```' + GRAPHIC_FENCE + ' fences and the JSON between them - where it is and as it is, unless an issue below names it. ' +
  'A graphic you change or add follows the graphic rules below.';

/**
 * What the writer, and an editor revising its draft, is told about graphics:
 * how many, where, how a block is written, and every type the piece may use
 * with the data it needs.
 */
export function graphicWritingBrief(menu: GraphicMenu, options: { opensWithTakeaways: boolean }): string {
  const { min, max } = GRAPHICS_PER_ARTICLE;
  const takeaways = options.opensWithTakeaways
    ? `- The piece opens with its Key takeaways as a key-takeaways graphic titled "${KEY_TAKEAWAYS.heading}": the very first thing in the body, in place of a heading and a list, with ${KEY_TAKEAWAYS.minPoints}-${KEY_TAKEAWAYS.maxPoints} points of at most ${KEY_TAKEAWAYS.pointWords} words, each a fact or judgement the piece goes on to support.`
    : `- A key-takeaways graphic, where the brief plans one, is the very first thing in the body, titled "${KEY_TAKEAWAYS.heading}", with ${KEY_TAKEAWAYS.minPoints}-${KEY_TAKEAWAYS.maxPoints} points of at most ${KEY_TAKEAWAYS.pointWords} words.`;
  return `Graphics - the site draws each graphic from a small block of JSON in the body, in its own style. You never write HTML, SVG or an image.
- Carry ${min}-${max} graphics besides the key takeaways, chosen for this piece from the types below by the data the dossier holds. The brief's "graphics" list is the plan: follow it, changing a type, title or place only for a better fit the dossier can fill. Fewer than ${min} is right when the dossier cannot fill more; never invent a figure to make one.
${takeaways}
- Put each graphic on lines of its own after the paragraph that introduces it, never inside a list, quote or table. The prose says what the graphic shows; it does not repeat every figure.
- Write each block exactly like this, the fences on lines of their own and the JSON on one line:
${graphicBlockMarkdown({ type: '<type>', title: '...', alt: '...', sources: [{ label: '...', url: 'https://...' }], assumptions: [], data: {} })}
${GRAPHIC_FIELD_RULES.map((rule) => `- ${rule}`).join('\n')}

Graphic types for this piece, and the data each needs:
${graphicMenuText(menu)}`;
}

// ------------------------------------------------------------------ blocks in a body

export interface GraphicFenceBlock {
  /** The 1-based line of the opening fence. */
  line: number;
  /** Opened by a bare ```graphic line at the start of a line, the only form a publish accepts. */
  canonical: boolean;
  /** The JSON between the fences; null when the block is never closed. */
  json: string | null;
}

const CANONICAL_FENCE = new RegExp(`^\`\`\`${GRAPHIC_FENCE}[ \\t]*$`);
/** What a markdown line can open with before its content: indents, quote markers and list markers, nested in any mix. */
const CONTAINER_PREFIX = String.raw`(?:[ \t]|>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))*`;
/**
 * Any line a markdown processor could open a graphic code block with: ``` or
 * ~~~, indented, quoted or in a list item, however deeply nested. Each one is
 * checked, so a graphic can never reach a site in a form this module did not see.
 * CommonMark decodes backslash escapes and character references in a fence's
 * info string (```&#103;raphic is a graphic), so any info word holding & or \
 * counts as one too.
 */
const ANY_GRAPHIC_FENCE = new RegExp(
  String.raw`^${CONTAINER_PREFIX}(\`{3,}|~{3,})[ \t]*(?:${GRAPHIC_FENCE}(?![^ \t])|[^ \t]*[&\\])`,
);
const CLOSING_FENCE = new RegExp(String.raw`^${CONTAINER_PREFIX}(\`{3,}|~{3,})[ \t]*$`);

/** A graphic block and the lines it takes up, 0-based and inclusive. */
interface GraphicFenceSpan extends GraphicFenceBlock {
  start: number;
  end: number;
}

/**
 * Every graphic block in a markdown body with the lines it spans. A block that
 * is never closed is the last one found; it spans to the first blank line,
 * which is where its JSON most likely ends.
 */
function graphicFenceSpans(lines: readonly string[]): GraphicFenceSpan[] {
  const spans: GraphicFenceSpan[] = [];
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
      const blank = lines.findIndex((line, j) => j > i && line.trim() === '');
      spans.push({ line: i + 1, canonical, json: null, start: i, end: blank === -1 ? lines.length - 1 : blank - 1 });
      break;
    }
    spans.push({ line: i + 1, canonical, json: lines.slice(i + 1, close).join('\n'), start: i, end: close });
    i = close;
  }
  return spans;
}

// CommonMark ends a line at \r\n, \n or a lone \r.
const bodyLines = (body: string): string[] => body.split(/\r\n?|\n/);

/** Every graphic block in a markdown body, in order. */
export function graphicBlocks(body: string): GraphicFenceBlock[] {
  return graphicFenceSpans(bodyLines(body)).map(({ line, canonical, json }) => ({ line, canonical, json }));
}

/** A graphic as the one canonical block a body carries it in. */
export function graphicBlockMarkdown(graphic: unknown): string {
  return ['```' + GRAPHIC_FENCE, JSON.stringify(graphic), '```'].join('\n');
}

/**
 * The body with graphic blocks replaced: `replace` gets each block with its
 * 0-based position among them and returns the markdown to put in its place
 * ('' removes it), or undefined to keep it as written. Lines end in \n after.
 */
export function rewriteGraphicBlocks(
  body: string,
  replace: (block: GraphicFenceBlock, index: number) => string | undefined,
): string {
  const lines = bodyLines(body);
  const out: string[] = [];
  let next = 0;
  graphicFenceSpans(lines).forEach((span, index) => {
    out.push(...lines.slice(next, span.start));
    next = span.end + 1;
    const replacement = replace({ line: span.line, canonical: span.canonical, json: span.json }, index);
    if (replacement === undefined) {
      out.push(...lines.slice(span.start, next));
    } else if (replacement !== '') {
      out.push(replacement);
    } else if ((out.at(-1) ?? '').trim() === '' && (lines[next] ?? '').trim() === '') {
      // A removed block leaves one blank line where it stood, not two.
      next += 1;
    }
  });
  out.push(...lines.slice(next));
  return out.join('\n');
}

/**
 * The body with `transform` applied to everything outside its graphic blocks,
 * for an edit to the prose that must never reach a graphic's JSON: a
 * citation marker "[12]" and a one-value array look the same to a regex.
 */
export function mapOutsideGraphicBlocks(body: string, transform: (markdown: string) => string): string {
  const lines = bodyLines(body);
  const spans = graphicFenceSpans(lines);
  if (spans.length === 0) return transform(body);
  // Only the prose between the blank lines around it is transformed, so a
  // transform that trims its input cannot glue a paragraph to a fence.
  const prose = (text: string): string => {
    const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) ?? ['', '', text, ''];
    return inner === '' ? text : `${before}${transform(inner)}${after}`;
  };
  const out: string[] = [];
  let next = 0;
  for (const span of spans) {
    if (span.start > next) out.push(prose(lines.slice(next, span.start).join('\n')));
    out.push(lines.slice(span.start, span.end + 1).join('\n'));
    next = span.end + 1;
  }
  if (next < lines.length) out.push(prose(lines.slice(next).join('\n')));
  return out.join('\n');
}

/** The type a block's JSON names when it parses, else null. */
function blockType(block: GraphicFenceBlock): GraphicType | null {
  if (block.json === null) return null;
  try {
    const value: unknown = JSON.parse(block.json);
    const type = typeof value === 'object' && value !== null && 'type' in value ? value.type : null;
    return isGraphicType(type) ? type : null;
  } catch {
    return null;
  }
}

/** The graphic type a piece's Key takeaways are drawn as; the per-article count leaves it out. */
export const TAKEAWAYS_GRAPHIC_TYPE = 'key-takeaways' satisfies GraphicType;

/** Whether a block is a key-takeaways graphic, which the per-article count leaves out. */
export function isTakeawaysBlock(block: GraphicFenceBlock): boolean {
  return blockType(block) === TAKEAWAYS_GRAPHIC_TYPE;
}

/**
 * The points of a valid key-takeaways graphic that opens the body, before any
 * other line; null when the body opens with anything else.
 */
export function openingTakeawayPoints(body: string): string[] | null {
  const lines = bodyLines(body);
  const first = lines.findIndex((line) => line.trim() !== '');
  const opening = graphicFenceSpans(lines)[0];
  if (opening === undefined || opening.start !== first) return null;
  const graphic = publishableGraphic(opening.json);
  return graphic?.type === TAKEAWAYS_GRAPHIC_TYPE ? [...graphic.data.points] : null;
}

/** The URLs a body's graphics cite, in the order they cite them. */
export function graphicSourceUrls(body: string): string[] {
  return graphicBlocks(body).flatMap(
    (block) => publishableGraphic(block.json)?.sources.flatMap((source) => (source.url ? [source.url] : [])) ?? [],
  );
}

/** A block's JSON as a graphic that meets its type's schema; null when it does not. */
function publishableGraphic(json: string | null): Graphic | null {
  if (json === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = parseGraphic(value);
  return parsed.ok ? parsed.graphic : null;
}

/**
 * A key-takeaways block written as the heading and list a page shows without
 * it, so a takeaways graphic that cannot be published still leaves its points.
 * A point one of `problems` names (data.points.N, as the publish check names
 * a figure the research does not carry) is left out; null when no point is
 * left or the points cannot be read.
 */
export function takeawaysAsList(block: GraphicFenceBlock, problems: readonly string[] = []): string | null {
  if (!isTakeawaysBlock(block) || block.json === null) return null;
  const value: unknown = JSON.parse(block.json);
  const parsed = takeawayPointsSchema.safeParse(value);
  if (!parsed.success) return null;
  const named = new Set(problems.flatMap((problem) => /^data\.points\.(\d+)\b/.exec(problem)?.[1] ?? []).map(Number));
  const points = parsed.data.data.points.filter((_, index) => !named.has(index));
  if (points.length === 0) return null;
  return [`## ${KEY_TAKEAWAYS.heading}`, '', ...points.map((point) => `- ${point.trim()}`)].join('\n');
}

const takeawayPointsSchema = z.object({ data: z.object({ points: z.array(z.string().trim().min(1)).min(1) }) });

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
  /** SleekDrops' own scores for this article: the only scores a graphic may show. */
  ownScores?: readonly number[];
  /** The clock a seen-at time is judged against. */
  now?: Date;
}

/**
 * Everything that stops this body's graphics being published, as sentences
 * an operator or a model can act on; empty when every graphic passes.
 */
export function graphicProblems(body: string, ctx: GraphicCheckContext): string[] {
  return graphicBlockReports(body, ctx).flatMap((report) =>
    report.problems.map((problem) => `graphic ${report.index + 1} (line ${report.block.line}): ${problem}`),
  );
}

/** One graphic block of a body and what stops it being published; no problems when it passes. */
export interface GraphicBlockReport {
  /** 0-based position among the body's graphic blocks. */
  index: number;
  block: GraphicFenceBlock;
  problems: string[];
}

/** Every graphic block of a body, each checked as graphicProblems checks it. */
export function graphicBlockReports(body: string, ctx: GraphicCheckContext): GraphicBlockReport[] {
  return graphicBlocks(body).map((block, index) => ({ index, block, problems: blockProblems(block, ctx) }));
}

function blockProblems(block: GraphicFenceBlock, ctx: GraphicCheckContext): string[] {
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
  const spec: GraphicTypeSpec = graphicTypeSpec(graphic.type);
  if (!spec.platforms.includes(ctx.platform)) return [`${graphic.type} is not drawn on ${ctx.compliance.platform.name}`];
  const article = ctx.sport ?? 'an article with no sport';
  if (spec.sports !== 'all' && !fitsSport(spec.sports, ctx.sport)) {
    return [`${graphic.type} fits only ${spec.sports.join(', ')}, not ${article}`];
  }
  const drawnFor = 'sport' in graphic.data ? graphic.data.sport : null;
  if (drawnFor !== null && drawnFor !== ctx.sport) return [`data.sport is ${drawnFor}, but the article is about ${article}`];
  return [];
}

/**
 * What a field's numbers or words mean, by the name of the field that holds
 * them. Every data schema above names its fields so: a field not listed here
 * holds a figure when it is a number and printed text when it is a string.
 */
type FieldRole = 'position' | 'odds' | 'price' | 'score' | 'derived' | 'label' | 'code' | 'unit';

const FIELD_ROLES: Readonly<Record<string, FieldRole>> = {
  x: 'position',
  y: 'position',
  series: 'position',
  period: 'position',
  decimalOdds: 'odds',
  price: 'price',
  score: 'score',
  working: 'derived',
  result: 'derived',
  outcome: 'label',
  sport: 'code',
  kind: 'code',
  surface: 'code',
  tone: 'code',
  currency: 'code',
  date: 'code',
  seenAt: 'code',
  timeZone: 'code',
  /** Printed words, but part of the figure they measure: without them, or with others, it is another figure. */
  unit: 'unit',
};

/** Words a site prints but that are no figure of their own to ground. */
const PRINTED_ROLES: ReadonlySet<FieldRole | null> = new Set([null, 'derived', 'label', 'unit']);

interface Field {
  path: string;
  role: FieldRole | null;
  value: string | number;
}

function fieldsOf(value: unknown, path: string, key: string): Field[] {
  if (typeof value === 'number' || typeof value === 'string') return [{ path, role: FIELD_ROLES[key] ?? null, value }];
  if (Array.isArray(value)) return value.flatMap((item, i) => fieldsOf(item, `${path}.${i}`, key));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([child, inner]) => fieldsOf(inner, `${path}.${child}`, child));
}

const dataFields = (graphic: Graphic): Field[] => fieldsOf(graphic.data, 'data', 'data');

/** What a printed text is to an edit: words that can be cut or shortened, or the unit of a drawn figure. */
export type GraphicTextKind = 'words' | 'unit';

interface PrintedText {
  path: string;
  text: string;
  /** Whether its numbers must be grounded: not arithmetic over other figures, nor a short legend label. */
  checked: boolean;
  kind: GraphicTextKind;
}

/** The text a graphic prints: its title, its text version and the words in its data. */
function printedText(graphic: Graphic): PrintedText[] {
  const data = dataFields(graphic).filter(
    (field): field is Field & { value: string } => PRINTED_ROLES.has(field.role) && typeof field.value === 'string',
  );
  return [
    { path: 'title', text: graphic.title, checked: true, kind: 'words' },
    { path: 'alt', text: graphic.alt, checked: true, kind: 'words' },
    ...data.map((field) => ({
      path: field.path,
      text: field.value,
      checked: field.role === null || field.role === 'unit',
      kind: field.role === 'unit' ? ('unit' as const) : ('words' as const),
    })),
  ];
}

/**
 * The numbers written in a text. A digit run glued to a letter before it
 * ("T20", "IP67", "S24") is a name, not a figure; one with a unit after it
 * ("20h", "640g") is a figure. Signs are dropped: "+0.08" and "0.08" are one figure.
 */
const NUMBER_IN_TEXT = /(?<![\p{L}\d.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!,?\d)|(?<![\p{L}\d.,])\d+(?:\.\d+)?/gu;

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

/** "2026-10-03T14:05:00+10:00" as the numbers a reader sees: 2026, 10, 3, 14, 5, ... and 2 for 2pm. */
function dateTimeParts(value: string): number[] {
  const parts = (value.match(/\d+/g) ?? []).map(Number);
  const hour = parts[3];
  return hour === undefined ? parts : [...parts, hour % 12 || 12];
}

/** The whole percent PunterGang prints for decimal odds, as its lib/odds.ts impliedChance works it out. */
const impliedPercent = (odds: number): number => Math.round(100 / odds);

function figureProblems(graphic: Graphic, ctx: GraphicCheckContext): string[] {
  const researched = new Set(researchText(ctx.evidence).flatMap(numbersIn));
  const assumed = new Set(graphic.assumptions.flatMap(numbersIn));
  const ownScores = new Set(ctx.ownScores ?? []);
  const now = ctx.now ?? new Date();
  const data: Readonly<Record<string, unknown>> = graphic.data;
  const fields = dataFields(graphic);
  // Text may repeat the graphic's own prices, scores, the chance its odds imply, its
  // worked arithmetic and the day or time its prices were seen, which are checked on
  // their own below or follow from figures that are.
  const checkedOnTheirOwn = new Set(
    fields.flatMap((field) => {
      if (typeof field.value === 'string') {
        if (field.role === 'code') return dateTimeParts(field.value);
        return field.role === 'derived' ? numbersIn(field.value) : [];
      }
      if (field.role === 'odds') return [field.value, impliedPercent(field.value)];
      return field.role === 'price' || field.role === 'score' ? [field.value] : [];
    }),
  );
  const problems: string[] = [];
  // Marks on a playing area can only come from a researched page, so they must cite it.
  let fromResearch = graphic.type === 'surface-placement';

  // Text numbers carry no sign, so a figure of -3 is grounded by a note that says "3 goals down".
  const groundedBy = (value: number): 'assumption' | 'research' | null => {
    const magnitude = Math.abs(value);
    if (assumed.has(magnitude) || ownScores.has(magnitude)) return 'assumption';
    return researched.has(magnitude) ? 'research' : null;
  };

  const seen = parseOffsetTimestamp(data.seenAt);
  if (seen && seen.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
    return [`data.seenAt ${String(data.seenAt)} is in the future`];
  }

  for (const field of fields) {
    if (typeof field.value !== 'number') continue;
    const { path, value } = field;
    if (field.role === null) {
      const grounding = groundedBy(value);
      if (grounding === 'research') fromResearch = true;
      if (grounding === null) problems.push(`${path} ${value} is not in the research notes or the graphic's assumptions`);
    } else if (field.role === 'odds') {
      const matched = seen !== null && researchSawOddsAt(ctx.evidence.priceObservations, value, seen);
      if (matched) fromResearch = true;
      else problems.push(`${path} ${value} has no matching price seen at ${String(data.seenAt)} in the research`);
    } else if (field.role === 'price') {
      const matched = ctx.evidence.priceObservations.some(
        (observation) =>
          observation.value === value && observation.currency === data.currency && observation.dateChecked === data.date,
      );
      if (matched) fromResearch = true;
      else problems.push(`${path} ${String(data.currency)} ${value} has no price seen on ${String(data.date)} in the research`);
    } else if (field.role === 'score' && !ownScores.has(value)) {
      problems.push(`${path} ${value} is not one of SleekDrops' own scores for this article`);
    }
  }

  for (const { path, text: printed } of printedText(graphic).filter((entry) => entry.checked)) {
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
  const problems = [
    ...cited.filter((url) => !known.has(url)).map((url) => `cites ${url}, which is not one of the research's sources`),
    ...cited
      .filter((url) => RAW_MERCHANT.test(url))
      .map((url) => `cites ${url}, a raw merchant link a published body may not carry`),
  ];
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
      dataFields(graphic).flatMap((field) => (field.role === 'price' && typeof field.value === 'number' ? [field.value] : [])),
    );
    for (const { path, text: words } of printed) {
      const amounts = [...words.matchAll(CURRENCY_AMOUNT)]
        .map((match) => match[0].trim())
        .filter((money) => !numbersIn(money).every((value) => ownPrices.has(value)))
        .map((money) => `"${money}"`);
      if (amounts.length > 0) {
        problems.push(`${path} quotes a price in text (${amounts.join(', ')}) - put it in a price field with its currency and the day it was seen`);
      }
    }
  }
  const checked = [
    ...printed.map((entry) => entry.text),
    ...graphic.assumptions,
    ...graphic.sources.map((source) => source.label),
  ].join('\n\n');
  const sourceUrls = graphic.sources.flatMap((source) => (source.url ? [source.url] : []));
  problems.push(...complianceReport(checked, ctx.compliance, { sourceUrls }).map((problem) => problem.message));
  return problems;
}

// ------------------------------------------------------------------ changing its words

/** Lists read as a whole: a sum without one of its lines, or a chart without one of its series, says something else. */
const READ_TOGETHER: ReadonlySet<string> = new Set(['lines', 'series']);

/** Every text the graphics in a body print, in order. */
export function graphicTexts(body: string): string[] {
  return graphicBlocks(body).flatMap((block) => {
    const graphic = publishableGraphic(block.json);
    return graphic ? printedText(graphic).map((printed) => printed.text) : [];
  });
}

/** What changes in a graphic, by path: the new words of a text, or null for what is taken out. */
type GraphicChanges = ReadonlyMap<string, string | null>;

function withChanges(value: unknown, changes: GraphicChanges, path: readonly string[] = []): unknown {
  if (value === null || typeof value !== 'object') return value;
  const kept = Object.entries(value).flatMap(([key, item]) => {
    const change = changes.get([...path, key].join('.'));
    return change === null ? [] : [[key, change ?? withChanges(item, changes, [...path, key])] as const];
  });
  return Array.isArray(value) ? kept.map(([, item]) => item) : Object.fromEntries(kept);
}

/** A product of a comparison and its value in every row, which go together; none for any other text. */
function productWith(graphic: Graphic, path: string): string[][] {
  const product = /^data\.products\.(\d+)$/.exec(path)?.[1];
  if (graphic.type !== 'spec-comparison' || product === undefined) return [];
  return [[path, ...graphic.data.rows.map((_, row) => `data.rows.${row}.values.${product}`)]];
}

/**
 * The paths of the least the graphic can lose with this text: the text alone,
 * or what it belongs to. A unit never goes alone: it goes with the tile it
 * measures, or with the whole chart. Null when that least is the graphic.
 */
function lostWith(graphic: Graphic, { path, kind }: PrintedText): string[] | null {
  const keys = path.split('.');
  const parts = keys
    .map((_, i) => keys.slice(0, keys.length - i))
    .slice(kind === 'unit' ? 1 : 0)
    .filter((part) => !READ_TOGETHER.has(part.at(-2) ?? ''))
    .map((part) => [part.join('.')]);
  const canGo = (paths: readonly string[]): boolean =>
    parseGraphic(withChanges(graphic, new Map(paths.map((each) => [each, null])))).ok;
  return [...productWith(graphic, path), ...parts].find(canGo) ?? null;
}

/**
 * The body with `change` applied to every text its graphics print. It returns
 * the text to put there, '' to take it out, or undefined to leave it; a unit
 * can only be left or taken out. What cannot do without a text goes with it:
 * the tile, row or step it belongs to, a product's value in every row or, when
 * the catalogue has no such graphic without it, the whole graphic.
 */
export function rewriteGraphicTexts(
  body: string,
  change: (printed: string, kind: GraphicTextKind) => string | undefined,
): string {
  return rewriteGraphicBlocks(body, (block) => {
    const graphic = publishableGraphic(block.json);
    if (graphic === null) return undefined;
    const changes = new Map<string, string | null>();
    let graphicGoes = false;
    for (const printed of printedText(graphic)) {
      const words = change(printed.text, printed.kind);
      if (words === undefined) continue;
      if (words !== '') {
        if (printed.kind === 'unit') throw new Error(`the unit at ${printed.path} of a graphic can only be taken out`);
        changes.set(printed.path, words);
        continue;
      }
      const lost = lostWith(graphic, printed);
      if (lost === null) graphicGoes = true;
      else for (const path of lost) changes.set(path, null);
    }
    if (graphicGoes) return '';
    if (changes.size === 0) return undefined;
    const parsed = parseGraphic(withChanges(graphic, changes));
    return parsed.ok ? graphicBlockMarkdown(parsed.graphic) : '';
  });
}
