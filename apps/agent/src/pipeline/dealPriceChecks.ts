// The deal price checker: reads every watched product page again on a
// schedule - a live deal's page at least every LIVE_DEAL_CHECK_HOURS, every
// other page about daily - and records what it found as a price check. A live
// deal that no longer passes dealGoLiveProblems, or whose price rose, is taken
// down with the reason; one whose price dropped shows the new price. A page
// that cannot be read leaves its deal as it is, so the deal lapses once its
// last good check is DEAL_STALE_AFTER_HOURS old.
//
// A page with no offer data proves its price in its text: the scout's model
// quotes the price the page asks on that read, and the quote has to stand in
// the text word for word, as when the deal went live. The price a deal stood
// at is never taken as proof, since a page that dropped its price often still
// shows the old one as its was-price.
//
// Due pages are claimed one at a time under a lease, so agent copies share the
// list. The checker never asks for a rebuild: the deal rebuild tick
// (dealRebuild.ts) picks up what it wrote.
import { DEAL_DRAFT_TIMEOUT_MINUTES, DEAL_SCOUT_AGENT, type DealDraft, draftDeal } from '../agents/dealScout.js';
import {
  type AcceptedPrice,
  acceptedPrice,
  backedWasPrice,
  type DealCheck,
  dealGoLiveProblems,
  PRICE_HISTORY_CHECKS,
  type PriceRead,
  retailerOf,
  retailerProblems,
  saleEndOf,
  sellsNow,
} from '../content/dealChecks.js';
import {
  type ClaimedWatchItem,
  claimDueWatchItems,
  type DealRow,
  type DealTakeDownReason,
  handBackWatchItem,
  liveDealOn,
  priceChecksFor,
  recordDealCheck,
  recordPriceCheck,
  releaseWatchItem,
  takeDownDeal,
  unwatchProductPage,
  watchLiveDealPages,
} from '../db/deals.js';
import { insertFinishedSession } from '../db/sessions.js';
import { withDeadline } from '../lib/deadline.js';
import { errorLogFields, errorText } from '../lib/errorText.js';
import { createLogger, type Logger } from '../lib/log.js';
import { AGENT_EVENTS, type AgentEvent, trackAgentEvent } from '../lib/productEvents.js';
import { MINUTE_MS } from '../lib/timeUnits.js';
import { handBackForUsageHold, isClaudeUsageHold } from '../llm/claudeUsage.js';
import { UsageTracker } from '../llm/index.js';
import { type DealRetailer, type DealSources, dealSourcesFor } from '../platform/dealSources.js';
import { listPlatforms } from '../platform/registry.js';
import { offersDeals, type Platform } from '../platform/types.js';
import { type RetailerPageReader, retailerPages } from '../tools/retailerPages.js';
import type { OfferPage } from '../tools/webpage.js';
import { DEAL_WATCH_LEASE_SECONDS } from './lease.js';
import { modelFor } from './runner.js';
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

/**
 * What checking one watched page came to: checked (its price was recorded; no
 * live deal is on it), deal_kept (its live deal still holds, at the same price
 * or a lower one), deal_taken_down, not_read (it was not read, or showed no
 * price that could be proven; it is tried again later) or unwatched (gone,
 * refused, off the allow-list or never priced).
 */
export const WATCHED_PAGE_OUTCOMES = ['checked', 'deal_kept', 'deal_taken_down', 'not_read', 'unwatched'] as const;
export type WatchedPageOutcome = (typeof WATCHED_PAGE_OUTCOMES)[number];

export function isWatchedPageOutcome(value: unknown): value is WatchedPageOutcome {
  return WATCHED_PAGE_OUTCOMES.some((outcome) => outcome === value);
}

export interface DealPriceCheckDeps {
  now?: () => Date;
  log?: Logger;
  trackEvent?: (event: AgentEvent) => void;
  /** Every platform; the tick visits those that offer deals. */
  platforms?: () => Promise<Platform[]>;
  pages?: RetailerPageReader;
  /** Reads the price off a page with no offer data. */
  draft?: typeof draftDeal;
  model?: (platformId: string) => Promise<string>;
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
  // Pages handed back for the Claude usage hold are due again at once, so this tick passes them by.
  const handedBack: string[] = [];
  while (now().getTime() - startedAt < TICK_BUDGET_MINUTES * MINUTE_MS) {
    const [item] = await claimDueWatchItems(platform.id, claimedBy, {
      limit: 1,
      leaseSeconds: DEAL_WATCH_LEASE_SECONDS,
      due: { liveDealHours: LIVE_DEAL_CHECK_HOURS, watchedHours: WATCHED_PAGE_CHECK_HOURS, retryMinutes: RETRY_CHECK_MINUTES },
      exceptIds: handedBack,
    });
    if (!item) break;
    let released = false;
    const release = async (): Promise<void> => {
      released = true;
      await releaseWatchItem(platform.id, item.id, claimedBy);
    };
    const handBack = async (): Promise<void> => {
      released = true;
      handedBack.push(item.id);
      await handBackWatchItem(platform.id, item.id, claimedBy);
    };
    try {
      await checkWatchedPage(platform, item, { sources, timeZone: home.timeZone }, deps);
    } catch (err) {
      if (!isClaudeUsageHold(err)) throw err;
      // Only this page needed the model; the pages whose price needs none go on being checked.
      const fields = { platform_id: platform.id, page_url: item.page_url, claimed_by: claimedBy };
      await handBackForUsageHold(err, { release: handBack, log: deps.log ?? defaultLog, fields });
    } finally {
      if (!released) await release();
    }
    checked += 1;
  }
  return checked;
}

/** Read one watched page again, record its price and settle the live deal on it, if any. */
export async function checkWatchedPage(
  platform: Pick<Platform, 'id' | 'name'>,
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
  const proven = pricedByOffer(page) ?? (await pricedByModel(platform, retailer, page, ctx, deps));
  if (proven === 'not_read') return 'not_read';
  if (proven === null) {
    log.info('watched page shows no price', { ...fields, has_live_deal: deal !== null });
    // A page never priced cannot back a was-price; a deal's page is tried again until the deal lapses.
    return deal ? 'not_read' : stopWatching(null);
  }
  const { accepted } = proven;
  const priceRead: PriceRead = {
    pageUrl: page.url,
    priceCents: accepted.priceCents,
    currency: accepted.currency,
    inStock: proven.inStock,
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
  const check = {
    price_now_cents: priceRead.priceCents,
    was_price_cents: wasPrice?.was_price_cents ?? null,
    was_price_from: wasPrice?.was_price_from ?? null,
    was_price_to: wasPrice?.was_price_to ?? null,
    checked_url: page.url,
    // A sale end the page states now is the deal's end; one it no longer states leaves the end the deal had.
    expires_at: priceRead.saleEndsAt ?? deal.expires_at,
  };
  await recordDealCheck(platform.id, deal.slug, check, ctx.timeZone);
  if (priceRead.priceCents < deal.price_now_cents) {
    log.info('deal price dropped', { ...fields, deal_id: deal.id, from_cents: deal.price_now_cents, to_cents: priceRead.priceCents });
  }
  return 'deal_kept';
}

/** A price a page read today proves, and whether the page sells it now. */
interface ProvenPrice {
  accepted: AcceptedPrice;
  inStock: boolean;
}

/** The price and stock the page's offer data states, with no model call; null when it states neither. */
function pricedByOffer(page: OfferPage): ProvenPrice | null {
  const accepted = acceptedPrice(page, null);
  // An offer silent on stock leaves stock to the model, as when the deal went live.
  const inStock = accepted?.offer?.inStock ?? null;
  return accepted && inStock !== null ? { accepted, inStock } : null;
}

/**
 * The page's offer price, else the price the model quotes where it stands word
 * for word in the page's text, with the stock the model reads there; null when
 * the page shows no price.
 * 'not_read' when the model gave no answer in time, so the page is tried again
 * later. A Claude usage hold is thrown for the caller to hand the page back.
 */
async function pricedByModel(
  platform: Pick<Platform, 'id' | 'name'>,
  retailer: DealRetailer,
  page: OfferPage,
  ctx: { sources: DealSources },
  deps: DealPriceCheckDeps,
): Promise<ProvenPrice | 'not_read' | null> {
  const quote = await modelQuote(platform, retailer, page, ctx.sources.categorySlugs, deps);
  if (quote === 'not_read') return 'not_read';
  if (!quote.is_product) return null;
  const accepted = acceptedPrice(page, quote.price_text);
  return accepted && { accepted, inStock: sellsNow(accepted, quote.in_stock) };
}

/** The scout's draft of the page, for the price and stock it reads there; its model calls are recorded as one session. */
async function modelQuote(
  platform: Pick<Platform, 'id' | 'name'>,
  retailer: DealRetailer,
  page: OfferPage,
  categorySlugs: readonly string[],
  deps: DealPriceCheckDeps,
): Promise<DealDraft | 'not_read'> {
  const log = deps.log ?? defaultLog;
  const now = deps.now ?? (() => new Date());
  const startedAt = now().getTime();
  const model = await (deps.model ?? ((platformId) => modelFor(DEAL_SCOUT_AGENT, platformId)))(platform.id);
  const tracker = new UsageTracker();
  let error: unknown = null;
  try {
    return await withDeadline(
      DEAL_DRAFT_TIMEOUT_MINUTES * MINUTE_MS,
      () => (deps.draft ?? draftDeal)(platform, retailer, page, categorySlugs, model, tracker),
      () => new Error(`the model did not read the page's price within ${DEAL_DRAFT_TIMEOUT_MINUTES} minutes`),
    );
  } catch (err) {
    error = err;
    if (isClaudeUsageHold(err)) throw err;
    log.warn('watched page price not read by the model', { platform_id: platform.id, page_url: page.url, ...errorLogFields(err) });
    return 'not_read';
  } finally {
    if (tracker.llmCalls > 0) {
      await insertFinishedSession({
        platform_id: platform.id,
        article_id: null,
        agent: DEAL_SCOUT_AGENT,
        model,
        status: error === null ? 'done' : 'failed',
        summary: 'read the price of a watched product page again',
        error: error === null ? null : errorText(error),
        kind: 'pipeline',
        attempt: 1,
        usage: tracker,
        elapsed_ms: now().getTime() - startedAt,
      }).catch((err: unknown) =>
        log.warn('deal price check session not recorded', { platform_id: platform.id, ...errorLogFields(err) }),
      );
    }
  }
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
