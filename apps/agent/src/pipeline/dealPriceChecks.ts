// The deal price checker: reads every watched product page again on a
// schedule - a live deal's page at least every LIVE_DEAL_CHECK_HOURS, every
// other page about daily - and records what it found as a price check. A live
// deal that no longer passes dealGoLiveProblems, or whose price rose, is taken
// down with the reason; one whose price dropped shows the new price. A page
// that cannot be read leaves its deal as it is, so the deal lapses once its
// last good check is DEAL_STALE_AFTER_HOURS old.
//
// Due pages are claimed one at a time under a lease, so agent copies share the
// list. The checker never asks for a rebuild: the deal rebuild tick
// (dealRebuild.ts) picks up what it wrote.
import {
  acceptedPrice,
  backedWasPrice,
  type ClaimedPrice,
  type DealCheck,
  dealGoLiveProblems,
  PRICE_HISTORY_CHECKS,
  type PriceRead,
  retailerOf,
  retailerProblems,
  saleEndOf,
} from '../content/dealChecks.js';
import {
  type ClaimedWatchItem,
  claimDueWatchItems,
  type DealRow,
  type DealTakeDownReason,
  liveDealOn,
  priceChecksFor,
  recordDealCheck,
  recordPriceCheck,
  releaseWatchItem,
  takeDownDeal,
  unwatchProductPage,
  watchLiveDealPages,
} from '../db/deals.js';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger, type Logger } from '../lib/log.js';
import { AGENT_EVENTS, type AgentEvent, trackAgentEvent } from '../lib/productEvents.js';
import { MINUTE_MS } from '../lib/timeUnits.js';
import { type DealSources, dealSourcesFor } from '../platform/dealSources.js';
import { listPlatforms } from '../platform/registry.js';
import { offersDeals, type Platform } from '../platform/types.js';
import { type RetailerPageReader, retailerPages } from '../tools/retailerPages.js';
import { DEAL_WATCH_LEASE_SECONDS } from './lease.js';
import { claimIdentity } from './worker.js';

/** How often the checker's tick looks for due pages. */
export const DEAL_PRICE_CHECK_INTERVAL_MINUTES = 10;

/** How long after its last good check a live deal's page is due again: well inside the promised 12 hours. */
export const LIVE_DEAL_CHECK_HOURS = 8;

/** How long after its last good check any other watched page is due again: about daily. */
export const WATCHED_PAGE_CHECK_HOURS = 22;

/** How long after a check that read nothing the page is tried again. */
export const RETRY_CHECK_MINUTES = 60;

/** How long one tick keeps claiming due pages of one platform before it leaves the rest to the next. */
const TICK_BUDGET_MINUTES = 8;

const defaultLog = createLogger('deal-price-checks');

const sendEvent = (event: AgentEvent): void => void trackAgentEvent(event);

/** What checking one watched page came to. */
export type WatchedPageOutcome =
  /** Its price was recorded; no live deal is on it. */
  | 'checked'
  /** Its live deal still holds, at the same price or a lower one. */
  | 'deal_kept'
  | 'deal_taken_down'
  /** It was not read, or showed no price that could be proven; it is tried again later. */
  | 'not_read'
  /** It is no longer watched: gone, refused, off the allow-list or never priced. */
  | 'unwatched';

export interface DealPriceCheckDeps {
  now?: () => Date;
  log?: Logger;
  trackEvent?: (event: AgentEvent) => void;
  /** Every platform; the tick visits those that offer deals. */
  platforms?: () => Promise<Platform[]>;
  pages?: RetailerPageReader;
  claimedBy?: () => string;
}

/** One pass over every platform that offers deals. Never rejects: each failure is one error line. */
export async function dealPriceCheckTick(deps: DealPriceCheckDeps = {}): Promise<void> {
  const log = deps.log ?? defaultLog;
  try {
    const platforms = (await (deps.platforms ?? listPlatforms)()).filter((platform) => offersDeals(platform.monetisation));
    await Promise.all(
      platforms.map((platform) =>
        checkDealPrices(platform, deps).catch((err: unknown) =>
          log.error('deal price checks failed', { platform_id: platform.id, ...errorLogFields(err) }),
        ),
      ),
    );
  } catch (err) {
    log.error('deal price check tick failed', { ...errorLogFields(err) });
  }
}

/** Check one platform's due watched pages until none is due or the tick's budget is spent; how many it checked. */
export async function checkDealPrices(platform: Platform, deps: DealPriceCheckDeps = {}): Promise<number> {
  const sources = dealSourcesFor(platform.id);
  const [home] = platform.editions;
  if (sources === null || !home) return 0;
  const now = deps.now ?? (() => new Date());
  const claimedBy = (deps.claimedBy ?? claimIdentity)();
  const startedAt = now().getTime();
  await watchLiveDealPages(platform.id);

  let checked = 0;
  while (now().getTime() - startedAt < TICK_BUDGET_MINUTES * MINUTE_MS) {
    const [item] = await claimDueWatchItems(platform.id, claimedBy, {
      limit: 1,
      leaseSeconds: DEAL_WATCH_LEASE_SECONDS,
      due: { liveDealHours: LIVE_DEAL_CHECK_HOURS, watchedHours: WATCHED_PAGE_CHECK_HOURS, retryMinutes: RETRY_CHECK_MINUTES },
    });
    if (!item) break;
    try {
      await checkWatchedPage(platform, item, { sources, timeZone: home.timeZone }, deps);
    } finally {
      await releaseWatchItem(platform.id, item.id, claimedBy);
    }
    checked += 1;
  }
  return checked;
}

/** Read one watched page again, record its price and settle the live deal on it, if any. */
export async function checkWatchedPage(
  platform: Pick<Platform, 'id'>,
  item: Pick<ClaimedWatchItem, 'page_url'>,
  ctx: { sources: DealSources; timeZone: string },
  deps: DealPriceCheckDeps = {},
): Promise<WatchedPageOutcome> {
  const log = deps.log ?? defaultLog;
  const now = deps.now ?? (() => new Date());
  const pageUrl = item.page_url;
  const fields = { platform_id: platform.id, page_url: pageUrl };
  const deal = await liveDealOn(platform.id, pageUrl);
  const stopWatching = async (reason: DealTakeDownReason | null): Promise<WatchedPageOutcome> => {
    await unwatchProductPage(platform.id, pageUrl);
    if (deal && reason) {
      await takeDown(platform.id, deal, reason, deps);
      return 'deal_taken_down';
    }
    return 'unwatched';
  };

  const retailer = retailerOf(pageUrl, ctx.sources);
  if (retailer === null || retailerProblems(pageUrl, ctx.sources).length > 0) {
    log.info('watched page off the retailer allow-list', fields);
    return stopWatching('retailer_not_allowed');
  }
  const read = await (deps.pages ?? retailerPages).read(retailer, pageUrl);
  if (read.kind === 'gone') {
    log.info('watched page gone', { ...fields, status: read.status });
    return stopWatching('page_gone');
  }
  if (read.kind === 'refused') {
    log.info('watched page refused', { ...fields, why: read.why });
    return stopWatching('page_refused');
  }
  if (read.kind === 'failed') {
    log.warn('watched page not read', { ...fields, has_live_deal: deal !== null, ...errorLogFields(read.error) });
    return 'not_read';
  }

  const { page } = read;
  const accepted = acceptedPrice(page, await knownPrice(platform.id, pageUrl, deal));
  if (accepted === null) {
    log.info('watched page shows no price', { ...fields, has_live_deal: deal !== null });
    // A page never priced cannot back a was-price; a deal's page is tried again until the deal lapses.
    return deal ? 'not_read' : stopWatching(null);
  }
  const priceRead: PriceRead = {
    pageUrl: page.url,
    priceCents: accepted.priceCents,
    currency: accepted.currency,
    // A price stated in the page's text, without an offer, says nothing of stock; the page selling it is taken as in stock.
    inStock: accepted.offer?.inStock ?? true,
    saleEndsAt: saleEndOf(accepted.offer?.priceValidUntil ?? null, ctx.timeZone),
    readAt: new Date(page.readAt),
  };
  await recordPriceCheck(platform.id, {
    page_url: pageUrl,
    price_cents: priceRead.priceCents,
    currency: priceRead.currency,
    in_stock: priceRead.inStock,
    stated_was_cents: accepted.offer?.statedWasCents ?? null,
  });
  if (deal === null) return 'checked';

  const problems = dealGoLiveProblems(
    { productUrl: deal.product_url, categorySlug: deal.category_slug, read: priceRead },
    { sources: ctx.sources, timeZone: ctx.timeZone, now: now() },
  );
  const reason = takeDownReasonFor(problems, deal, priceRead);
  if (reason !== null) {
    if (reason === 'page_gone') await unwatchProductPage(platform.id, pageUrl);
    await takeDown(platform.id, deal, reason, deps, problems);
    return 'deal_taken_down';
  }
  const wasPrice = backedWasPrice(
    await priceChecksFor(platform.id, pageUrl, PRICE_HISTORY_CHECKS),
    priceRead.priceCents,
    ctx.timeZone,
  );
  await recordDealCheck(platform.id, deal.slug, {
    price_now_cents: priceRead.priceCents,
    was_price_cents: wasPrice?.was_price_cents ?? null,
    was_price_from: wasPrice?.was_price_from ?? null,
    was_price_to: wasPrice?.was_price_to ?? null,
    checked_url: page.url,
  });
  if (priceRead.priceCents < deal.price_now_cents) {
    log.info('deal price dropped', { ...fields, deal_id: deal.id, from_cents: deal.price_now_cents, to_cents: priceRead.priceCents });
  }
  return 'deal_kept';
}

/** The price the page is expected to show in its text: its live deal's, else its latest check's. */
async function knownPrice(platformId: string, pageUrl: string, deal: DealRow | null): Promise<ClaimedPrice | null> {
  if (deal) return { cents: deal.price_now_cents };
  const [latest] = await priceChecksFor(platformId, pageUrl, 1);
  return latest ? { cents: latest.price_cents } : null;
}

/**
 * Why a live deal comes down after its page was read again, or null when it
 * stays: the first failed check, in DEAL_CHECKS order, else a price above the
 * deal's.
 */
export function takeDownReasonFor(
  problems: readonly DealCheck[],
  deal: Pick<DealRow, 'price_now_cents'>,
  read: Pick<PriceRead, 'priceCents'>,
): DealTakeDownReason | null {
  for (const problem of problems) {
    const reason = RECHECK_REASONS[problem];
    if (reason) return reason;
  }
  return read.priceCents > deal.price_now_cents ? 'price_rose' : null;
}

/**
 * The take-down reason for each check a live deal can fail on a re-check. A
 * price no longer read in AUD on the retailer's own page means the page that
 * was the deal is gone; the checks only a new deal faces have none.
 */
const RECHECK_REASONS: Record<DealCheck, DealTakeDownReason | null> = {
  amazon: 'retailer_not_allowed',
  retailer: 'retailer_not_allowed',
  price: 'page_gone',
  category: 'category_not_allowed',
  in_stock: 'out_of_stock',
  sale_end: 'sale_ended',
  original_copy: null,
  repeat: null,
};

async function takeDown(
  platformId: string,
  deal: DealRow,
  reason: DealTakeDownReason,
  deps: DealPriceCheckDeps,
  problems: readonly DealCheck[] = [],
): Promise<void> {
  const log = deps.log ?? defaultLog;
  const taken = await takeDownDeal(platformId, deal.id, reason);
  if (taken?.status !== 'taken_down' || taken.taken_down_reason !== reason) return;
  log.info('deal taken down after its check', {
    platform_id: platformId,
    deal_id: deal.id,
    reason,
    failed_checks: problems,
  });
  (deps.trackEvent ?? sendEvent)({
    name: AGENT_EVENTS.dealTakenDown,
    distinctId: platformId,
    properties: { platform_id: platformId, deal_id: deal.id, reason },
  });
}
