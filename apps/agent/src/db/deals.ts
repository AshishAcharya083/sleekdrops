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
import type pg from 'pg';
import { z } from 'zod';
import { isUuid } from '../distribution/admin.js';
import { createLogger } from '../lib/log.js';
import { HOUR_MS } from '../lib/timeUnits.js';
import { offersDeals, type Platform } from '../platform/types.js';
import { getSetting, pool, q } from './pool.js';

const log = createLogger('deals');

/**
 * What a deal's status may be. Mirrors deals_status_check in migration 036,
 * and apps/admin/src/deals.ts (DEAL_STATUSES).
 */
export const DEAL_STATUSES = ['live', 'taken_down', 'ended'] as const;

export type DealStatus = (typeof DEAL_STATUSES)[number];

export function isDealStatus(value: unknown): value is DealStatus {
  return typeof value === 'string' && (DEAL_STATUSES as readonly string[]).includes(value);
}

/**
 * Why a deal was taken down. Mirrors deals_taken_down_reason_check in migration
 * 036, and apps/admin/src/deals.ts (DEAL_TAKE_DOWN_REASONS).
 */
export const DEAL_TAKE_DOWN_REASONS = ['operator'] as const;

export type DealTakeDownReason = (typeof DEAL_TAKE_DOWN_REASONS)[number];

export function isDealTakeDownReason(value: unknown): value is DealTakeDownReason {
  return typeof value === 'string' && (DEAL_TAKE_DOWN_REASONS as readonly string[]).includes(value);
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

/** The most live deals listLiveDeals returns. */
export const LIVE_DEAL_LIMIT = 200;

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
  was_price_cents: number | null;
  was_price_from: Date | null;
  was_price_to: Date | null;
  price_checked_at: Date;
  checked_url: string;
  /** Null when the deal has no end date. */
  expires_at: Date | null;
  featured: boolean;
  status: DealStatus;
  taken_down_reason: DealTakeDownReason | null;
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
  'price_now_cents, was_price_cents, was_price_from, was_price_to, price_checked_at, checked_url, expires_at, ' +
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
    `(${alias}.status = 'live' AND (${alias}.expires_at IS NULL OR ${alias}.expires_at > now())` +
    ` AND ${alias}.price_checked_at > now() - make_interval(hours => ${staleHoursParam}))`
  );
}

/** liveDealSql over the unaliased deals table, with DEAL_STALE_AFTER_HOURS bound at $2. */
const LIVE_DEAL_SQL = liveDealSql('deals', '$2');

/** The same rule as liveDealSql, over a row and the caller's clock. */
export function isDealLive(deal: Pick<DealRow, 'status' | 'expires_at' | 'price_checked_at'>, now: Date): boolean {
  return (
    deal.status === 'live' &&
    (deal.expires_at === null || now.getTime() < deal.expires_at.getTime()) &&
    now.getTime() - deal.price_checked_at.getTime() < DEAL_STALE_AFTER_MS
  );
}

// ---------------------------------------------------------------------------
// Settings

/** The per-platform setting holding whether automatic deals are on and how many a day the site aims for. */
export const DEALS_SETTING = 'deals';

/**
 * How many deals a day an operator may ask the site to aim for. Mirrors
 * apps/admin/src/deals.ts (MIN_DEALS_DAILY_TARGET, MAX_DEALS_DAILY_TARGET).
 */
export const dealsDailyTargetSchema = z.number().int().min(0).max(20);

/**
 * What a platform's DEALS_SETTING may hold. A field missing or not valid reads
 * as absent, so it falls back to its default alone; other keys are kept.
 */
const storedDealsSettingSchema = z
  .object({
    enabled: z.boolean().optional().catch(undefined),
    daily_target: dealsDailyTargetSchema.optional().catch(undefined),
  })
  .passthrough()
  .catch({});

export interface DealsSettings {
  enabled: boolean;
  dailyTarget: number;
}

export const DEFAULT_DEALS_DAILY_TARGET = 5;

/**
 * A platform's deals settings: on with a daily target of 5 unless an operator
 * saved otherwise, on a platform that offers deals; always off with a target
 * of 0 on any other.
 */
export async function dealsSettings(platform: Pick<Platform, 'id' | 'monetisation'>): Promise<DealsSettings> {
  if (!offersDeals(platform.monetisation)) return { enabled: false, dailyTarget: 0 };
  const stored = storedDealsSettingSchema.parse(await getSetting<unknown>(platform.id, DEALS_SETTING, {}));
  return {
    enabled: stored.enabled ?? true,
    dailyTarget: stored.daily_target ?? DEFAULT_DEALS_DAILY_TARGET,
  };
}

// ---------------------------------------------------------------------------
// Deals

type Db = pg.Pool | pg.PoolClient;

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
  | 'was_price_cents'
  | 'was_price_from'
  | 'was_price_to'
  | 'checked_url'
  | 'expires_at'
  | 'featured'
>;

/** The price a fresh check of a deal's page found, with the was-price our checks back, if any. */
export type DealCheck = Pick<
  DealRow,
  'price_now_cents' | 'was_price_cents' | 'was_price_from' | 'was_price_to' | 'checked_url'
>;

export interface DealListRow extends DealRow {
  is_live: boolean;
}

/** A platform's deals in any status, newest first, each with whether it is live now; has_more when there were more than `limit`. */
export async function listDeals(
  platformId: string,
  opts: { limit: number },
): Promise<{ deals: DealListRow[]; has_more: boolean }> {
  const rows = await q<DealListRow>(
    `SELECT ${DEAL_COLUMNS}, ${LIVE_DEAL_SQL} AS is_live
       FROM deals
      WHERE platform_id = $1
      ORDER BY created_at DESC, slug
      LIMIT $3`,
    [platformId, DEAL_STALE_AFTER_HOURS, opts.limit + 1],
  );
  return { deals: rows.slice(0, opts.limit), has_more: rows.length > opts.limit };
}

/** A platform's live deals, newest first. */
export async function listLiveDeals(platformId: string, db: Db = pool): Promise<DealRow[]> {
  const { rows } = await db.query<DealRow>(
    `SELECT ${DEAL_COLUMNS}
       FROM deals
      WHERE platform_id = $1 AND ${LIVE_DEAL_SQL}
      ORDER BY created_at DESC, slug
      LIMIT $3`,
    [platformId, DEAL_STALE_AFTER_HOURS, LIVE_DEAL_LIMIT],
  );
  return rows;
}

/** End every deal of the platform still marked live that is no longer live (expired or stale); returns those it ended. */
export async function endLapsedDeals(platformId: string, db: Db = pool): Promise<DealRow[]> {
  const { rows } = await db.query<DealRow>(
    `UPDATE deals SET status = 'ended'
      WHERE platform_id = $1 AND status = 'live' AND NOT ${LIVE_DEAL_SQL}
      RETURNING ${DEAL_COLUMNS}`,
    [platformId, DEAL_STALE_AFTER_HOURS],
  );
  if (rows.length > 0) log.info('lapsed deals ended', { platform_id: platformId, count: rows.length });
  return rows;
}

/** One of a platform's deals by id; null for a non-uuid id, a missing one or another platform's deal. */
export async function getDeal(platformId: string, id: string, db: Db = pool): Promise<DealRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db.query<DealRow>(`SELECT ${DEAL_COLUMNS} FROM deals WHERE platform_id = $1 AND id = $2`, [
    platformId,
    id,
  ]);
  return rows[0] ?? null;
}

/**
 * Write a deal just price-checked, live, or bring the platform's deal of that
 * slug up to date. A deal taken down stays down.
 */
export async function upsertDeal(platformId: string, deal: NewDeal): Promise<DealRow> {
  const [row] = await q<DealRow>(
    `INSERT INTO deals
       (platform_id, slug, title, description, brand, brand_mark, retailer, category_slug, product_url, go_slug,
        price_now_cents, was_price_cents, was_price_from, was_price_to, price_checked_at, checked_url, expires_at,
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
           was_price_cents = EXCLUDED.was_price_cents,
           was_price_from = EXCLUDED.was_price_from,
           was_price_to = EXCLUDED.was_price_to,
           price_checked_at = EXCLUDED.price_checked_at,
           checked_url = EXCLUDED.checked_url,
           expires_at = EXCLUDED.expires_at,
           featured = EXCLUDED.featured,
           status = CASE WHEN deals.status = 'taken_down' THEN deals.status ELSE 'live' END
     RETURNING ${DEAL_COLUMNS}`,
    [platformId, ...newDealValues(deal)],
  );
  log.info('deal written', { platform_id: platformId, slug: row.slug, status: row.status });
  return row;
}

/** A new deal with, optionally, its own check time, status and take-down reason. */
export type DealSeed = NewDeal & Partial<Pick<DealRow, 'price_checked_at' | 'status' | 'taken_down_reason'>>;

/**
 * Write a new deal as given: checked at `price_checked_at` (now when left out)
 * and in `status` (live when left out). For seeding a deal of a known age; the
 * agent's own writes go through upsertDeal.
 */
export async function insertDealRow(platformId: string, deal: DealSeed, db: Db = pool): Promise<DealRow> {
  const { rows } = await db.query<DealRow>(
    `INSERT INTO deals
       (platform_id, slug, title, description, brand, brand_mark, retailer, category_slug, product_url, go_slug,
        price_now_cents, was_price_cents, was_price_from, was_price_to, checked_url, expires_at, featured,
        price_checked_at, status, taken_down_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
             coalesce($18::timestamptz, now()), coalesce($19, 'live'), $20)
     RETURNING ${DEAL_COLUMNS}`,
    [
      platformId,
      ...newDealValues(deal),
      deal.price_checked_at ?? null,
      deal.status ?? null,
      deal.taken_down_reason ?? null,
    ],
  );
  return rows[0];
}

function newDealValues(deal: NewDeal): unknown[] {
  return [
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
    deal.was_price_cents,
    deal.was_price_from,
    deal.was_price_to,
    deal.checked_url,
    deal.expires_at,
    deal.featured,
  ];
}

/** Record a fresh check of a deal's price, stamped now; null when the platform has no deal of that slug. */
export async function recordDealCheck(platformId: string, slug: string, check: DealCheck): Promise<DealRow | null> {
  const [row] = await q<DealRow>(
    `UPDATE deals
        SET price_now_cents = $3, was_price_cents = $4, was_price_from = $5, was_price_to = $6,
            checked_url = $7, price_checked_at = now()
      WHERE platform_id = $1 AND slug = $2
      RETURNING ${DEAL_COLUMNS}`,
    [
      platformId,
      slug,
      check.price_now_cents,
      check.was_price_cents,
      check.was_price_from,
      check.was_price_to,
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

/**
 * Take one of a platform's live deals down for `reason`. A deal already taken
 * down or ended comes back unchanged; null for a non-uuid id, a missing one or
 * another platform's deal.
 */
export async function takeDownDeal(
  platformId: string,
  id: string,
  reason: DealTakeDownReason,
  db: Db = pool,
): Promise<DealRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db.query<DealRow & { changed: boolean }>(
    `WITH changed AS (
       UPDATE deals SET status = 'taken_down', taken_down_reason = $3
        WHERE platform_id = $1 AND id = $2 AND status = 'live'
        RETURNING ${DEAL_COLUMNS}
     )
     SELECT ${DEAL_COLUMNS}, true AS changed FROM changed
     UNION ALL
     SELECT ${DEAL_COLUMNS}, false AS changed FROM deals
      WHERE platform_id = $1 AND id = $2 AND NOT EXISTS (SELECT 1 FROM changed)`,
    [platformId, id, reason],
  );
  const [found] = rows;
  if (!found) return null;
  const { changed, ...deal } = found;
  if (changed) log.info('deal taken down', { platform_id: platformId, deal_id: id, reason });
  return deal;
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
