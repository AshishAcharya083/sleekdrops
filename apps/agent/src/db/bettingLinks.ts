// Betting-app links: the affiliate_links rows staff manage by hand for a site
// that earns through betting links (PeakOdds). A row is one of them when it
// carries a partner_name; the pipeline's and Amazon's rows never do, so they
// are neither listed nor editable here.
//
// Every statement names the platform: affiliate_links is shared by every site
// and keyed by (platform_id, slug), and another site's row of the same slug
// must answer exactly like a missing one.
//
// A betting link can also carry an offer for the site's offer spaces: an
// offer line, a promo code, a T&Cs line, its last day (ends_on) and the spaces
// it appears in. ends_on is stored as expires_at = ends_on + 1 day, so the
// /go/ redirect keeps the link working through the offer's last day.
import { z } from 'zod';
import { editionToday } from '../agents/context.js';
import { isWebUrl, manualDestinationProblems } from '../content/contract.js';
import { GO_SLUG } from '../content/offers.js';
import { describeIssue } from '../lib/inputIssue.js';
import type { Edition, Platform } from '../platform/types.js';
import { publishedPostsLinking } from '../tools/contentStore.js';
import { q, withTransaction } from './pool.js';

// Mirrors apps/peakodds/src/lib/offers.ts (OFFER_PLACEMENTS /
// OFFER_PLACEMENT_CAPACITY): the site fills each space up to its capacity in
// the order the ad-slot summary counts. Both sides' tests pin the same literals.
/** The offer spaces of a betting site: Home offers board, Match preview rail, End of guides. */
export const OFFER_PLACEMENTS = ['home', 'preview_rail', 'guide_end'] as const;

export type OfferPlacement = (typeof OFFER_PLACEMENTS)[number];

export function isOfferPlacement(value: unknown): value is OfferPlacement {
  return typeof value === 'string' && (OFFER_PLACEMENTS as readonly string[]).includes(value);
}

/** How many offers each space shows at once. */
export const OFFER_PLACEMENT_CAPACITY: Readonly<Record<OfferPlacement, number>> = {
  home: 3,
  preview_rail: 1,
  guide_end: 2,
};

/** The offer's last day as 'YYYY-MM-DD': the day before the link's expires_at, or NULL. */
export const BETTING_LINK_ENDS_ON_SQL = "to_char(expires_at - 1, 'YYYY-MM-DD')";

/** The columns a betting-link reply carries. */
export const BETTING_LINK_COLUMNS =
  'slug, partner_name, default_url, edition_id, offer_title, promo_code, terms, placements, ' +
  `${BETTING_LINK_ENDS_ON_SQL} AS ends_on, created_at, updated_at`;

/** A link's offer, as stored and replied. A link with no offer has every field null and no placements. */
export interface BettingLinkOffer {
  offer_title: string | null;
  promo_code: string | null;
  terms: string | null;
  placements: OfferPlacement[];
  /** The offer's last day, inclusive, as 'YYYY-MM-DD' in the link's edition; null when it never ends. */
  ends_on: string | null;
}

export interface BettingLink extends BettingLinkOffer {
  slug: string;
  partner_name: string;
  default_url: string;
  /** NULL only on a row edited outside the panel to serve every edition. */
  edition_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export const BETTING_LINKS_UNAVAILABLE_ERROR = 'this site does not earn through betting links';
export const BETTING_LINK_SLUG_TAKEN_ERROR = 'this site already has a /go/ link with that slug';
export const BETTING_LINK_IN_USE_ERROR = 'published posts still link to it';
export const BETTING_LINK_GO_DESTINATION_ERROR = 'must not point at a /go/ link';
export const BETTING_LINK_HTTPS_ERROR = 'must be an https address';
export const BETTING_LINK_TAGGED_DESTINATION_ERROR = 'must not carry an Amazon Associates tag';
export const BETTING_LINK_PROMO_CODE_FORMAT_ERROR = 'must be 1-24 letters, digits and hyphens';
export const BETTING_LINK_REPEATED_PLACEMENT_ERROR = 'must not list an offer space twice';
export const BETTING_LINK_ENDS_ON_FORMAT_ERROR = 'must be a calendar date as YYYY-MM-DD';
export const BETTING_LINK_ENDS_ON_TOO_LATE_ERROR = 'must be on or before 9999-12-30; leave it empty for an offer that never ends';
export const BETTING_LINK_ENDS_ON_PAST_ERROR = "must not be before today in the link's edition";
export const BETTING_LINK_PROMO_CODE_NEEDS_OFFER_ERROR = 'a promo code needs an offer line and a T&Cs line';
export const BETTING_LINK_PLACEMENTS_NEED_OFFER_ERROR = 'offer spaces need an offer line and a T&Cs line';
export const BETTING_LINK_OFFER_NEEDS_TERMS_ERROR = 'an offer line needs a T&Cs line';

/** A betting-link request the operator can correct, with the status it answers. */
export class BettingLinkError extends Error {
  readonly status: 400 | 409;

  constructor(status: 400 | 409, message: string) {
    super(message);
    this.name = 'BettingLinkError';
    this.status = status;
  }
}

/**
 * Whether an affiliate_links row (by its `alias`) is a link staff manage here
 * rather than one the pipeline or the Amazon flow wrote.
 */
export const bettingLinkRowSql = (alias = 'affiliate_links'): string => `${alias}.partner_name IS NOT NULL`;

export const managesBettingLinks = (platform: Pick<Platform, 'monetisation'>): boolean =>
  platform.monetisation === 'betting';

/** Refuse a betting-link request from a site that earns some other way. */
export function requireBettingLinks(platform: Pick<Platform, 'monetisation'>): void {
  if (!managesBettingLinks(platform)) throw new BettingLinkError(409, BETTING_LINKS_UNAVAILABLE_ERROR);
}

// Mirrors apps/peakodds/src/lib/go-redirect.ts (the slug the redirect resolves)
// and apps/admin/src/betting-links.ts (bettingLinkErrors). Each side's sibling
// test pins the same valid and invalid slug examples.
const slugSchema = z
  .string()
  .min(2)
  .max(80)
  .regex(GO_SLUG, 'must be lowercase letters and digits joined by hyphens');

/** The fields a create and an edit both set; the slug never changes after create. */
function linkFieldsSchema(platform: Pick<Platform, 'editions'>) {
  const editionIds = platform.editions.map((edition) => edition.id);
  return z.object({
    partner_name: z.string().trim().min(1).max(80),
    default_url: z
      .string()
      .trim()
      .refine(isWebUrl, 'must be a web address')
      .refine((url) => !isWebUrl(url) || new URL(url).protocol === 'https:', BETTING_LINK_HTTPS_ERROR)
      // With https settled, the only other manual-destination problem is a tag.
      .refine(
        (url) => !isWebUrl(url) || manualDestinationProblems('', url).length === 0,
        BETTING_LINK_TAGGED_DESTINATION_ERROR,
      )
      .refine((url) => !isWebUrl(url) || !new URL(url).pathname.startsWith('/go/'), BETTING_LINK_GO_DESTINATION_ERROR),
    edition_id: z.string().refine((id) => editionIds.includes(id), `must be one of ${editionIds.join(', ')}`),
  });
}

const PROMO_CODE = /^[A-Z0-9-]{1,24}$/;
const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
// expires_at is ends_on + 1 day and must keep a four-digit year: Postgres
// would store 10000-01-01, which PunterGang's build cannot read.
const LATEST_ENDS_ON = '9999-12-30';

/** True for 'YYYY-MM-DD' naming a day the calendar has: not '2027-02-30'. */
function isCalendarDay(text: string): boolean {
  const match = CALENDAR_DAY.exec(text);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * The offer fields a create or an edit may send. Each is optional: on an edit
 * an omitted field keeps its stored value, and null clears it.
 */
const offerFieldsSchema = z.object({
  offer_title: z.string().trim().min(1).max(90).nullable().optional(),
  promo_code: z.string().trim().toUpperCase().regex(PROMO_CODE, BETTING_LINK_PROMO_CODE_FORMAT_ERROR).nullable().optional(),
  terms: z.string().trim().min(1).max(200).nullable().optional(),
  placements: z
    .array(z.enum(OFFER_PLACEMENTS))
    .refine((placements) => new Set(placements).size === placements.length, BETTING_LINK_REPEATED_PLACEMENT_ERROR)
    .nullable()
    .optional(),
  ends_on: z
    .string()
    .refine(isCalendarDay, BETTING_LINK_ENDS_ON_FORMAT_ERROR)
    .refine((day) => !isCalendarDay(day) || day <= LATEST_ENDS_ON, BETTING_LINK_ENDS_ON_TOO_LATE_ERROR)
    .nullable()
    .optional(),
});

/** The offer fields a request sent; an absent key leaves that field as it is. */
export type BettingLinkOfferPatch = z.infer<typeof offerFieldsSchema>;

export type BettingLinkFields = z.infer<ReturnType<typeof linkFieldsSchema>> & BettingLinkOfferPatch;
export type BettingLinkInput = BettingLinkFields & { slug: string };

function parsed<T>(result: z.SafeParseReturnType<unknown, T>): T {
  if (!result.success) throw new BettingLinkError(400, describeIssue('', result.error.issues[0]));
  return result.data;
}

/** A POST body, checked against the editions of the site it is for. */
export function parseBettingLinkCreate(body: unknown, platform: Pick<Platform, 'editions'>): BettingLinkInput {
  return parsed(
    linkFieldsSchema(platform).merge(offerFieldsSchema).extend({ slug: slugSchema }).strict().safeParse(body),
  );
}

/** A PUT body; a body that tries to rename the link is refused. */
export function parseBettingLinkUpdate(body: unknown, platform: Pick<Platform, 'editions'>): BettingLinkFields {
  return parsed(linkFieldsSchema(platform).merge(offerFieldsSchema).strict().safeParse(body));
}

const NO_OFFER: BettingLinkOffer = { offer_title: null, promo_code: null, terms: null, placements: [], ends_on: null };

/** `stored` with every offer field the request sent: an omitted field keeps its value, null clears it. */
function mergeOffer(stored: BettingLinkOffer, patch: BettingLinkOfferPatch): BettingLinkOffer {
  return {
    offer_title: patch.offer_title === undefined ? stored.offer_title : patch.offer_title,
    promo_code: patch.promo_code === undefined ? stored.promo_code : patch.promo_code,
    terms: patch.terms === undefined ? stored.terms : patch.terms,
    placements: patch.placements === undefined ? stored.placements : (patch.placements ?? []),
    ends_on: patch.ends_on === undefined ? stored.ends_on : patch.ends_on,
  };
}

/**
 * The earliest last day an offer may be given now: today in the link's
 * edition. A link for every edition (edition_id NULL) takes the strictest -
 * the latest of its editions' todays - so it never ends before today anywhere.
 */
export function earliestEndsOn(editions: readonly Pick<Edition, 'id' | 'timeZone'>[], editionId: string | null, now: Date): string {
  const relevant = editionId === null ? editions : editions.filter((edition) => edition.id === editionId);
  const todays = relevant.map((edition) => editionToday(edition, now));
  if (todays.length === 0) throw new Error(`no edition "${editionId}" to date the offer against`);
  return todays.reduce((latest, today) => (today > latest ? today : latest));
}

/**
 * Refuse an offer whose fields do not stand together: a promo code or an
 * offer space without an offer line and a T&Cs line, or an offer line without
 * a T&Cs line. `changedEndsOn` is the last day the request set, which must not
 * already have passed; a stored one that has passed is left alone.
 */
function checkOffer(
  offer: BettingLinkOffer,
  changedEndsOn: string | null,
  editions: readonly Pick<Edition, 'id' | 'timeZone'>[],
  editionId: string | null,
  now: Date,
): void {
  const refuse = (field: keyof BettingLinkOffer, message: string): never => {
    throw new BettingLinkError(400, describeIssue('', { code: 'custom', path: [field], message }));
  };
  const hasOfferAndTerms = offer.offer_title !== null && offer.terms !== null;
  if (offer.promo_code !== null && !hasOfferAndTerms) refuse('promo_code', BETTING_LINK_PROMO_CODE_NEEDS_OFFER_ERROR);
  if (offer.placements.length > 0 && !hasOfferAndTerms) refuse('placements', BETTING_LINK_PLACEMENTS_NEED_OFFER_ERROR);
  if (offer.offer_title !== null && offer.terms === null) refuse('terms', BETTING_LINK_OFFER_NEEDS_TERMS_ERROR);
  if (changedEndsOn !== null && changedEndsOn < earliestEndsOn(editions, editionId, now)) {
    refuse('ends_on', BETTING_LINK_ENDS_ON_PAST_ERROR);
  }
}

/** The site's betting links by edition, then partner, then slug. */
export async function listBettingLinks(platformId: string): Promise<BettingLink[]> {
  return q<BettingLink>(
    `SELECT ${BETTING_LINK_COLUMNS} FROM affiliate_links
      WHERE platform_id = $1 AND ${bettingLinkRowSql()}
      ORDER BY edition_id, partner_name, slug`,
    [platformId],
  );
}

/** The offer columns as parameters $6-$10 of an insert or update; expires_at is the day after ends_on. */
const offerParams = (offer: BettingLinkOffer): unknown[] => [
  offer.offer_title,
  offer.promo_code,
  offer.terms,
  offer.placements,
  offer.ends_on,
];

/** Add a link; a slug the site already uses for any /go/ link is refused. */
export async function createBettingLink(
  platform: Pick<Platform, 'id' | 'editions'>,
  input: BettingLinkInput,
  now: Date = new Date(),
): Promise<BettingLink> {
  const offer = mergeOffer(NO_OFFER, input);
  checkOffer(offer, offer.ends_on, platform.editions, input.edition_id, now);
  const [link] = await q<BettingLink>(
    `INSERT INTO affiliate_links
       (platform_id, slug, partner_name, default_url, edition_id,
        offer_title, promo_code, terms, placements, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10::date + 1)
     ON CONFLICT (platform_id, slug) DO NOTHING
     RETURNING ${BETTING_LINK_COLUMNS}`,
    [platform.id, input.slug, input.partner_name, input.default_url, input.edition_id, ...offerParams(offer)],
  );
  if (!link) throw new BettingLinkError(409, BETTING_LINK_SLUG_TAKEN_ERROR);
  return link;
}

/**
 * Rewrite a link's partner, destination and edition, and each offer field the
 * request sent; null when the site has no such link. The offer is checked as
 * it will be stored, so an omitted field counts at its stored value.
 */
export async function updateBettingLink(
  platform: Pick<Platform, 'id' | 'editions'>,
  slug: string,
  fields: BettingLinkFields,
  now: Date = new Date(),
): Promise<BettingLink | null> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<BettingLinkOffer>(
      `SELECT offer_title, promo_code, terms, placements, ${BETTING_LINK_ENDS_ON_SQL} AS ends_on
         FROM affiliate_links
        WHERE platform_id = $1 AND slug = $2 AND ${bettingLinkRowSql()}
        FOR UPDATE`,
      [platform.id, slug],
    );
    const stored = rows[0];
    if (!stored) return null;
    const offer = mergeOffer(stored, fields);
    const changedEndsOn = offer.ends_on !== stored.ends_on ? offer.ends_on : null;
    checkOffer(offer, changedEndsOn, platform.editions, fields.edition_id, now);
    const updated = await client.query<BettingLink>(
      `UPDATE affiliate_links
          SET partner_name = $3, default_url = $4, edition_id = $5,
              offer_title = $6, promo_code = $7, terms = $8, placements = $9::text[], expires_at = $10::date + 1
        WHERE platform_id = $1 AND slug = $2 AND ${bettingLinkRowSql()}
        RETURNING ${BETTING_LINK_COLUMNS}`,
      [platform.id, slug, fields.partner_name, fields.default_url, fields.edition_id, ...offerParams(offer)],
    );
    return updated.rows[0] ?? null;
  });
}

/**
 * Delete a link unless a published post of the site still links it, which
 * would break that post's live /go/ redirect. Replies the removed link, or
 * null when there is no such link.
 */
export async function removeBettingLink(platformId: string, slug: string): Promise<BettingLink | null> {
  const [link] = await q<{ slug: string }>(
    `SELECT slug FROM affiliate_links WHERE platform_id = $1 AND slug = $2 AND ${bettingLinkRowSql()}`,
    [platformId, slug],
  );
  if (!link) return null;
  const usedBy = await publishedPostsLinking(platformId, slug);
  if (usedBy.length > 0) {
    throw new BettingLinkError(409, `${BETTING_LINK_IN_USE_ERROR}: ${usedBy.join(', ')}`);
  }
  const [removed] = await q<BettingLink>(
    `DELETE FROM affiliate_links WHERE platform_id = $1 AND slug = $2 AND ${bettingLinkRowSql()}
     RETURNING ${BETTING_LINK_COLUMNS}`,
    [platformId, slug],
  );
  return removed ?? null;
}
