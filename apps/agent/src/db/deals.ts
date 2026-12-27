// Deals, the price checks behind them and the product pages being watched for
// them - the only module with SQL on the deals tables ([agent.deal-store]).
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
import { leaseLapsedSql } from '../pipeline/lease.js';
import { offersDeals, type Platform } from '../platform/types.js';
import { getSetting, lockAdvisoryXact, pool, q, withTransaction } from './pool.js';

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
 * Why a deal was taken down: by an operator, or for what the agent's re-check
 * of its page found. Mirrors deals_taken_down_reason_check in migration 039,
 * and apps/admin/src/deals.ts (DEAL_TAKE_DOWN_REASONS).
 */
export const DEAL_TAKE_DOWN_REASONS = [
  'operator',
  'price_rose',
  'out_of_stock',
  'sale_ended',
  'page_gone',
  'page_refused',
  'retailer_not_allowed',
  'category_not_allowed',
] as const;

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

/** The most product pages a platform watches at once; past it, the pages added longest ago are dropped. */
export const WATCH_LIST_CAP = 300;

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

/** Whether the platform has a live deal on the watched page aliased `alias`. */
const watchedPageHasLiveDeal = (alias: string, staleHoursParam: string): string =>
  `EXISTS (SELECT 1 FROM deals d WHERE d.platform_id = ${alias}.platform_id AND d.product_url = ${alias}.page_url` +
  ` AND ${liveDealSql('d', staleHoursParam)})`;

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

/** The price a fresh check of a deal's page found, with the was-price our checks back, if any, and when the deal ends. */
export type DealCheck = Pick<
  DealRow,
  'price_now_cents' | 'was_price_cents' | 'was_price_from' | 'was_price_to' | 'checked_url' | 'expires_at'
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

/**
 * Record a fresh check of a deal's price, stamped now, with its /go/ link
 * ending on the deal's day in `timeZone`; null when the platform has no deal
 * of that slug.
 */
export async function recordDealCheck(
  platformId: string,
  slug: string,
  check: DealCheck,
  timeZone: string,
): Promise<DealRow | null> {
  const [row] = await q<DealRow>(
    `WITH checked AS (
       UPDATE deals
          SET price_now_cents = $3, was_price_cents = $4, was_price_from = $5, was_price_to = $6,
              checked_url = $7, expires_at = $8, price_checked_at = now()
        WHERE platform_id = $1 AND slug = $2
        RETURNING ${DEAL_COLUMNS}
     ), link AS (
       UPDATE affiliate_links l
          SET expires_at = (checked.expires_at AT TIME ZONE $9)::date, updated_at = now()
         FROM checked
        WHERE l.platform_id = $1 AND l.slug = checked.go_slug
          AND l.expires_at IS DISTINCT FROM (checked.expires_at AT TIME ZONE $9)::date
     )
     SELECT ${DEAL_COLUMNS} FROM checked`,
    [
      platformId,
      slug,
      check.price_now_cents,
      check.was_price_cents,
      check.was_price_from,
      check.was_price_to,
      check.checked_url,
      check.expires_at,
      timeZone,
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
 * Watch a product page the deal scout is looking at now for the next
 * WATCH_ITEM_DAYS, or watch one already on the list for that long again. Past
 * WATCH_LIST_CAP pages, the platform stops watching
 * those added longest ago, never a page one of its live deals is on; pages
 * whose watch has run out go first.
 */
export async function watchProductPage(
  platformId: string,
  item: Pick<DealWatchItemRow, 'page_url' | 'retailer'>,
): Promise<DealWatchItemRow> {
  const row = await withTransaction(async (client) => {
    await lockAdvisoryXact(client, 'deal-watch-list', platformId);
    const { rows } = await client.query<DealWatchItemRow>(
      `INSERT INTO deal_watch_items (platform_id, page_url, retailer, watch_until)
       VALUES ($1, $2, $3, now() + make_interval(days => $4))
       ON CONFLICT (platform_id, page_url) DO UPDATE
         SET retailer = EXCLUDED.retailer, watch_until = EXCLUDED.watch_until
       RETURNING ${DEAL_WATCH_ITEM_COLUMNS}`,
      [platformId, item.page_url, item.retailer, WATCH_ITEM_DAYS],
    );
    const { rowCount } = await client.query(
      `DELETE FROM deal_watch_items
        WHERE platform_id = $1
          AND (watch_until <= now() OR id IN (
            SELECT w.id FROM deal_watch_items w
             WHERE w.platform_id = $1 AND w.watch_until > now()
             ORDER BY ${watchedPageHasLiveDeal('w', '$2')} DESC, w.watch_until DESC, w.id DESC
            OFFSET $3))`,
      [platformId, DEAL_STALE_AFTER_HOURS, WATCH_LIST_CAP],
    );
    if (rowCount) log.info('watched pages dropped', { platform_id: platformId, count: rowCount });
    return rows[0];
  });
  log.info('product page watched', { platform_id: platformId, page_url: row.page_url });
  return row;
}

/** Keep every page one of the platform's live deals is on watched, for WATCH_ITEM_DAYS from now. */
export async function watchLiveDealPages(platformId: string): Promise<void> {
  const rows = await q<{ page_url: string }>(
    `INSERT INTO deal_watch_items (platform_id, page_url, retailer, watch_until)
     SELECT d.platform_id, d.product_url, d.retailer, now() + make_interval(days => $3)
       FROM deals d
      WHERE d.platform_id = $1 AND ${liveDealSql('d', '$2')}
     ON CONFLICT (platform_id, page_url) DO UPDATE SET watch_until = EXCLUDED.watch_until
       WHERE deal_watch_items.watch_until < EXCLUDED.watch_until - make_interval(days => 1)
     RETURNING page_url`,
    [platformId, DEAL_STALE_AFTER_HOURS, WATCH_ITEM_DAYS],
  );
  if (rows.length > 0) log.info('live deal pages watched', { platform_id: platformId, count: rows.length });
}

/** Stop watching a product page, as when it is gone or its retailer refuses it. */
export async function unwatchProductPage(platformId: string, pageUrl: string): Promise<void> {
  const rows = await q(`DELETE FROM deal_watch_items WHERE platform_id = $1 AND page_url = $2 RETURNING id`, [
    platformId,
    pageUrl,
  ]);
  if (rows.length > 0) log.info('product page unwatched', { platform_id: platformId, page_url: pageUrl });
}

/** How soon a watched page is due its next check. */
export interface WatchDue {
  /** A page one of the platform's live deals is on, after its last good check. */
  liveDealHours: number;
  /** Any other page, after its last good check. */
  watchedHours: number;
  /** Any page, after its last check started, read or not. */
  retryMinutes: number;
}

/** A watched page claimed for its check. */
export type ClaimedWatchItem = Pick<DealWatchItemRow, 'id' | 'platform_id' | 'page_url' | 'retailer' | 'last_checked_at'>;

/**
 * Claim up to `limit` of the platform's watched pages whose check is due, the
 * pages of live deals first, then those checked longest ago, under a lease of
 * `leaseSeconds` held by `claimedBy`. A page another check holds is skipped
 * until its lease lapses, and so is every page in `exceptIds`.
 */
export async function claimDueWatchItems(
  platformId: string,
  claimedBy: string,
  opts: { limit: number; leaseSeconds: number; due: WatchDue; exceptIds?: readonly string[] },
): Promise<ClaimedWatchItem[]> {
  const rows = await q<ClaimedWatchItem>(
    `UPDATE deal_watch_items
        SET claimed_by = $2, lease_expires_at = now() + make_interval(secs => $3), last_attempt_at = now()
      WHERE id IN (
        SELECT w.id FROM deal_watch_items w
         WHERE w.platform_id = $1 AND w.watch_until > now() AND ${leaseLapsedSql('w')}
           AND w.id <> ALL($9::uuid[])
           AND (w.last_attempt_at IS NULL OR w.last_attempt_at <= now() - make_interval(mins => $4))
           AND (w.last_checked_at IS NULL OR w.last_checked_at <= now() - make_interval(hours =>
                 CASE WHEN ${watchedPageHasLiveDeal('w', '$5')} THEN $6::int ELSE $7::int END))
         ORDER BY ${watchedPageHasLiveDeal('w', '$5')} DESC, w.last_checked_at ASC NULLS FIRST, w.id
         LIMIT $8
         FOR UPDATE SKIP LOCKED)
      RETURNING id, platform_id, page_url, retailer, last_checked_at`,
    [
      platformId,
      claimedBy,
      opts.leaseSeconds,
      opts.due.retryMinutes,
      DEAL_STALE_AFTER_HOURS,
      opts.due.liveDealHours,
      opts.due.watchedHours,
      opts.limit,
      opts.exceptIds ?? [],
    ],
  );
  if (rows.length > 0) log.info('watched pages claimed', { platform_id: platformId, claimed_by: claimedBy, count: rows.length });
  return rows;
}

/** Let go of a claimed watched page; false when the claim was no longer `claimedBy`'s. */
export async function releaseWatchItem(platformId: string, id: string, claimedBy: string): Promise<boolean> {
  const rows = await q(
    `UPDATE deal_watch_items SET claimed_by = NULL, lease_expires_at = NULL
      WHERE platform_id = $1 AND id = $2 AND claimed_by = $3
      RETURNING id`,
    [platformId, id, claimedBy],
  );
  return rows.length > 0;
}

/**
 * Let go of a claimed watched page unspent, as for the Claude usage hold: the
 * attempt is not counted, so the page is due again at once. False when the
 * claim was no longer `claimedBy`'s.
 */
export async function handBackWatchItem(platformId: string, id: string, claimedBy: string): Promise<boolean> {
  const rows = await q(
    `UPDATE deal_watch_items SET claimed_by = NULL, lease_expires_at = NULL, last_attempt_at = NULL
      WHERE platform_id = $1 AND id = $2 AND claimed_by = $3
      RETURNING id`,
    [platformId, id, claimedBy],
  );
  return rows.length > 0;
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

// ---------------------------------------------------------------------------
// Pages the scout looked at

/**
 * Note that the platform's deal scout looked at the page now, whether or not
 * the page is watched, and forget the pages it looked at over `keepHours` ago.
 */
export async function recordPageScouted(platformId: string, pageUrl: string, keepHours: number): Promise<void> {
  await q(
    `WITH forgotten AS (
       DELETE FROM deal_scouted_pages
        WHERE platform_id = $1 AND scouted_at <= now() - make_interval(hours => $3)
     )
     INSERT INTO deal_scouted_pages (platform_id, page_url) VALUES ($1, $2)
     ON CONFLICT (platform_id, page_url) DO UPDATE SET scouted_at = now()`,
    [platformId, pageUrl, keepHours],
  );
}

/** Of `pageUrls`, the pages the platform's deal scout looked at within the last `withinHours`. */
export async function pagesScoutedWithin(
  platformId: string,
  pageUrls: readonly string[],
  withinHours: number,
): Promise<Set<string>> {
  const rows = await q<{ page_url: string }>(
    `SELECT page_url FROM deal_scouted_pages
      WHERE platform_id = $1 AND page_url = ANY($2::text[])
        AND scouted_at > now() - make_interval(hours => $3)`,
    [platformId, pageUrls, withinHours],
  );
  return new Set(rows.map((row) => row.page_url));
}

// ---------------------------------------------------------------------------
// Publishing

/** The deals of a platform on one product page that are live or were written within `withinDays`, newest first. */
export interface EarlierDeal {
  id: string;
  price_now_cents: number;
  is_live: boolean;
  created_at: Date;
}

/** The platform's deals on `productUrl` that are live now, or were written in the last `withinDays` days. */
export async function earlierDealsOn(
  platformId: string,
  productUrl: string,
  withinDays: number,
  db: Db = pool,
): Promise<EarlierDeal[]> {
  const { rows } = await db.query<EarlierDeal>(
    `SELECT id, price_now_cents, ${LIVE_DEAL_SQL} AS is_live, created_at
       FROM deals
      WHERE platform_id = $1 AND product_url = $3
        AND (${LIVE_DEAL_SQL} OR created_at > now() - make_interval(days => $4))
      ORDER BY created_at DESC`,
    [platformId, DEAL_STALE_AFTER_HOURS, productUrl, withinDays],
  );
  return rows;
}

/** The platform's live deal on `productUrl`, or null when it has none. */
export async function liveDealOn(platformId: string, productUrl: string, db: Db = pool): Promise<DealRow | null> {
  const { rows } = await db.query<DealRow>(
    `SELECT ${DEAL_COLUMNS} FROM deals
      WHERE platform_id = $1 AND product_url = $3 AND ${LIVE_DEAL_SQL}
      ORDER BY created_at DESC
      LIMIT 1`,
    [platformId, DEAL_STALE_AFTER_HOURS, productUrl],
  );
  return rows[0] ?? null;
}

/** How many of the platform's deals written since the start of today in `timeZone` are live now. */
export async function newLiveDealsToday(platformId: string, timeZone: string, db: Db = pool): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM deals
      WHERE platform_id = $1 AND ${LIVE_DEAL_SQL} AND created_at >= date_trunc('day', now(), $3)`,
    [platformId, DEAL_STALE_AFTER_HOURS, timeZone],
  );
  return rows[0].n;
}

/** When a deal being published ends: the moment its page states, or a number of days after it goes live. */
export type DealEnd = { at: Date } | { afterDays: number };

/** A deal the agent publishes, its end stamped on the database clock unless its page states one. */
export type DealToPublish = Omit<NewDeal, 'expires_at'> & { ends: DealEnd };

/** Thrown when a deal's /go/ slug already sends readers somewhere else. */
export class DealGoSlugTakenError extends Error {
  override readonly name = 'DealGoSlugTakenError';

  constructor(readonly goSlug: string) {
    super(`the /go/${goSlug} link already leads somewhere else, so the deal was not written`);
  }
}

/**
 * Write a new live deal, checked now, and the /go/ link its buy button uses:
 * the platform's affiliate_links row of its go_slug, leading to its product
 * page until the day it expires in `timeZone`. A deal its page gives no end
 * ends `afterDays` from now on the database clock. Both in the caller's
 * transaction `client`. Null, writing nothing, when the platform already has a
 * deal of that slug; throws DealGoSlugTakenError when the go slug is another
 * link's.
 */
export async function publishDeal(
  platformId: string,
  deal: DealToPublish,
  timeZone: string,
  client: pg.PoolClient,
): Promise<DealRow | null> {
  const { ends, ...fields } = deal;
  const { rows } = await client.query<DealRow>(
    `INSERT INTO deals
       (platform_id, slug, title, description, brand, brand_mark, retailer, category_slug, product_url, go_slug,
        price_now_cents, was_price_cents, was_price_from, was_price_to, price_checked_at, checked_url, expires_at,
        featured)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now(), $15,
             COALESCE($16::timestamptz, now() + make_interval(days => $18)), $17)
     ON CONFLICT (platform_id, slug) DO NOTHING
     RETURNING ${DEAL_COLUMNS}`,
    [
      platformId,
      ...newDealValues({ ...fields, expires_at: 'at' in ends ? ends.at : null }),
      'afterDays' in ends ? ends.afterDays : 0,
    ],
  );
  const [row] = rows;
  if (!row) return null;
  const link = await client.query(
    `INSERT INTO affiliate_links (platform_id, slug, default_url, note, expires_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, ($5::timestamptz AT TIME ZONE $6)::date, now(), now())
     ON CONFLICT (platform_id, slug) DO NOTHING
     RETURNING slug`,
    [platformId, row.go_slug, row.product_url, `deal ${row.slug} at ${row.retailer}`, row.expires_at, timeZone],
  );
  if (link.rowCount === 0) throw new DealGoSlugTakenError(row.go_slug);
  return row;
}

// ---------------------------------------------------------------------------
// Scout lease

/**
 * Claim the platform's deal scout for `claimedBy` under a lease of
 * `leaseSeconds`, unless another copy holds it or a run started less than
 * `everyMinutes` ago. True when claimed.
 */
export async function claimDealScout(
  platformId: string,
  claimedBy: string,
  opts: { leaseSeconds: number; everyMinutes: number },
): Promise<boolean> {
  const rows = await q(
    `INSERT INTO deal_scout_leases (platform_id, claimed_by, lease_expires_at, last_started_at)
     VALUES ($1, $2, now() + make_interval(secs => $3), now())
     ON CONFLICT (platform_id) DO UPDATE
       SET claimed_by = EXCLUDED.claimed_by, lease_expires_at = EXCLUDED.lease_expires_at,
           last_started_at = EXCLUDED.last_started_at
     WHERE ${leaseLapsedSql('deal_scout_leases')}
       AND deal_scout_leases.last_started_at <= now() - make_interval(mins => $4)
     RETURNING platform_id`,
    [platformId, claimedBy, opts.leaseSeconds, opts.everyMinutes],
  );
  if (rows.length > 0) log.info('deal scout claimed', { platform_id: platformId, claimed_by: claimedBy });
  return rows.length > 0;
}

/** Push the deal scout's lease forward; false once `claimedBy` no longer holds it. */
export async function renewDealScout(platformId: string, claimedBy: string, leaseSeconds: number): Promise<boolean> {
  const rows = await q(
    `UPDATE deal_scout_leases SET lease_expires_at = now() + make_interval(secs => $3)
      WHERE platform_id = $1 AND claimed_by = $2
      RETURNING platform_id`,
    [platformId, claimedBy, leaseSeconds],
  );
  return rows.length > 0;
}

/** Let go of the platform's deal scout, when `claimedBy` still holds it. */
export async function releaseDealScout(platformId: string, claimedBy: string): Promise<void> {
  await q(
    `UPDATE deal_scout_leases SET claimed_by = NULL, lease_expires_at = NULL
      WHERE platform_id = $1 AND claimed_by = $2`,
    [platformId, claimedBy],
  );
}

/**
 * Let go of the platform's deal scout unspent, as for the Claude usage hold,
 * when `claimedBy` still holds it: the run is not counted, so the next one may
 * start at once rather than `everyMinutes` after this one did.
 */
export async function handBackDealScout(platformId: string, claimedBy: string, everyMinutes: number): Promise<void> {
  await q(
    `UPDATE deal_scout_leases
        SET claimed_by = NULL, lease_expires_at = NULL, last_started_at = now() - make_interval(mins => $3)
      WHERE platform_id = $1 AND claimed_by = $2`,
    [platformId, claimedBy, everyMinutes],
  );
}

// ---------------------------------------------------------------------------
// Retailer reads

/**
 * Take the next read of a retailer's site, at most one every
 * `intervalSeconds` across every agent copy: 0 once taken, else how many
 * milliseconds until it may be.
 */
export async function claimRetailerRead(retailerId: string, intervalSeconds: number): Promise<number> {
  const [row] = await q<{ wait_ms: number }>(
    `WITH taken AS (
       INSERT INTO deal_retailer_reads (retailer_id, last_read_at) VALUES ($1, now())
       ON CONFLICT (retailer_id) DO UPDATE SET last_read_at = now()
        WHERE deal_retailer_reads.last_read_at <= now() - make_interval(secs => $2)
       RETURNING retailer_id
     )
     SELECT CASE WHEN EXISTS (SELECT 1 FROM taken) THEN 0
                 ELSE GREATEST(1, ceil(extract(epoch FROM
                        (SELECT r.last_read_at FROM deal_retailer_reads r WHERE r.retailer_id = $1)
                        + make_interval(secs => $2) - now()) * 1000))::int
            END AS wait_ms`,
    [retailerId, intervalSeconds],
  );
  return row.wait_ms;
}
