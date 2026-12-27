/**
 * Daily deals - the "drops" surface.
 *
 * The agent writes deals to the shared `deals` table, each with the price it
 * read on the retailer's own page and when. scripts/fetch-content.mjs copies
 * SleekDrops' live rows into .content-cache/deals.json at build, and this
 * module turns them into the deals the pages list: those still live on the
 * build clock (not expired, checked within the last 24 hours), newest first.
 * A deal that ends after the build is hidden in the browser from the data-*
 * times each card carries (scripts/deal-expiry.ts).
 *
 * A was-price and discount appear only when our own price checks back them;
 * the discount is worked out here from the two prices, never stored as text.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { buildNow } from '../lib/build-clock.ts';
import { dealStaleAfter, isDealLive } from '../lib/deal-expiry.ts';
import { formatPrice, formatSydneyDay, formatSydneyTime, possessive } from '../lib/format.ts';
import { formatShare } from '../lib/methodology.ts';
import { getCategoryBySlug } from './categories.ts';
import type { CategorySlug } from './categories-types.ts';

/** Every deal's prices are Australian dollars. */
const DEAL_CURRENCY = 'AUD';

interface DealBase {
  id: string;
  slug: string;
  brand: string;
  /** Single character used in the logo tile. */
  brandMark: string;
  title: string;
  /** One-paragraph blurb shown on the deal detail page. */
  description: string;
  /** The retailer whose page the price was read on. */
  retailer: string;
  priceNow: string;
  /** When the price was last read on the retailer's page. */
  priceCheckedAt: Date;
  /** "Price checked 27 Dec, 5:05 pm AEDT at JB Hi-Fi". */
  priceCheckedLabel: string;
  /** The page the last price check read. */
  checkedUrl: string;
  /** "Ends 31 Dec, 11:59 pm AEDT"; undefined when the deal has no end date. */
  ends?: string;
  /** ISO instant for the browser's expiry check; undefined when the deal has no end date. */
  expiresAt?: string;
  /** ISO instant 24 hours after the last price check, after which the deal is stale. */
  staleAfter: string;
  /** The deal's /go/ link. */
  href: string;
  category: CategorySlug;
  featured: boolean;
}

/** A was-price our own price checks back, with the discount worked out from it. */
interface BackedWasPrice {
  priceWas: string;
  /** "12% off", or "A$5 off" below one per cent. */
  discountLabel: string;
  priceWasFrom: Date;
  priceWasTo: Date;
  /** "JB Hi-Fi's price from 1 Nov 2026 to 20 Dec 2026". */
  priceWasHeldLabel: string;
}

type NoWasPrice = { [K in keyof BackedWasPrice]?: undefined };

export type Deal = DealBase & (BackedWasPrice | NoWasPrice);

const dealRowSchema = z.object({
  slug: z.string().min(1),
  status: z.string(),
  title: z.string().min(1),
  description: z.string(),
  brand: z.string().min(1),
  brand_mark: z.string().min(1),
  retailer: z.string().min(1),
  category_slug: z.custom<CategorySlug>(isCategorySlug, { message: 'is not a SleekDrops category' }),
  go_slug: z.string().min(1),
  price_now_cents: z.number().int().positive(),
  was_price_cents: z.number().int().positive().nullable(),
  was_price_from: z.coerce.date().nullable(),
  was_price_to: z.coerce.date().nullable(),
  price_checked_at: z.coerce.date(),
  checked_url: z.string().url(),
  expires_at: z.coerce.date().nullable(),
  featured: z.boolean(),
  created_at: z.coerce.date(),
});

type DealRow = z.infer<typeof dealRowSchema>;

const dealsCacheSchema = z.object({ deals: z.array(dealRowSchema) });

function isCategorySlug(value: unknown): value is CategorySlug {
  return typeof value === 'string' && getCategoryBySlug(value) !== undefined;
}

function price(cents: number): string {
  return formatPrice(cents / 100, DEAL_CURRENCY);
}

/** The saving as a whole percentage, rounded down so a discount is never overstated; in dollars below one per cent. */
function discountLabel(nowCents: number, wasCents: number): string {
  const wholePercent = Math.floor(((wasCents - nowCents) / wasCents) * 100);
  return wholePercent >= 1 ? `${formatShare(wholePercent / 100)} off` : `${price(wasCents - nowCents)} off`;
}

function wasPriceOf(row: DealRow): BackedWasPrice | NoWasPrice {
  const { was_price_cents: wasCents, was_price_from: from, was_price_to: to } = row;
  if (wasCents === null || from === null || to === null || wasCents <= row.price_now_cents) return {};
  return {
    priceWas: price(wasCents),
    discountLabel: discountLabel(row.price_now_cents, wasCents),
    priceWasFrom: from,
    priceWasTo: to,
    priceWasHeldLabel: `${possessive(row.retailer)} price from ${formatSydneyDay(from)} to ${formatSydneyDay(to)}`,
  };
}

function endOf(expiresAt: Date | null): Pick<DealBase, 'ends' | 'expiresAt'> {
  if (expiresAt === null) return {};
  return { ends: `Ends ${formatSydneyTime(expiresAt)}`, expiresAt: expiresAt.toISOString() };
}

function dealOf(row: DealRow): Deal {
  return {
    id: row.slug,
    slug: row.slug,
    brand: row.brand,
    brandMark: row.brand_mark,
    title: row.title,
    description: row.description,
    retailer: row.retailer,
    priceNow: price(row.price_now_cents),
    priceCheckedAt: row.price_checked_at,
    priceCheckedLabel: `Price checked ${formatSydneyTime(row.price_checked_at)} at ${row.retailer}`,
    checkedUrl: row.checked_url,
    ...endOf(row.expires_at),
    staleAfter: dealStaleAfter(row.price_checked_at).toISOString(),
    href: `/go/${row.go_slug}`,
    category: row.category_slug,
    featured: row.featured,
    ...wasPriceOf(row),
  };
}

/**
 * The deals a build lists from the cached rows: each live at `now`, newest
 * first. Throws naming the problem when the cache is not the shape
 * fetch-content.mjs writes.
 */
export function dealsFromCache(cache: unknown, now: Date): Deal[] {
  const parsed = dealsCacheSchema.safeParse(cache);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`.content-cache/deals.json is not a deals cache: ${issue?.path.join('.')} ${issue?.message}`);
  }
  return parsed.data.deals
    .filter((row) =>
      isDealLive({ status: row.status, expiresAt: row.expires_at, priceCheckedAt: row.price_checked_at }, now),
    )
    .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
    .map(dealOf);
}

/** Today's drop: the newest deal with a backed was-price, otherwise the newest deal. */
export function pickTodaysDrop(deals: readonly Deal[]): Deal | undefined {
  return deals.find((deal) => deal.priceWas !== undefined) ?? deals[0];
}

const DEALS_CACHE = resolve(process.cwd(), '.content-cache/deals.json');

/** The cached rows; none before fetch-content.mjs has run, as under `astro check`. */
function readDealsCache(): unknown {
  return existsSync(DEALS_CACHE) ? JSON.parse(readFileSync(DEALS_CACHE, 'utf8')) : { deals: [] };
}

const liveDeals = dealsFromCache(readDealsCache(), buildNow());

export const todaysDrop: Deal | undefined = pickTodaysDrop(liveDeals);

export function getDealBySlug(slug: string): Deal | undefined {
  return liveDeals.find((d) => d.slug === slug);
}

export function getActiveDeals(): Deal[] {
  return [...liveDeals];
}
