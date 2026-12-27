// Deals, the price checks behind them and the product pages being watched for
// them - the only module with SQL on the deals, deal_price_checks and
// deal_watch_items tables ([agent.deal-store]).
//
// A deal is live while its status is live, it has not expired and its price
// was checked within the last DEAL_STALE_AFTER_HOURS. liveDealSql and
// isDealLive are that one rule, in SQL on the database clock and in
// TypeScript over a row; the site, the admin list and the rebuild all read it.
//
// Every statement names the platform: the tables hold every site's rows, and
// another site's deal of the same slug must answer exactly like a missing one.
import { z } from 'zod';
import { createLogger } from '../lib/log.js';
import { HOUR_MS } from '../lib/timeUnits.js';
import { offersDeals, type Platform } from '../platform/types.js';
import { getSetting, q } from './pool.js';

const log = createLogger('deals');

/** What a deal's status may be. Mirrors deals_status_check in migration 036. */
export const DEAL_STATUSES = ['live', 'taken-down', 'ended'] as const;

export type DealStatus = (typeof DEAL_STATUSES)[number];

export function isDealStatus(value: unknown): value is DealStatus {
  return typeof value === 'string' && (DEAL_STATUSES as readonly string[]).includes(value);
}

// Mirrors apps/sleekdrops/src/lib/deal-expiry.ts (DEAL_STALE_AFTER_HOURS):
// the site leaves out a deal checked longer ago than this. Both sides' tests
// pin the same literal examples.
/** A live deal not price-checked within this many hours is stale and not offered. */
export const DEAL_STALE_AFTER_HOURS = 24;

const DEAL_STALE_AFTER_MS = DEAL_STALE_AFTER_HOURS * HOUR_MS;

/** How long a product page stays on the watch list after it was last added. */
export const WATCH_ITEM_DAYS = 90;

/** The most product pages a platform watches at once. */
export const WATCH_LIST_CAP = 200;

/** The most deals one list reply carries. */
export const DEAL_LIST_LIMIT = 200;

export interface DealRow {
  id: string;
  platform_id: string;
  slug: string;
  title: string;
  description: string;
  brand: string;
  brand_mark: string;
  retailer: string;
  category_slug: string;
  product_url: string;
  go_slug: string;
  /** Australian cents. */
  price_now_cents: number;
  /** Australian cents, backed by our own price checks; null when none backs one. */
  price_was_cents: number | null;
  price_was_from: Date | null;
  price_was_to: Date | null;
  price_checked_at: Date;
  checked_url: string;
  expires_at: Date;
  featured: boolean;
  status: DealStatus;
  taken_down_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface DealPriceCheckRow {
  id: string;
  platform_id: string;
  page_url: string;
  /** Cents of `currency`. */
  price_cents: number;
  currency: string;
  in_stock: boolean;
  /** The retailer's own stated was-price, evidence only; never a deal's was-price on its own. */
  stated_was_cents: number | null;
  checked_at: Date;
}

export interface DealWatchItemRow {
  id: string;
  platform_id: string;
  page_url: string;
  retailer: string;
  first_seen_at: Date;
  last_checked_at: Date | null;
  watch_until: Date;
}

/** The columns a deal reply carries. */
export const DEAL_COLUMNS =
  'id, platform_id, slug, title, description, brand, brand_mark, retailer, category_slug, product_url, go_slug, ' +
  'price_now_cents, price_was_cents, price_was_from, price_was_to, price_checked_at, checked_url, expires_at, ' +
  'featured, status, taken_down_reason, created_at, updated_at';

/** The columns a price-check reply carries. */
export const DEAL_PRICE_CHECK_COLUMNS =
  'id, platform_id, page_url, price_cents, currency, in_stock, stated_was_cents, checked_at';

/** The columns a watch-item reply carries. */
export const DEAL_WATCH_ITEM_COLUMNS = 'id, platform_id, page_url, retailer, first_seen_at, last_checked_at, watch_until';

/**
 * Whether the deal row aliased `alias` is live, on the database clock. Bind
 * DEAL_STALE_AFTER_HOURS at `staleHoursParam` (such as '$2').
 */
export function liveDealSql(alias: string, staleHoursParam: string): string {
  return (
    `(${alias}.status = 'live' AND ${alias}.expires_at > now()` +
    ` AND ${alias}.price_checked_at > now() - make_interval(hours => ${staleHoursParam}))`
  );
}

/** The same rule as liveDealSql, over a row and the caller's clock. */
export function isDealLive(deal: Pick<DealRow, 'status' | 'expires_at' | 'price_checked_at'>, now: Date): boolean {
  return (
    deal.status === 'live' &&
    now.getTime() < deal.expires_at.getTime() &&
    now.getTime() - deal.price_checked_at.getTime() < DEAL_STALE_AFTER_MS
  );
}

// ---------------------------------------------------------------------------
// Settings

/** The per-platform setting holding whether automatic deals are on and how many a day the site aims for. */
export const DEALS_SETTING = 'deals';

/** What an operator may store under DEALS_SETTING; a field left out reads its default. */
export const dealsSettingSchema = z
  .object({
    enabled: z.boolean(),
    daily_target: z.number().int().min(0).max(20),
  })
  .partial()
  .strict();

export interface DealsSettings {
  enabled: boolean;
  dailyTarget: number;
}

export const DEFAULT_DEALS_DAILY_TARGET = 5;

/**
 * A platform's deals settings: on with a daily target of 5 unless an operator
 * saved otherwise, on a platform that offers deals; always off on any other.
 */
export async function dealsSettings(platform: Pick<Platform, 'id' | 'monetisation'>): Promise<DealsSettings> {
  const stored = await getSetting<unknown>(platform.id, DEALS_SETTING, {});
  const parsed = dealsSettingSchema.safeParse(stored);
  if (!parsed.success) {
    throw new Error(`the ${DEALS_SETTING} setting of ${platform.id} is not a deals setting`, { cause: parsed.error });
  }
  return {
    enabled: offersDeals(platform.monetisation) && (parsed.data.enabled ?? true),
    dailyTarget: parsed.data.daily_target ?? DEFAULT_DEALS_DAILY_TARGET,
  };
}

// ---------------------------------------------------------------------------
// Deals

/** A deal as the agent writes it after a price check; the check time is stamped on the database clock. */
export type NewDeal = Pick<
  DealRow,
  | 'slug'
  | 'title'
  | 'description'
  | 'brand'
  | 'brand_mark'
  | 'retailer'
  | 'category_slug'
  | 'product_url'
  | 'go_slug'
  | 'price_now_cents'
  | 'price_was_cents'
  | 'price_was_from'
  | 'price_was_to'
  | 'checked_url'
  | 'expires_at'
  | 'featured'
>;

/** The price a fresh check of a deal's page found, with the was-price our checks back, if any. */
export type DealCheck = Pick<
  DealRow,
  'price_now_cents' | 'price_was_cents' | 'price_was_from' | 'price_was_to' | 'checked_url'
>;

export type ListedDeal = DealRow & { live: boolean };

/** A platform's deals, newest first, each with whether it is live now; has_more when there were more than `limit`. */
export async function listDeals(
  platformId: string,
  limit: number = DEAL_LIST_LIMIT,
): Promise<{ deals: ListedDeal[]; has_more: boolean }> {
  const rows = await q<ListedDeal>(
    `SELECT ${DEAL_COLUMNS}, ${liveDealSql('deals', '$2')} AS live
       FROM deals
      WHERE platform_id = $1
      ORDER BY created_at DESC, slug
      LIMIT $3`,
    [platformId, DEAL_STALE_AFTER_HOURS, limit + 1],
  );
  return { deals: rows.slice(0, limit), has_more: rows.length > limit };
}

/** A platform's live deals, newest first. */
export async function listLiveDeals(platformId: string): Promise<DealRow[]> {
  return q<DealRow>(
    `SELECT ${DEAL_COLUMNS}
       FROM deals
      WHERE platform_id = $1 AND ${liveDealSql('deals', '$2')}
      ORDER BY created_at DESC, slug
      LIMIT $3`,
    [platformId, DEAL_STALE_AFTER_HOURS, DEAL_LIST_LIMIT],
  );
}

/** One of a platform's deals by slug, or null. */
export async function getDeal(platformId: string, slug: string): Promise<DealRow | null> {
  const [row] = await q<DealRow>(`SELECT ${DEAL_COLUMNS} FROM deals WHERE platform_id = $1 AND slug = $2`, [
    platformId,
    slug,
  ]);
  return row ?? null;
}

/**
 * Write a deal just price-checked, live, or bring the platform's deal of that
 * slug up to date. A deal an operator took down stays down.
 */
export async function upsertDeal(platformId: string, deal: NewDeal): Promise<DealRow> {
  const [row] = await q<DealRow>(
    `INSERT INTO deals
       (platform_id, slug, title, description, brand, brand_mark, retailer, category_slug, product_url, go_slug,
        price_now_cents, price_was_cents, price_was_from, price_was_to, price_checked_at, checked_url, expires_at,
        featured)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now(), $15, $16, $17)
     ON CONFLICT (platform_id, slug) DO UPDATE
       SET title = EXCLUDED.title,
           description = EXCLUDED.description,
           brand = EXCLUDED.brand,
           brand_mark = EXCLUDED.brand_mark,
           retailer = EXCLUDED.retailer,
           category_slug = EXCLUDED.category_slug,
           product_url = EXCLUDED.product_url,
           go_slug = EXCLUDED.go_slug,
           price_now_cents = EXCLUDED.price_now_cents,
           price_was_cents = EXCLUDED.price_was_cents,
           price_was_from = EXCLUDED.price_was_from,
           price_was_to = EXCLUDED.price_was_to,
           price_checked_at = EXCLUDED.price_checked_at,
           checked_url = EXCLUDED.checked_url,
           expires_at = EXCLUDED.expires_at,
           featured = EXCLUDED.featured,
           status = CASE WHEN deals.status = 'taken-down' THEN deals.status ELSE 'live' END
     RETURNING ${DEAL_COLUMNS}`,
    [
      platformId,
      deal.slug,
      deal.title,
      deal.description,
      deal.brand,
      deal.brand_mark,
      deal.retailer,
      deal.category_slug,
      deal.product_url,
      deal.go_slug,
      deal.price_now_cents,
      deal.price_was_cents,
      deal.price_was_from,
      deal.price_was_to,
      deal.checked_url,
      deal.expires_at,
      deal.featured,
    ],
  );
  log.info('deal written', { platform_id: platformId, slug: row.slug, status: row.status });
  return row;
}

/** Record a fresh check of a deal's price, stamped now; null when the platform has no deal of that slug. */
export async function recordDealCheck(platformId: string, slug: string, check: DealCheck): Promise<DealRow | null> {
  const [row] = await q<DealRow>(
    `UPDATE deals
        SET price_now_cents = $3, price_was_cents = $4, price_was_from = $5, price_was_to = $6,
            checked_url = $7, price_checked_at = now()
      WHERE platform_id = $1 AND slug = $2
      RETURNING ${DEAL_COLUMNS}`,
    [
      platformId,
      slug,
      check.price_now_cents,
      check.price_was_cents,
      check.price_was_from,
      check.price_was_to,
      check.checked_url,
    ],
  );
  if (row) log.info('deal price checked', { platform_id: platformId, slug });
  return row ?? null;
}

/** End a live deal whose price or stock no longer holds; null when the platform has no live deal of that slug. */
export async function endDeal(platformId: string, slug: string): Promise<DealRow | null> {
  const [row] = await q<DealRow>(
    `UPDATE deals SET status = 'ended'
      WHERE platform_id = $1 AND slug = $2 AND status = 'live'
      RETURNING ${DEAL_COLUMNS}`,
    [platformId, slug],
  );
  if (row) log.info('deal ended', { platform_id: platformId, slug });
  return row ?? null;
}

/** Take a deal down for `reason`; null when the platform has no deal of that slug. */
export async function takeDownDeal(platformId: string, slug: string, reason: string): Promise<DealRow | null> {
  const [row] = await q<DealRow>(
    `UPDATE deals SET status = 'taken-down', taken_down_reason = $3
      WHERE platform_id = $1 AND slug = $2
      RETURNING ${DEAL_COLUMNS}`,
    [platformId, slug, reason],
  );
  if (row) log.info('deal taken down', { platform_id: platformId, slug });
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Price checks

/** What one read of a product page found. */
export type NewPriceCheck = Pick<
  DealPriceCheckRow,
  'page_url' | 'price_cents' | 'currency' | 'in_stock' | 'stated_was_cents'
>;

/** Keep one check of a product page, stamped now, and mark the page checked on the watch list. */
export async function recordPriceCheck(platformId: string, check: NewPriceCheck): Promise<DealPriceCheckRow> {
  const [row] = await q<DealPriceCheckRow>(
    `WITH recorded AS (
       INSERT INTO deal_price_checks (platform_id, page_url, price_cents, currency, in_stock, stated_was_cents)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${DEAL_PRICE_CHECK_COLUMNS}
     ), watched AS (
       UPDATE deal_watch_items w SET last_checked_at = recorded.checked_at
         FROM recorded
        WHERE w.platform_id = recorded.platform_id AND w.page_url = recorded.page_url
     )
     SELECT ${DEAL_PRICE_CHECK_COLUMNS} FROM recorded`,
    [platformId, check.page_url, check.price_cents, check.currency, check.in_stock, check.stated_was_cents],
  );
  log.info('price check recorded', { platform_id: platformId, page_url: row.page_url, deal_price_check_id: row.id });
  return row;
}

/** A product page's checks, newest first, at most `limit`. */
export async function priceChecksFor(platformId: string, pageUrl: string, limit: number): Promise<DealPriceCheckRow[]> {
  return q<DealPriceCheckRow>(
    `SELECT ${DEAL_PRICE_CHECK_COLUMNS}
       FROM deal_price_checks
      WHERE platform_id = $1 AND page_url = $2
      ORDER BY checked_at DESC
      LIMIT $3`,
    [platformId, pageUrl, limit],
  );
}

// ---------------------------------------------------------------------------
// Watch list

/**
 * Watch a product page for the next WATCH_ITEM_DAYS, or watch one already on
 * the list for that long again. Null when the platform already watches
 * WATCH_LIST_CAP other pages.
 */
export async function watchProductPage(
  platformId: string,
  item: Pick<DealWatchItemRow, 'page_url' | 'retailer'>,
): Promise<DealWatchItemRow | null> {
  const [row] = await q<DealWatchItemRow>(
    `INSERT INTO deal_watch_items (platform_id, page_url, retailer, watch_until)
     SELECT $1, $2, $3, now() + make_interval(days => $4)
      WHERE EXISTS (SELECT 1 FROM deal_watch_items
                     WHERE platform_id = $1 AND page_url = $2 AND watch_until > now())
         OR (SELECT count(*)::int FROM deal_watch_items
              WHERE platform_id = $1 AND watch_until > now()) < $5
     ON CONFLICT (platform_id, page_url) DO UPDATE
       SET retailer = EXCLUDED.retailer, watch_until = EXCLUDED.watch_until
     RETURNING ${DEAL_WATCH_ITEM_COLUMNS}`,
    [platformId, item.page_url, item.retailer, WATCH_ITEM_DAYS, WATCH_LIST_CAP],
  );
  if (row) log.info('product page watched', { platform_id: platformId, page_url: row.page_url });
  return row ?? null;
}

/** The pages a platform is watching now, the longest unchecked first. */
export async function listWatchItems(platformId: string): Promise<DealWatchItemRow[]> {
  return q<DealWatchItemRow>(
    `SELECT ${DEAL_WATCH_ITEM_COLUMNS}
       FROM deal_watch_items
      WHERE platform_id = $1 AND watch_until > now()
      ORDER BY last_checked_at ASC NULLS FIRST, first_seen_at
      LIMIT $2`,
    [platformId, WATCH_LIST_CAP],
  );
}
