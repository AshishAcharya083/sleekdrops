// The automatic checks every deal passes before it goes live, and again each
// time its page is re-checked ([agent.deal-checks]). With no person approving
// deals they are the only safeguard on what the site claims about a price, so
// the scout and the price checker both decide through dealGoLiveProblems, and
// a shown was-price comes only from backedWasPrice: our own checks, never the
// retailer's word (the ACCC's reference-price rule).
import { hostLabel, isOnDomain } from '../lib/hostLabel.js';
import { DAY_MS } from '../lib/timeUnits.js';
import type { DealRetailer, DealSources } from '../platform/dealSources.js';
import type { ProductOffer } from '../tools/productOffer.js';
import { dayStartsAt, todayIn } from './contract.js';

/** The checks a deal can fail, each named by what it holds the deal to. */
export const DEAL_CHECKS = [
  'amazon',
  'retailer',
  'price',
  'category',
  'in_stock',
  'sale_end',
  'original_copy',
  'repeat',
] as const;

export type DealCheck = (typeof DEAL_CHECKS)[number];

export function isDealCheck(value: unknown): value is DealCheck {
  return DEAL_CHECKS.some((check) => check === value);
}

/** The currency every deal is priced in. */
export const DEAL_CURRENCY = 'AUD';

/** How far back a deal on the same page at the same or a lower price makes a new one a repeat. */
export const REPEAT_WINDOW_DAYS = 14;

/** How long a deal whose page states no sale end stays live, at most, while its re-checks confirm it. */
export const UNDATED_DEAL_DAYS = 7;

/** How far back before the current price our checks may back a was-price. */
export const WAS_PRICE_WINDOW_DAYS = 30;

/** On how many distinct days our checks must have seen the was-price. */
export const WAS_PRICE_MIN_DAYS = 14;

/** How much lower than the was-price the current price must be, in percent. */
export const WAS_PRICE_MIN_DROP_PERCENT = 5;

/** How many of a page's latest checks a was-price is worked out from: far more than WAS_PRICE_WINDOW_DAYS holds. */
export const PRICE_HISTORY_CHECKS = 300;

/** The fewest words in a run the description shares with the page that counts as copying it. */
const COPIED_RUN_WORDS = 8;

/** Amazon's own hosts: an Amazon product is never a deal. */
const AMAZON_HOST = /(?:^|\.)(?:amazon\.[a-z.]+|amzn\.[a-z]+|a\.co)$/;

/**
 * A product page's address as deals store it: https, the host lower-cased,
 * without its query, fragment or a trailing slash, so one page has one
 * address. Null for anything that is not a web address.
 */
export function normaliseProductUrl(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `https://${url.hostname.toLowerCase()}${path}`;
}

/** The allowed retailer whose site `address` is on, or null when it is on none. */
export function retailerOf(address: string, sources: Pick<DealSources, 'retailers'>): DealRetailer | null {
  if (!URL.canParse(address)) return null;
  const host = hostLabel(new URL(address));
  return sources.retailers.find((retailer) => retailer.domains.some((domain) => isOnDomain(host, domain))) ?? null;
}

/** Whether a read of `readAddress` was a read of the product page `productUrl` itself, not of a page it redirected to. */
export function isSameProductPage(readAddress: string, productUrl: string): boolean {
  const read = normaliseProductUrl(readAddress);
  return read !== null && read === normaliseProductUrl(productUrl);
}

/** Whether `address` is one of an allowed retailer's product pages: the scout reads no other page. */
export function isRetailerProductPage(address: string, sources: Pick<DealSources, 'retailers'>): boolean {
  const retailer = retailerOf(address, sources);
  return retailer !== null && retailer.productPath.test(new URL(address).pathname);
}

/** What keeps a product page's retailer from offering deals: Amazon, or a site off the allow-list. */
export function retailerProblems(productUrl: string, sources: Pick<DealSources, 'retailers' | 'refused'>): DealCheck[] {
  const host = URL.canParse(productUrl) ? hostLabel(new URL(productUrl)) : '';
  const refused = sources.refused.some((retailer) => retailer.domains.some((domain) => isOnDomain(host, domain)));
  const problems: DealCheck[] = [];
  if (AMAZON_HOST.test(host)) problems.push('amazon');
  if (refused || retailerOf(productUrl, sources) === null) problems.push('retailer');
  return problems;
}

/** One read of a product page's price. */
export interface PriceRead {
  /** The address that was read, after any redirect: the price counts only when it is the deal's own page. */
  pageUrl: string;
  /** Cents of `currency`. */
  priceCents: number;
  currency: string;
  inStock: boolean;
  /** When the page says the price ends; null when it says nothing. */
  saleEndsAt: Date | null;
  readAt: Date;
}

/** An earlier deal on the same product page. */
export interface EarlierDealOnPage {
  price_now_cents: number;
  is_live: boolean;
  created_at: Date;
}

/** A deal about to go live, or a live one whose page was just read again. */
export interface GoLiveCandidate {
  productUrl: string;
  categorySlug: string;
  read: PriceRead;
  /** For a new deal only: what is checked before it is first published. */
  newDeal?: {
    description: string;
    /** The text of the page that was read, which the description must not copy. */
    pageText: string;
    /** The platform's other deals on the same page, live or recent. */
    earlierDeals: readonly EarlierDealOnPage[];
  };
}

export interface DealCheckContext {
  sources: DealSources;
  /** The edition's time zone, whose day "today" is. */
  timeZone: string;
  now: Date;
}

/**
 * Every check the deal fails, in DEAL_CHECKS order; empty when it may go live,
 * or stay live. The product is not Amazon's and its retailer is on the
 * allow-list; its price was read in AUD on its own product page today; its
 * category is one of the site's; it is in stock and its stated sale end has not
 * passed. A new deal also has a description of its own and is no repeat: no
 * live deal, nor one from the last REPEAT_WINDOW_DAYS, on the same page at the
 * same price or lower.
 */
export function dealGoLiveProblems(candidate: GoLiveCandidate, ctx: DealCheckContext): DealCheck[] {
  const { read, newDeal } = candidate;
  const failed = new Set<DealCheck>(retailerProblems(candidate.productUrl, ctx.sources));
  const readOnItsPage = isSameProductPage(read.pageUrl, candidate.productUrl);
  const readToday = todayIn(ctx.timeZone, read.readAt) === todayIn(ctx.timeZone, ctx.now);
  if (read.currency !== DEAL_CURRENCY || !readOnItsPage || !readToday || read.priceCents <= 0) failed.add('price');
  if (!ctx.sources.categorySlugs.includes(candidate.categorySlug)) failed.add('category');
  if (!read.inStock) failed.add('in_stock');
  if (read.saleEndsAt !== null && read.saleEndsAt.getTime() <= ctx.now.getTime()) failed.add('sale_end');
  if (newDeal) {
    if (copiesPageText(newDeal.description, newDeal.pageText)) failed.add('original_copy');
    if (repeatsEarlierDeal(newDeal.earlierDeals, read.priceCents, ctx.now)) failed.add('repeat');
  }
  return DEAL_CHECKS.filter((check) => failed.has(check));
}

/** Whether a new deal at `priceCents` would repeat one of the page's earlier deals. */
export function repeatsEarlierDeal(earlierDeals: readonly EarlierDealOnPage[], priceCents: number, now: Date): boolean {
  return earlierDeals.some((earlier) => isRepeatOf(earlier, priceCents, now));
}

function isRepeatOf(earlier: EarlierDealOnPage, priceCents: number, now: Date): boolean {
  const recent = now.getTime() - earlier.created_at.getTime() < REPEAT_WINDOW_DAYS * DAY_MS;
  return (earlier.is_live || recent) && earlier.price_now_cents <= priceCents;
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+(?:['’][a-z]+)?/g) ?? [];

/** Whether the description repeats a run of COPIED_RUN_WORDS words from the page. */
function copiesPageText(description: string, pageText: string): boolean {
  const words = wordsOf(description);
  const page = ` ${wordsOf(pageText).join(' ')} `;
  for (let start = 0; start + COPIED_RUN_WORDS <= words.length; start += 1) {
    if (page.includes(` ${words.slice(start, start + COPIED_RUN_WORDS).join(' ')} `)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Price acceptance

/** Where an accepted price was read: the page's offer data, or its text. */
export const PRICE_SOURCES = ['offer', 'page_text'] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];

/** A price the page itself proves. */
export interface AcceptedPrice {
  priceCents: number;
  currency: string;
  source: PriceSource;
  /** The offer it came from, with what that says of stock, sale end and the retailer's was-price; null from the text. */
  offer: ProductOffer | null;
}

/** What a page read today offers to prove a price with. */
export interface ReadPage {
  text: string;
  offers: readonly ProductOffer[];
}

/** A price as a page shows it to people, such as "$1,299", "$1,299.00" or "A$79.95", in cents; null otherwise. */
export function shownPriceCents(text: string): number | null {
  const match = /^(?:A\$|AU\$|\$)\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?$/.exec(text.trim());
  if (!match) return null;
  const cents = Number(match[1].replace(/,/g, '')) * 100 + Number(match[2] ?? '0');
  return cents > 0 ? cents : null;
}

/** Whether `shown` stands in the text as a whole price, not as the start of a longer number. */
function standsIn(text: string, shown: string): boolean {
  const escaped = shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)`).test(text);
}

/**
 * The price a page read today proves: its offer data in AUD, else an offer in
 * another currency (which the price check then refuses), else the price the
 * model quoted from that same read, where it stands word for word in the
 * page's text. Never a price the deal stood at before: a page that dropped its
 * price often still shows the old one as its was-price. Null when the page
 * proves no price.
 */
export function acceptedPrice(page: ReadPage, quotedPrice: string | null): AcceptedPrice | null {
  const offer = page.offers.find((each) => each.currency === DEAL_CURRENCY) ?? page.offers[0];
  if (offer) return { priceCents: offer.priceCents, currency: offer.currency, source: 'offer', offer };
  if (quotedPrice === null) return null;
  const cents = shownPriceCents(quotedPrice);
  if (cents === null || !standsIn(page.text, quotedPrice.trim())) return null;
  return { priceCents: cents, currency: DEAL_CURRENCY, source: 'page_text', offer: null };
}

/**
 * Whether the page sells the accepted price now: what its offer says, else
 * what the model read on the page. A page that says neither is not taken as
 * selling it, at publish and on every re-check alike.
 */
export function sellsNow(accepted: AcceptedPrice, statedInStock: boolean | null): boolean {
  return accepted.offer?.inStock ?? statedInStock ?? false;
}

/**
 * When the price a page states holds until: a moment as written, or the end of
 * a day in `timeZone`. Null when it states none, or nothing that reads as one.
 */
export function saleEndOf(priceValidUntil: string | null, timeZone: string): Date | null {
  if (priceValidUntil === null) return null;
  const day = /^(\d{4}-\d{2}-\d{2})$/.exec(priceValidUntil)?.[1];
  if (day) return new Date(dayStartsAt(day, timeZone).getTime() + DAY_MS);
  const moment = Date.parse(priceValidUntil);
  return Number.isNaN(moment) ? null : new Date(moment);
}

/** When a deal going live now ends: when its page says its price does, else UNDATED_DEAL_DAYS from now. */
export function dealExpiresAt(saleEndsAt: Date | null, now: Date): Date {
  return saleEndsAt ?? new Date(now.getTime() + UNDATED_DEAL_DAYS * DAY_MS);
}

// ---------------------------------------------------------------------------
// Was-price

/** One of our own checks of a product page. */
export interface CheckedPrice {
  price_cents: number;
  currency: string;
  checked_at: Date;
}

/** A was-price our own checks back, with the first and last time they saw it. */
export interface BackedWasPrice {
  was_price_cents: number;
  was_price_from: Date;
  was_price_to: Date;
}

/**
 * The was-price a deal may show at `currentCents`, or null. Our own checks
 * must have seen the product at that higher price on at least
 * WAS_PRICE_MIN_DAYS distinct days (in `timeZone`) within the
 * WAS_PRICE_WINDOW_DAYS before it came down to the current price, and the
 * current price must be at least WAS_PRICE_MIN_DROP_PERCENT lower. Where more
 * than one price qualifies, the one seen on the most days, then the lower,
 * wins. A retailer's own stated was-price plays no part.
 */
export function backedWasPrice(
  checks: readonly CheckedPrice[],
  currentCents: number,
  timeZone: string,
): BackedWasPrice | null {
  const history = checks
    .filter((check) => check.currency === DEAL_CURRENCY)
    .toSorted((a, b) => a.checked_at.getTime() - b.checked_at.getTime());
  const last = history.at(-1);
  if (!last) return null;
  let currentFrom = history.length;
  while (currentFrom > 0 && history[currentFrom - 1].price_cents === currentCents) currentFrom -= 1;
  // Without a check at the current price yet, it is taken to start just after the last one.
  const currentSince =
    currentFrom < history.length ? history[currentFrom].checked_at.getTime() : last.checked_at.getTime() + 1;
  const windowStart = currentSince - WAS_PRICE_WINDOW_DAYS * DAY_MS;

  const seen = new Map<number, { days: Set<string>; from: Date; to: Date }>();
  for (const check of history.slice(0, currentFrom)) {
    const at = check.checked_at.getTime();
    if (at < windowStart) continue;
    if (currentCents * 100 > check.price_cents * (100 - WAS_PRICE_MIN_DROP_PERCENT)) continue;
    const entry = seen.get(check.price_cents) ?? { days: new Set<string>(), from: check.checked_at, to: check.checked_at };
    entry.days.add(todayIn(timeZone, check.checked_at));
    entry.to = check.checked_at;
    seen.set(check.price_cents, entry);
  }
  const [best] = [...seen.entries()]
    .filter(([, entry]) => entry.days.size >= WAS_PRICE_MIN_DAYS)
    .sort(([priceA, a], [priceB, b]) => b.days.size - a.days.size || priceA - priceB);
  if (!best) return null;
  const [price, entry] = best;
  return { was_price_cents: price, was_price_from: entry.from, was_price_to: entry.to };
}
