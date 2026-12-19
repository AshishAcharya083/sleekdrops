// PunterGang's offers: which partner offers each offer space of an edition
// shows, and what its open spaces show. Pages and components get offers, open
// spaces and the advertise contact only from here ([peakodds.offer-slots]).
//
// scripts/fetch-content.mjs copies PeakOdds' affiliate_links rows and its
// site_advertising row into OFFERS_CACHE_FILE before a build; offersFor reads
// them and selectOffers decides. An offer that has ended by the build is left
// out; one that ends later carries data-offer-ends-at, and markEndedOffers in
// scripts/expiry.ts hides it in the browser once it has ended.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { EDITIONS, getEdition, isEditionId, type Edition, type EditionId } from '../data/editions.ts';
import { goPath, type GoLinkRow } from './go-redirect.ts';
import { OFFER_PLACEMENTS, isOfferPlacement, type OfferPlacement } from './offer-placements.ts';
import { isRecord } from './posts.ts';

export { OFFER_PLACEMENTS, isOfferPlacement, type OfferPlacement };

// Mirrors apps/agent/src/db/bettingLinks.ts (OFFER_PLACEMENTS /
// OFFER_PLACEMENT_CAPACITY): the admin's ad-slot summary counts the same
// spaces, capacities and order. Both sides' tests pin the same literals.
/** How many offers each space shows at once. */
export const OFFER_PLACEMENT_CAPACITY: Readonly<Record<OfferPlacement, number>> = {
  home: 3,
  preview_rail: 1,
  guide_end: 2,
};

/** The `affiliate_links` columns an offer link is built from, in Supabase Data API `select` form. */
export const OFFER_LINK_COLUMNS = 'slug,default_url,expires_at,partner_name,edition_id,offer_title,promo_code,terms,placements';

/** One PeakOdds affiliate_links row: a /go/ link and, on a betting link, its offer. */
export interface OfferLinkRow extends GoLinkRow {
  /** The betting app's name; null on a link the pipeline wrote, which never carries an offer. */
  readonly partner_name: string | null;
  /** The edition the link is for; null when it is for every edition. */
  readonly edition_id: EditionId | null;
  readonly offer_title: string | null;
  readonly promo_code: string | null;
  readonly terms: string | null;
  readonly placements: readonly OfferPlacement[];
}

// Mirrors apps/agent/src/db/advertising.ts (OPEN_SPACES_MODES /
// DEFAULT_ADVERTISING / ADVERTISING_COLUMNS): the admin saves the row this
// build reads. Both sides' tests pin the same literals.
/** What an open offer space shows: a 'Your brand here' card (house) or nothing (hide). */
export const OPEN_SPACES_MODES = ['house', 'hide'] as const;

export type OpenSpacesMode = (typeof OPEN_SPACES_MODES)[number];

export function isOpenSpacesMode(value: unknown): value is OpenSpacesMode {
  return typeof value === 'string' && (OPEN_SPACES_MODES as readonly string[]).includes(value);
}

/** The site's Advertising settings, as its site_advertising row holds them. */
export interface Advertising {
  readonly contact_email: string | null;
  readonly open_spaces: OpenSpacesMode;
}

/** The settings of a site with no site_advertising row: no address, and open spaces hidden. */
export const NO_ADVERTISING: Advertising = { contact_email: null, open_spaces: 'hide' };

/** The `site_advertising` columns the build reads. */
export const ADVERTISING_COLUMNS = 'contact_email,open_spaces';

/** One partner offer as a space shows it. */
export interface Offer {
  readonly slug: string;
  readonly partner: string;
  readonly offerTitle: string;
  readonly promoCode: string | null;
  readonly terms: string;
  /** The offer's last day, 'YYYY-MM-DD', inclusive; null when it never ends. */
  readonly endsOn: string | null;
  /** When the offer ends in the edition's time zone: the start of the day after endsOn; null when it never ends. */
  readonly endsAt: Date | null;
  /** The offer's /go/ link. */
  readonly href: string;
}

/** What a space shows where it has no offer: a 'Your brand here' card with the contact email, or nothing. */
export type OpenSpaces =
  | { readonly mode: 'house'; readonly count: number; readonly email: string }
  | { readonly mode: 'hide'; readonly count: number };

/** One offer space of one edition. */
export interface OfferSpace {
  readonly placement: OfferPlacement;
  readonly editionId: EditionId;
  readonly capacity: number;
  /** The live offers, by partner name then slug, up to the capacity. */
  readonly offers: readonly Offer[];
  /** The places left over. */
  readonly open: OpenSpaces;
}

export interface OfferData {
  readonly links: readonly OfferLinkRow[];
  readonly advertising: Advertising;
}

export interface OfferQuery extends OfferData {
  readonly editionId: EditionId;
  readonly placement: OfferPlacement;
  /** The build's clock, from buildNow(). */
  readonly now: Date;
}

/** Where fetch-content.mjs leaves the links and settings, relative to the app root (the build's working directory). */
export const OFFERS_CACHE_FILE = '.content-cache/offers.json';

/** The offer space `placement` of `editionId`, as the build at `now` shows it. Fails when the cache is missing or malformed. */
export async function offersFor(
  editionId: EditionId,
  placement: OfferPlacement,
  now: Date,
  cacheFile: string = resolve(OFFERS_CACHE_FILE),
): Promise<OfferSpace> {
  return selectOffers({ ...(await loadOfferData(cacheFile)), editionId, placement, now });
}

/** The address advertisers email, from the site's Advertising settings; null when none is set. Fails as offersFor does. */
export async function advertisingContact(cacheFile: string = resolve(OFFERS_CACHE_FILE)): Promise<string | null> {
  return (await loadOfferData(cacheFile)).advertising.contact_email;
}

/**
 * The space's offers: the betting links with an offer that carry the
 * placement, are for the edition or for every edition, and have not ended by
 * `now` in the edition's time zone, by partner name then slug, up to the
 * space's capacity. The rest of the space is open.
 */
export function selectOffers({ links, advertising, editionId, placement, now }: OfferQuery): OfferSpace {
  const edition = getEdition(editionId);
  const capacity = OFFER_PLACEMENT_CAPACITY[placement];
  const offers = links
    .filter((link) => link.placements.includes(placement) && (link.edition_id === null || link.edition_id === editionId))
    .flatMap((link) => offerOf(link, edition))
    .filter((offer) => offer.endsAt === null || offer.endsAt.getTime() > now.getTime())
    .sort(byPartnerThenSlug)
    .slice(0, capacity);
  return { placement, editionId, capacity, offers, open: openSpaces(capacity - offers.length, advertising) };
}

/** Whether the space shows anything: an offer, or a 'Your brand here' card in an open place. */
export function offerSpaceShows(space: Pick<OfferSpace, 'offers' | 'open'>): boolean {
  return space.offers.length > 0 || (space.open.mode === 'house' && space.open.count > 0);
}

/** The link's offer in `edition`; none for a link without a partner, an offer line or a T&Cs line. */
function offerOf(link: OfferLinkRow, edition: Edition): Offer[] {
  if (link.partner_name === null || link.offer_title === null || link.terms === null) return [];
  // expires_at is the day after the offer's last day; the offer ends as that day starts in the edition.
  const dayAfter = link.expires_at === null ? null : calendarDayOf(link.expires_at);
  return [
    {
      slug: link.slug,
      partner: link.partner_name,
      offerTitle: link.offer_title,
      promoCode: link.promo_code,
      terms: link.terms,
      endsOn: dayAfter === null ? null : addDays(dayAfter, -1),
      endsAt: dayAfter === null ? null : startOfDayIn(dayAfter, edition.timeZone),
      href: goPath(link.slug),
    },
  ];
}

// Mirrors apps/agent/src/db/adSlots.ts (the order a space shows its offers).
function byPartnerThenSlug(a: Offer, b: Offer): number {
  return a.partner.localeCompare(b.partner, 'en') || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
}

function openSpaces(count: number, advertising: Advertising): OpenSpaces {
  if (advertising.open_spaces === 'house' && advertising.contact_email !== null) {
    return { mode: 'house', count, email: advertising.contact_email };
  }
  return { mode: 'hide', count };
}

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})/;

/** The 'YYYY-MM-DD' an affiliate_links expires_at (a DATE) names. */
function calendarDayOf(expiresAt: string): string {
  const match = CALENDAR_DAY.exec(expiresAt);
  if (!match) throw new Error(`'${expiresAt}' does not start with a calendar day`);
  return match[0];
}

function addDays(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, date + days));
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  return `${pad(shifted.getUTCFullYear(), 4)}-${pad(shifted.getUTCMonth() + 1, 2)}-${pad(shifted.getUTCDate(), 2)}`;
}

/** The instant `day` starts in `timeZone`. */
function startOfDayIn(day: string, timeZone: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  const midnightAsUtc = Date.UTC(year, month - 1, date);
  // A second pass settles a day whose offset differs from the one at the guess (a DST change).
  const guess = midnightAsUtc - zoneOffsetMs(midnightAsUtc, timeZone);
  return new Date(midnightAsUtc - zoneOffsetMs(guess, timeZone));
}

/** How far ahead of UTC `timeZone`'s wall clock is at `instant`. */
function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const wallClockAsUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return wallClockAsUtc - Math.floor(instant / 1000) * 1000;
}

/** The cached links and settings. Fails when the cache is missing or anything in it is malformed. */
export async function loadOfferData(cacheFile: string = resolve(OFFERS_CACHE_FILE)): Promise<OfferData> {
  let text: string;
  try {
    text = await readFile(cacheFile, 'utf8');
  } catch (error) {
    throw new Error(
      `No PunterGang offers at ${cacheFile}. Run \`pnpm --filter @hulaki/peakodds fetch-content\` first.`,
      { cause: error },
    );
  }
  const data: unknown = JSON.parse(text);
  if (!isRecord(data) || !Array.isArray(data.links)) throw new Error(`${cacheFile} holds no offer links`);
  return { links: data.links.map(parseOfferLinkRow), advertising: parseAdvertising([data.advertising]) };
}

/** One affiliate_links row as an OfferLinkRow. Throws on a malformed row, naming its slug and the column. */
export function parseOfferLinkRow(row: unknown, index: number): OfferLinkRow {
  if (!isRecord(row)) throw new Error(`PeakOdds affiliate_links row ${index} is not an object`);
  const { slug, default_url, expires_at, partner_name, edition_id, offer_title, promo_code, terms, placements } = row;
  if (typeof slug !== 'string' || slug === '') throw new Error(`PeakOdds affiliate_links row ${index} has no slug`);
  const invalid = (column: string, expected: string): Error =>
    new Error(`PeakOdds affiliate link '${slug}' has an invalid ${column}: expected ${expected}`);
  const optionalText = (column: string, value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') throw invalid(column, 'text or null');
    return value;
  };
  if (typeof default_url !== 'string') throw invalid('default_url', 'text');
  if (expires_at !== null && expires_at !== undefined) {
    if (typeof expires_at !== 'string' || Number.isNaN(Date.parse(expires_at)) || !CALENDAR_DAY.test(expires_at)) {
      throw invalid('expires_at', 'a date');
    }
  }
  if (edition_id !== null && edition_id !== undefined && (typeof edition_id !== 'string' || !isEditionId(edition_id))) {
    throw invalid('edition_id', `one of ${EDITIONS.map((edition) => edition.id).join(', ')} or null`);
  }
  const listedPlacements = placements ?? [];
  if (!Array.isArray(listedPlacements) || !listedPlacements.every(isOfferPlacement)) {
    throw invalid('placements', `a list of ${OFFER_PLACEMENTS.join(', ')}`);
  }
  return {
    slug,
    default_url,
    expires_at: typeof expires_at === 'string' ? expires_at : null,
    partner_name: optionalText('partner_name', partner_name),
    edition_id: typeof edition_id === 'string' && isEditionId(edition_id) ? edition_id : null,
    offer_title: optionalText('offer_title', offer_title),
    promo_code: optionalText('promo_code', promo_code),
    terms: optionalText('terms', terms),
    placements: listedPlacements,
  };
}

/** The site's settings from its site_advertising rows (none or one). Throws on a malformed row. */
export function parseAdvertising(rows: readonly unknown[]): Advertising {
  const [row] = rows;
  if (row === undefined || row === null) return NO_ADVERTISING;
  if (!isRecord(row)) throw new Error('PeakOdds site_advertising row is not an object');
  const { contact_email, open_spaces } = row;
  if (contact_email !== null && typeof contact_email !== 'string') {
    throw new Error('PeakOdds site_advertising has an invalid contact_email: expected text or null');
  }
  if (!isOpenSpacesMode(open_spaces)) {
    throw new Error(`PeakOdds site_advertising has an invalid open_spaces: expected ${OPEN_SPACES_MODES.join(' or ')}`);
  }
  return { contact_email, open_spaces };
}
