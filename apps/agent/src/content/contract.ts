// The content contract between the agent pipeline and the website.
// Mirrors apps/sleekdrops/src/content/config.ts (Astro Zod schema) and the body
// guardrails in apps/sleekdrops/scripts/fetch-content.mjs — if either changes,
// change this too, or published rows will fail the site build.
import { z } from 'zod';

import { CLAIM_TIERS, claimProblems } from './claims.js';

import { parseSourceUrl, SOURCE_TIERS } from './sources.js';
import { isCalendarDate } from '../lib/calendarDate.js';
import { siteUrl } from '../lib/siteUrl.js';
import { PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';
import { PUNTERGANG_VOICES } from '../platform/peakodds/voice.js';
import type { Platform } from '../platform/types.js';

/**
 * SleekDrops' categories and post types. The pipeline reads a platform's own
 * lists (platform.categories, and platform.postTypes resolved through
 * content/catalogue.ts); these remain for the callers that are not yet
 * platform-aware.
 */
export const CATEGORIES = ['Tech', 'Home', 'Fashion', 'Health', 'Finance', 'Travel'] as const;
export const POST_TYPES = ['article', 'guide', 'roundup'] as const;

/**
 * Search intents the site earns from. A piece written to answer "which should
 * I buy" that ships with nothing to click is the one defect that costs revenue
 * rather than quality, and post_type does not catch it: a `guide` must carry
 * products (the dossier contract enforces that), but a plain `article` may
 * legitimately carry none — a trend or news piece has nothing to link. Whether
 * THIS article is that kind is only knowable once the keyword strategist has
 * read the SERP and named the intent.
 */
export const MONETISED_INTENTS = new Set(['Commercial Investigation', 'Transactional']);

/**
 * Currency every price the site quotes is in — the home market is HOME_REGION
 * ('au') and always has been. It rides through frontmatter so a schema builder
 * never has to assume one.
 */
export const HOME_CURRENCY = 'AUD';

/**
 * Today as an audience reckons it - their own day, in their time zone, e.g.
 * "2026-07-13". An edition's time zone decides it for every agent.
 *
 * Never the server's UTC day: between local midnight and 10:00 AEST (11:00
 * AEDT) Sydney and UTC disagree, and everything dated here is a calendar day a
 * person states - a pubDate, a review stamp, the day an editor saw a price.
 * For those ten hours a UTC day would date them to yesterday.
 */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** The hour of the day (0 to 23) the clocks in `timeZone` show at `now`. */
export function hourIn(timeZone: string, now: Date = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', hour: '2-digit' }).format(now));
}

/** How far ahead of UTC the clocks in `timeZone` are at `at`, in milliseconds. */
function zoneOffsetMs(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** The moment a calendar day (YYYY-MM-DD) begins in `timeZone`, as todayIn tells days apart. */
export function dayStartsAt(day: string, timeZone: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  const midnightUtc = Date.UTC(year, month - 1, date);
  const guess = midnightUtc - zoneOffsetMs(timeZone, new Date(midnightUtc));
  return new Date(midnightUtc - zoneOffsetMs(timeZone, new Date(guess)));
}

/**
 * The moment the clocks in `timeZone` reach `hour` (0 to 24) on a calendar day
 * (YYYY-MM-DD). Hour 24 is the next day's midnight. An hour the clocks skip on
 * a daylight-saving change reads as the first moment after the jump.
 */
export function hourStartsAt(day: string, hour: number, timeZone: string): Date {
  if (hour >= 24) return dayStartsAt(nextCalendarDay(day), timeZone);
  const [year, month, date] = day.split('-').map(Number);
  const wallUtc = Date.UTC(year, month - 1, date, hour);
  const guess = wallUtc - zoneOffsetMs(timeZone, new Date(wallUtc));
  return new Date(wallUtc - zoneOffsetMs(timeZone, new Date(guess)));
}

/** The calendar day after `day` (YYYY-MM-DD), whatever zone the day is reckoned in. */
export function nextCalendarDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

/** `value`'s canonical IANA name (e.g. "Australia/Melbourne"), or null when it names no time zone. */
export function canonicalTimeZone(value: string): string | null {
  try {
    return new Intl.DateTimeFormat('en-AU', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** Today in Australia/Sydney: SleekDrops' day, for the callers that are not yet platform-aware. */
export function todayInSydney(): string {
  return todayIn('Australia/Sydney');
}

/**
 * How one beat writes, as instructions a writer can actually follow.
 *
 * "Write in Mira's voice" produces the same prose as no instruction at all,
 * because a one-line persona carries no information about sentences. These
 * four fields do: a rhythm to imitate, words to reach for and words to avoid,
 * the question this beat always asks of a product, and a paragraph whose
 * texture the draft is matched against.
 */
export interface AuthorVoice {
  /** Sentence-rhythm habits - lengths, openings, where this beat breaks. */
  rhythm: string;
  /** The vocabulary this beat reaches for, and what it will not write. */
  vocabulary: string;
  /** What it cares about - the thing it checks on every product, always. */
  cares: string;
  /** A paragraph in this voice. The writer matches its texture, not its subject. */
  specimen: string;
}

/**
 * The one byline the pipeline publishes under.
 *
 * A named desk or a "staff" byline is a promise that a staffed team stands
 * behind it, and a masthead whose team does not exist is what the publisher
 * policies call misrepresentation - the Sports Illustrated and CNET failures
 * both sit here. So there is one accountable entity on every piece, and the
 * beat is a label on that byline rather than a second masthead. Nothing in
 * this registry claims a person, a credential or hands-on testing.
 */
export const BYLINE_NAME = 'SleekDrops Editorial Team';

/** One beat of the editorial team: a voice to write in and a tag on the byline. */
export interface AuthorProfile {
  id: string;
  /** The beat tag shown beside the byline. Empty on the house voice. */
  label: string;
  /** What this beat covers, for the prompts. */
  beat: string;
  /** Categories this beat owns. Empty means it covers everything (the fallback). */
  covers: readonly string[];
  voice: AuthorVoice;
}

/** How a piece is attributed: the team, tagged with the beat that wrote it. */
export function bylineFor(author: AuthorProfile, bylineName: string = BYLINE_NAME): string {
  return author.label ? `${bylineName} - ${author.label}` : bylineName;
}

/**
 * The beat voices a piece may be commissioned in.
 *
 * What separates them is what a masthead actually separates - a beat and a
 * house voice - which is enough for the choice to change the prose while the
 * byline stays one accountable team. The `desk` id is the house voice and
 * keeps its name because published posts and /author/desk already carry it.
 */
export const AUTHORS: readonly AuthorProfile[] = [
  {
    id: 'desk',
    label: '',
    beat: 'Research-led product coverage across Tech, Home, Fashion, Health, Finance and Travel',
    covers: [],
    voice: {
      rhythm:
        'Medium sentences, 12-22 words, broken by a short one when a verdict lands. Paragraphs of two or three sentences. Never opens two consecutive paragraphs the same way.',
      vocabulary:
        'Plain nouns and concrete verbs. Says "costs", "breaks", "fits" rather than "delivers", "offers", "provides". Writes "we could not confirm" instead of hedging with adverbs.',
      cares:
        'Whether the evidence actually supports the recommendation, and saying plainly where it runs out.',
      specimen:
        'The V15 is the one to buy if your floors are mostly hard. Choice measured 210AW on the high setting in 2026, and the run time holds up for a two-bedroom flat. Past that it stops being sensible: owners on ProductReview report the battery down to nine minutes by the second year, on 37 of 412 reviews. Carpet-heavy houses should look at the mains-powered options instead.',
    },
  },
  {
    id: 'tech',
    label: 'Tech',
    beat: 'Audio, computing, mobile, wearables and smart-home hardware',
    covers: ['Tech'],
    voice: {
      rhythm:
        'Short and declarative. Most sentences under 15 words, with an occasional long one that carries a full spec. Opens sections with the number, not the wind-up.',
      vocabulary:
        'Names chipsets, codecs, standards and model numbers on first mention. Uses the measured unit every time (AW, dB, nits, mAh). Never writes "powerful", "fast" or "premium" without the figure beside it.',
      cares:
        'Whether a spec claim survives contact with a measurement, and which of two near-identical models is the one actually on sale here.',
      specimen:
        'The XM6 runs the QN3 processor and LDAC. Sony rates it at 30 hours with ANC on; RTINGS measured 28.5 in 2026, which is close enough to trust. The XM5 is the same headphone minus the new processor, and it is regularly A$120 less. If you are not listening on a hi-res source, the older one is the better buy and nothing about the spec sheet argues otherwise.',
    },
  },
  {
    id: 'home',
    label: 'Home',
    beat: 'Kitchen, cleaning, furniture and everything that has to survive daily use',
    covers: ['Home', 'Fashion'],
    voice: {
      rhythm:
        'Longer, plainer sentences that run 18-28 words, cut by a blunt five-word judgement. Reads like someone talking across a kitchen bench.',
      vocabulary:
        'Domestic and physical: what it weighs, what it sounds like at 7am, what the filter costs to replace. Avoids trade jargon; explains a spec in what it does rather than what it is.',
      cares:
        'What the thing is like to live with after six months - the seals, the filters, the bit that always goes first.',
      specimen:
        'Air fryers are mostly the same box with a different fan, and the part that decides whether you keep using one is the basket coating. Owners report it flaking on the cheaper Kmart units inside a year, on 61 of 890 ProductReview entries. The Ninja costs more and its basket is heavier to lift out one-handed, which matters if you are draining hot oil over a sink. That trade is the whole decision.',
    },
  },
  {
    id: 'value',
    label: 'Value',
    beat: 'Price, warranty, running costs and the money side of Health, Finance and Travel buys',
    covers: ['Finance', 'Travel', 'Health'],
    voice: {
      rhythm:
        'Arithmetic in the prose. Sentences build to a figure and stop there. Frequent two-sentence paragraphs, the second one the sum.',
      vocabulary:
        'Money words used precisely: RRP, street price, cost per year, excess, warranty term. Never "affordable", "budget-friendly" or "great value" - a dollar figure instead.',
      cares:
        'What the thing costs over its life rather than at the till, and what the warranty actually covers when it fails.',
      specimen:
        'The RRP is A$399 and Philips warrants it for two years. Replacement heads are A$45 for a pack of four and the manual says to change them quarterly, so budget A$45 a year on top. Over the warranty term that is A$489 all in. The A$199 model takes the same heads, which makes the gap A$200 for a pressure sensor and a travel case.',
    },
  },
];

/**
 * The voices each platform writes in, keyed by platform id. SleekDrops writes
 * in the beats above; a platform with voices of its own declares them in its
 * platform/<brand>/ module and is listed here.
 */
const PLATFORM_VOICES: ReadonlyMap<string, readonly AuthorProfile[]> = new Map([
  [PEAKODDS_PLATFORM_ID, PUNTERGANG_VOICES],
]);

/** Every voice id any platform publishes under - what frontmatter may carry. */
const VOICE_IDS = [...AUTHORS, ...[...PLATFORM_VOICES.values()].flat()].map((voice) => voice.id);

/** The voices a platform's angle stage may commission a piece in. */
export function voicesFor(platform: Pick<Platform, 'id'>): readonly AuthorProfile[] {
  return PLATFORM_VOICES.get(platform.id) ?? AUTHORS;
}

/**
 * The platform's voice with this id, or null. Ids come out of a model and out
 * of stored briefs, so nothing is assumed - and the lookup is scoped to the
 * platform, so one platform's beat never selects another platform's voice.
 */
export function voiceById(platform: Pick<Platform, 'id'>, id: unknown): AuthorProfile | null {
  return voicesFor(platform).find((voice) => voice.id === id) ?? null;
}

/**
 * The voice recorded on a piece, or else the platform's voice that owns the
 * category, deterministically. A beat match beats defaulting everything to the
 * house voice, which is how every piece ended up sounding the same in the
 * first place.
 */
export function voiceFor(platform: Pick<Platform, 'id'>, id: unknown, category: string): AuthorProfile {
  const voices = voicesFor(platform);
  return (
    voiceById(platform, id) ??
    voices.find((voice) => voice.covers.includes(category)) ??
    voices.find((voice) => voice.covers.length === 0) ??
    voices[0]
  );
}

/**
 * A source behind the article: one row of the visible sources block, and one
 * `citation` node in the page's JSON-LD.
 *
 * `date` is whatever precision the source itself publishes - a spec sheet
 * dated to the day, a lab test dated to the month, a standard dated to the
 * year - because rounding a year up to a day is an invented fact. `tier` says
 * what kind of evidence it is, 'unknown' included: a source the researcher
 * could not place is shown as such rather than quietly promoted.
 *
 * `publisher` stays optional so the posts already published keep validating; the
 * assembler always writes one (sources.ts falls back to the hostname).
 */
const sourceDate = () =>
  z.string().refine(isCalendarDate, { message: 'must be a date the calendar has, as YYYY, YYYY-MM or YYYY-MM-DD' });

/**
 * Whether a string is a URL a reader could safely be linked to, and open.
 *
 * `z.string().url()` is not this check: it accepts `javascript:` and `data:`,
 * so a schema that only calls it hands a click-to-execute href to whatever
 * renders the field. Every claim and launch URL below is rendered as an `href`
 * on the published page, and all of them originate in search-result text nobody
 * controls - so the scheme is checked here rather than assumed.
 */
export function isWebUrl(value: string): boolean {
  return siteUrl(value) !== null;
}

/**
 * An ISO 8601 date-time with an explicit UTC offset ("2026-07-18T19:35:00+10:00"),
 * as a timestamp - or null for anything else. A time without its offset is a
 * guess about which day it is somewhere, so it is not accepted as a time.
 */
export function parseOffsetTimestamp(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    return null;
  }
  const at = new Date(trimmed);
  return Number.isNaN(at.getTime()) ? null : at;
}

const webUrl = () => z.string().url().refine(isWebUrl, { message: 'must be an http(s) URL on a site a reader can open' });

export const sourceSchema = z.object({
  // As the assembler lists it: the scheme is checked, and a row of older research keeps its place, also when nobody can open it.
  url: z.string().url().refine((url) => parseSourceUrl(url) !== null, { message: 'must be an http(s) URL' }),
  publisher: z.string().min(1).optional(),
  date: sourceDate().optional(),
  tier: z.enum(SOURCE_TIERS).optional(),
  // What this source measured, when it measured something. Additive: a post
  // assembled before the researcher recorded measurements carries none of
  // these and renders exactly as it did.
  /** What was measured: "Peak brightness", "Battery life, screen-on". */
  metric: z.string().min(1).optional(),
  /** The figure, as the source published it. */
  measured: z.string().min(1).optional(),
  /** The protocol behind the figure - what makes it checkable. */
  conditions: z.string().min(1).optional(),
  /** A figure this source has since corrected away from, shown beside the current one. */
  withdrawn: z.string().min(1).optional(),
});

/**
 * One headline figure, and where its number came from.
 *
 * The tier is what the page prints beside the figure: we measured it,
 * somebody independent measured it, the maker claims it and nobody has
 * checked, or it is context about a brand rather than about this model.
 */
export const claimSchema = z.object({
  subject: z.string().min(1),
  goSlug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  metric: z.string().min(1),
  tier: z.enum(CLAIM_TIERS),
  value: z.string().min(1),
  /** Who produced the figure. Never optional: an unattributed number is the fault. */
  attribution: z.string().min(1),
  conditions: z.string().min(1).optional(),
  date: sourceDate().optional(),
  sourceUrl: webUrl().optional(),
  /** What the source's result actually covers - load-bearing for cohort raters. */
  covers: z.string().min(1).optional(),
  withdrawn: z.string().min(1).optional(),
  /** The maker's figure for the same metric, kept beside the measured one. */
  claimed: z
    .object({
      value: z.string().min(1),
      by: z.string().min(1),
      conditions: z.string().min(1).optional(),
      sourceUrl: webUrl().optional(),
    })
    .optional(),
});

/** The release this piece was written against, when it was written at launch. */
export const launchSchema = z.object({
  product: z.string().min(1),
  releaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sourceUrl: webUrl().optional(),
});

/** How the unit under review was obtained - the ACCC's most-missed disclosure. */
export const reviewUnitSchema = z.object({
  acquisition: z.enum(['retail', 'loan', 'none']),
  supplier: z.string().min(1).optional(),
  paid: z.string().min(1).optional(),
  /** Month and year the loan unit went back - exact enough to check, cheap to keep true. */
  returned: sourceDate().optional(),
});

/**
 * The trust vocabulary a review's `product` carries on the site, mirrored from
 * apps/sleekdrops/src/lib/trust.ts. The pipeline writes no reviews, so no schema here
 * parses a product; these are the values a row must use if it ever does, and
 * contract.test.ts asserts they match the site's.
 */
export const METHOD_VERSIONS = ['1.0'] as const;
/** How the product was assessed. `reviewUnit.acquisition` keeps its own retail / loan / none. */
export const PROVENANCES = ['retail', 'brand-sample', 'not-hands-on'] as const;
export const BADGE_KINDS = ['review-score', 'honest-negative', 'lowest-price', 'below-average'] as const;
/** The kinds that may be printed today; price history stays off until it is collected. */
export const ENABLED_BADGE_KINDS = ['review-score', 'honest-negative'] as const;
/** How far a weighted sub-score breakdown may sit from the headline rating. */
export const SUB_SCORE_TOLERANCE = 0.05;

/**
 * The offer behind a pick: a price somebody saw on a named day, not a price
 * anything is polling.
 *
 * A launch-window SKU has no feed row and cannot be read through the Product
 * Advertising API, so `asAt` is not decoration - it is the difference between
 * quoting an RRP and misstating a live price. The merchant URL never appears
 * here: the page's only destination is the /go/ hop.
 */
export const pickOfferSchema = z.object({
  /** Formatted for the reader, e.g. "A$2,899". */
  price: z.string().min(1),
  currency: z.string().min(1),
  /** The day the price was observed. */
  asAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  source: z.enum(['editor', 'feed', 'api']),
  /** True when the price must render as a dated RRP rather than as live. */
  stale: z.boolean(),
  merchant: z.string().min(1).optional(),
  preorder: z.boolean().optional(),
  /** When a pre-order ships - and therefore when the reader is charged. */
  releaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/**
 * A product the article recommends, one per /go/ slug the body actually links.
 * Becomes an ItemList -> Product node on guides and roundups.
 */
export const pickSchema = z.object({
  name: z.string().min(1),
  brand: z.string().min(1).optional(),
  /**
   * As the dossier stated it, e.g. "A$229", or the attached offer's price when
   * one exists. The site parses the digits out of it into the pick's
   * `offers.price`, quoted in `currency` - see `offerNode` in
   * apps/sleekdrops/src/lib/seo.ts.
   */
  price: z.string().min(1).optional(),
  goSlug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  /** "Best overall", "Best value" - an editorial award, refused on tier 3 alone. */
  badge: z.string().min(1).optional(),
  /**
   * The standing evidence chip every pick carries, so no slot is ever empty.
   * An empty badge position beside a filled one reads as a defect in the
   * product; a filled one that says "researched, not tested" reads as a fact
   * about our evidence, which is what it is.
   */
  evidence: z.enum(['tested', 'researched']).optional(),
  /** The attached offer, when the product carries one. */
  offer: pickOfferSchema.optional(),
});

export const frontmatterSchema = z.object({
  title: z.string().min(1),
  dek: z.string().min(1),
  /** One of the publishing platform's categories - checked by validateArticle. */
  category: z.string().min(1),
  /** One of the publishing platform's post types - checked by validateArticle. */
  postType: z.string().min(1),
  kind: z.string().optional(),
  /** One of the publishing platform's voices - checked by validateArticle. */
  author: z.enum(VOICE_IDS as [string, ...string[]]),
  tags: z.array(z.string()).min(1),
  pubDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  updatedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /**
   * When the piece was last checked against its sources. Distinct from
   * pubDate and updatedDate, and optional because every post published before
   * the assembler stamped one carries none.
   */
  lastReviewed: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  readTime: z.number().int().positive(),
  cover: z.enum(['fill-1', 'fill-2', 'fill-3', 'fill-4', 'fill-5', 'fill-6', 'fill-7', 'fill-8']),
  heroImage: z.string().url().optional(),
  heroAlt: z.string().optional(),
  // Structured-data inputs. All optional: every post published before this
  // existed carries none of them and must keep validating.
  sources: z.array(sourceSchema).optional(),
  entities: z.array(z.string().min(1)).optional(),
  picks: z.array(pickSchema).optional(),
  /** The tier-labelled figures the page prints. */
  claims: z.array(claimSchema).optional(),
  /** Set only on a piece written inside a product's launch window. */
  launch: launchSchema.optional(),
  /** How we got the unit, including when there was none. */
  reviewUnit: reviewUnitSchema.optional(),
  currency: z.string().min(1).default(HOME_CURRENCY),
  featured: z.boolean().default(false),
  draft: z.boolean().default(false),
});

export type Frontmatter = z.infer<typeof frontmatterSchema>;

/** The hero image stored frontmatter carries; null when it carries none that can be published. */
export function storedHeroImage(frontmatter: Record<string, unknown> | null): string | null {
  const heroImage = frontmatterSchema.shape.heroImage.safeParse(frontmatter?.heroImage);
  return heroImage.success ? (heroImage.data ?? null) : null;
}

/** The hero alt text stored frontmatter carries; null when it carries none. */
export function storedHeroAlt(frontmatter: Record<string, unknown> | null): string | null {
  const heroAlt = frontmatterSchema.shape.heroAlt.safeParse(frontmatter?.heroAlt);
  return heroAlt.success ? (heroAlt.data ?? null) : null;
}

/** The facts a page prints beside its body, and its sources. */
export type PageFacts = Pick<Frontmatter, 'picks' | 'claims' | 'launch' | 'sources'>;

/** Those facts as a stored frontmatter has them, without a field that is missing or breaks this contract. */
export function storedPageFacts(frontmatter: Record<string, unknown> | null): PageFacts {
  const { picks, claims, launch, sources } = frontmatterSchema.shape;
  return {
    picks: picks.safeParse(frontmatter?.picks).data,
    claims: claims.safeParse(frontmatter?.claims).data,
    launch: launch.safeParse(frontmatter?.launch).data,
    sources: sources.safeParse(frontmatter?.sources).data,
  };
}

export const ASIN_RE = /^[A-Z0-9]{10}$/;

// regions_json rides through affiliate_links → fetch-content.mjs → the /go/ resolver, which
// spreads it into the link entry. Structured keys (network/search/asins) drive
// the region-aware Amazon builder; any other key is a per-region literal URL.
export const affiliateRegionsSchema = z
  .object({
    network: z.literal('amazon').optional(),
    search: z.string().min(1).optional(),
    asins: z.record(z.string().regex(ASIN_RE)).optional(),
  })
  .catchall(z.string().url());

export const affiliateLinkSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  default_url: z.string().url(),
  regions_json: affiliateRegionsSchema.nullable().optional(),
  note: z.string().optional(),
  /** Rebuilt from the draft, with no dossier product behind it (see AffiliateLinkRow). */
  healed: z.boolean().optional(),
  /** Destination taken from an attached offer record (see AffiliateLinkRow). */
  manual: z.boolean().optional(),
});

export type AffiliateLink = z.infer<typeof affiliateLinkSchema>;

// Same regexes the site build enforces (fetch-content.mjs).
export const RAW_MERCHANT = /(amazon\.[a-z.]+\/(dp|gp\/product)\/|amzn\.to\/|[?&]tag=)/i;
// Mirrors apps/peakodds/src/lib/unresolved-go-links.ts
export const GO_LINK = /\/go\/([a-z0-9]+(?:-[a-z0-9]+)*)/g;

// ---------------------------------------------------------------------------
// Approved merchants. Amazon is currently the ONLY network we're enrolled in;
// an affiliate row pointing anywhere else is a contract violation (this is
// what let a news.com.au URL slip into production once). Mirrors the region
// model in apps/sleekdrops/functions/_lib/affiliates.mjs — the resolver owns the
// storefront hosts + Associates tags, the pipeline only ships ASINs/searches.
// ---------------------------------------------------------------------------
export const AMAZON_MARKETPLACES = {
  au: 'www.amazon.com.au',
  us: 'www.amazon.com',
} as const;
export type AmazonRegion = keyof typeof AMAZON_MARKETPLACES;
/** Primary audience market — search fallbacks and default_url use this. */
export const HOME_REGION: AmazonRegion = 'au';

/** Parse an Amazon PRODUCT url into its marketplace + ASIN, else null. */
export function parseAmazonUrl(url: string): { region: AmazonRegion; asin: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.replace(/^www\./, '');
  const region = (Object.entries(AMAZON_MARKETPLACES) as Array<[AmazonRegion, string]>).find(
    ([, h]) => h.replace(/^www\./, '') === host,
  )?.[0];
  if (!region) return null;
  const m = parsed.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?]|$)/i);
  if (!m) return null;
  return { region, asin: m[1].toUpperCase() };
}

/**
 * Amazon search-results URL — the "never 404s" destination. Deliberately
 * carries NO Associates tag: tags are per-marketplace credentials owned by
 * the redirect resolver (functions/_lib/affiliates.mjs), never stored in data.
 */
export function amazonSearchUrl(term: string, region: AmazonRegion = HOME_REGION): string {
  return `https://${AMAZON_MARKETPLACES[region]}/s?k=${encodeURIComponent(term)}`;
}

/** True when a URL points at an approved merchant (any Amazon marketplace we use). */
export function isApprovedMerchantUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return Object.values(AMAZON_MARKETPLACES).some((h) => h.replace(/^www\./, '') === host);
  } catch {
    return false;
  }
}

/**
 * What is still wrong with a destination a human attached by hand.
 *
 * The merchant allowlist does not apply (see `validateArticle`), but two rules
 * do: https, because a network may refuse to attribute a click that went out
 * over plain http, and no `tag=` parameter, because an Associates tag is a
 * per-marketplace credential the redirect resolver owns and one pasted into a
 * stored row outlives the account it belongs to.
 */
export function manualDestinationProblems(slug: string, url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [`/go/${slug}: the attached offer URL is not a URL: ${url}`];
  }
  const problems: string[] = [];
  if (parsed.protocol !== 'https:') {
    problems.push(`/go/${slug}: the attached offer URL must be https: ${url}`);
  }
  if (parsed.searchParams.has('tag')) {
    problems.push(
      `/go/${slug}: the attached offer URL carries an Associates tag - the resolver adds one per marketplace`,
    );
  }
  return problems;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function goSlugsIn(body: string): string[] {
  return [...new Set([...body.matchAll(GO_LINK)].map((m) => m[1]))];
}

/** What may follow a slug without extending it, in GO_LINK's slug grammar. */
const GO_SLUG_END = '(?![a-z0-9]|-[a-z0-9])';

/**
 * The body with every link to one /go/ slug removed: a markdown link keeps its
 * anchor text, a bare mention goes. A longer slug that starts with this one is
 * a different link and stays.
 */
export function withoutGoLink(body: string, slug: string): string {
  return body
    .replace(new RegExp(`\\[([^\\]]*)\\]\\(/go/${slug}${GO_SLUG_END}\\)`, 'g'), '$1')
    .replace(new RegExp(`/go/${slug}${GO_SLUG_END}`, 'g'), '');
}

/** A markdown link whose destination is a /go/ slug, with its anchor text. */
const GO_MARKDOWN_LINK = /\[([^\]]+)\]\(\/go\/([a-z0-9]+(?:-[a-z0-9]+)*)\)/g;

/**
 * Words that shop rather than name. A phrase built only from these ("check the
 * price on Amazon AU", "our top pick") points at a product without ever saying
 * which one, so there is nothing in it to rebuild a destination from.
 *
 * This is the second filter, not the first: what a phrase is *about* is
 * decided by the slug it links (see `namingAnchor`). The list only has to
 * settle phrases with no slug to measure against.
 */
const SHOPPING_WORDS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'it', 'one', 'here', 'now', 'today',
  'todays', 'we', 'our', 'ours', 'us', 'you', 'your', 'yours', 'where', 'which', 'what',
  'see', 'check', 'view', 'buy', 'shop', 'get', 'grab', 'find', 'compare', 'click', 'order',
  'browse', 'read', 'pick', 'picks', 'top', 'option', 'options', 'model', 'review', 'reviews',
  'price', 'prices', 'pricing', 'cost', 'deal', 'deals', 'offer', 'offers', 'link', 'sale',
  'links', 'more', 'details', 'latest', 'current', 'new', 'best', 'cheapest', 'lowest', 'full',
  'out', 'on', 'at', 'in', 'for', 'from', 'to', 'and', 'or', 'amazon', 'store', 'online',
  'available', 'availability', 'stock',
  // Marketplace qualifiers. The link contract tells the writer to say where a
  // CTA goes ("view at Amazon AU"), so these ride along on shopping phrases.
  'com', 'au', 'uk', 'nz', 'ca', 'de',
]);

/** The words of a phrase that could be naming a product rather than a click. */
function namingWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.replace(/[^\p{L}]/gu, '').length >= 2 && !SHOPPING_WORDS.has(word));
}

export interface GoLinkSearchTerm {
  /** What to search Amazon for. */
  term: string;
  /** Where it was read from - the provenance an affiliate row's note records. */
  source: 'anchor text' | 'its /go/ slug';
}

/**
 * The Amazon search term each /go/ *link* in the body is worth, keyed by slug.
 *
 * This is what lets a link with no dossier product behind it be rebuilt rather
 * than deleted: a name is the only input a search destination needs, and the
 * body carries the name twice - in the words the writer put on the link, and
 * in the slug itself, which is that name kebab-cased.
 *
 * A bare `/go/` mention with no anchor around it is absent: there is no link
 * for a reader to follow there, so there is nothing to heal.
 */
export function goLinkSearchTerms(body: string): Map<string, GoLinkSearchTerm> {
  const anchorsBySlug = new Map<string, string[]>();
  for (const [, anchor, slug] of body.matchAll(GO_MARKDOWN_LINK)) {
    anchorsBySlug.set(slug, [...(anchorsBySlug.get(slug) ?? []), anchor]);
  }

  const terms = new Map<string, GoLinkSearchTerm>();
  for (const [slug, anchors] of anchorsBySlug) {
    const anchor = namingAnchor(anchors, slug);
    if (anchor) terms.set(slug, { term: anchor, source: 'anchor text' });
    else if (namingWords(slug).length > 0) {
      terms.set(slug, { term: slug.split('-').join(' '), source: 'its /go/ slug' });
    }
  }
  return terms;
}

/**
 * The anchor that names the slug's product best, or '' when none of them does.
 *
 * A word the anchor and the slug share is the anchor talking about the product
 * rather than about the click, and that - not a list of call-to-action
 * phrasings to exclude - is the test. The link contract prescribes the
 * phrasings (linkPlacementRules: "Check price on Amazon" table cells, "See
 * today's price on Amazon" CTAs, "view at Amazon AU"), so an anchor filter
 * would be excluding exactly what the writer was told to produce, and an
 * Amazon search for those words lands the reader on a page about nothing.
 *
 * Where several links share a slug - a comparison-table cell, a section CTA,
 * the name in the prose - the anchor sharing the most of the slug's words
 * wins, whichever came first in the body.
 *
 * The winner is kept whole (minus markdown emphasis) rather than reduced to
 * the words it shares: the writer's own phrasing searches better than anything
 * a word filter would leave behind.
 */
function namingAnchor(anchors: string[], slug: string): string {
  const named = new Set(namingWords(slug));
  let best = '';
  let bestShared = 0;
  for (const anchor of anchors) {
    const text = plainAnchor(anchor);
    const shared = new Set(namingWords(text).filter((word) => named.has(word))).size;
    if (shared > bestShared) {
      best = text;
      bestShared = shared;
    }
  }
  return best;
}

/** Anchor text as a reader sees it: no markdown emphasis, no edge punctuation. */
function plainAnchor(anchor: string): string {
  return anchor
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})]+$/gu, '');
}

export function estimateReadTime(body: string): number {
  const words = body.split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}

/** Deterministic cover art choice so re-runs don't churn. */
export function pickCover(slug: string): Frontmatter['cover'] {
  let hash = 0;
  for (const ch of slug) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `fill-${(hash % 8) + 1}` as Frontmatter['cover'];
}

/**
 * Deterministic pre-publish validation (never trust the LLM on this):
 * returns a list of problems, empty when the article is safe to publish.
 */
export function validateArticle(
  body: string,
  frontmatter: unknown,
  links: unknown[],
  platform: Platform,
): string[] {
  const problems: string[] = [];

  const fm = frontmatterSchema.safeParse(frontmatter);
  if (!fm.success) {
    problems.push(...fm.error.issues.map((i) => `frontmatter.${i.path.join('.')}: ${i.message}`));
  } else {
    // The platform's own lists, not a site-wide enum: a category or post type
    // is only valid for the platform publishing the piece.
    if (!platform.categories.includes(fm.data.category)) {
      problems.push(
        `frontmatter.category: "${fm.data.category}" is not a ${platform.name} category (${platform.categories.join(', ')})`,
      );
    }
    if (!platform.postTypes.includes(fm.data.postType)) {
      problems.push(
        `frontmatter.postType: "${fm.data.postType}" is not a ${platform.name} post type (${platform.postTypes.join(', ')})`,
      );
    }
    if (!voiceById(platform, fm.data.author)) {
      problems.push(
        `frontmatter.author: "${fm.data.author}" is not a ${platform.name} voice (${voicesFor(platform).map((voice) => voice.id).join(', ')})`,
      );
    }
  }

  const parsedLinks: AffiliateLink[] = [];
  for (const link of links) {
    const parsed = affiliateLinkSchema.safeParse(link);
    if (parsed.success) parsedLinks.push(parsed.data);
    else problems.push(`affiliate link invalid: ${JSON.stringify(link).slice(0, 120)}`);
  }

  // Merchant allowlist — every destination the pipeline builds for itself must
  // be an approved marketplace. The allowlist is there because nothing in the
  // pipeline is in a position to judge a URL (it is what let a news.com.au link
  // reach production once), and that argument does not reach a destination an
  // editor attached by hand: a launch-window product is monetised through
  // whichever advertiser program carries it on announcement day, which is
  // routinely not Amazon. So a manual row is held to the rules that still
  // apply - https, and no credential baked into the data.
  for (const link of parsedLinks) {
    if (link.manual) {
      problems.push(...manualDestinationProblems(link.slug, link.default_url));
    } else if (!isApprovedMerchantUrl(link.default_url)) {
      problems.push(`/go/${link.slug}: default_url is not an approved merchant (Amazon only): ${link.default_url}`);
    }
    // Per-region literals are always pipeline-built, manual row or not.
    for (const [key, value] of Object.entries(link.regions_json ?? {})) {
      if (['network', 'search', 'asins'].includes(key)) continue;
      if (typeof value === 'string' && !isApprovedMerchantUrl(value)) {
        problems.push(`/go/${link.slug}: region "${key}" URL is not an approved merchant: ${value}`);
      }
    }
  }

  if (RAW_MERCHANT.test(body)) {
    problems.push('body contains a raw merchant URL — every outbound link must be /go/<slug>');
  }
  const linkSlugs = new Set(parsedLinks.map((l) => l.slug));
  for (const slug of goSlugsIn(body)) {
    if (!linkSlugs.has(slug)) {
      problems.push(`/go/${slug} has no matching affiliate link row`);
    }
  }
  // The two evidence rules that are not allowed to be advice to a model. They
  // run on the parsed frontmatter, so a claim or a badge that reached here by
  // any route - a fresh assembly, a re-assembly, an operator edit - meets them.
  if (fm.success) {
    problems.push(...claimProblems(fm.data.claims ?? [], fm.data.picks ?? []));
  }
  return problems;
}
