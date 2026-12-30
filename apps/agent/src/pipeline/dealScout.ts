// The deal scout: while a deals site has automatic deals on, it searches the
// site's allowed retailers during the site's day for products on sale, reads
// each product page, has the model draft its deal and publishes the deals that
// pass every check, until the day's new live deals reach the daily target. No
// person approves a deal: dealGoLiveProblems decides, and a refused candidate
// is logged with the checks it failed.
//
// One agent copy at a time scouts a platform, under a lease. The scout never
// asks for a rebuild: the deal rebuild tick (dealRebuild.ts) picks up what it
// wrote.
import {
  DEAL_DRAFT_TIMEOUT_MINUTES,
  DEAL_SCOUT_AGENT,
  type DealCandidate,
  type DealDraft,
  draftDeal,
  findDealCandidates,
} from '../agents/dealScout.js';
import {
  acceptedPrice,
  backedWasPrice,
  type DealCheck,
  dealGoLiveProblems,
  PRICE_HISTORY_CHECKS,
  type PriceRead,
  REPEAT_WINDOW_DAYS,
  repeatsEarlierDeal,
  saleEndOf,
  sellsNow,
  UNDATED_DEAL_DAYS,
} from '../content/dealChecks.js';
import { hourIn, slugify, todayIn } from '../content/contract.js';
import {
  DealGoSlugTakenError,
  type DealRow,
  dealsSettings,
  type EarlierDeal,
  earlierDealsOn,
  newLiveDealsToday,
  pagesScoutedWithin,
  publishDeal,
  priceChecksFor,
  recordPageScouted,
  recordPriceCheck,
  watchProductPage,
} from '../db/deals.js';
import { lockAdvisoryXact, withTransaction } from '../db/pool.js';
import { insertFinishedSession } from '../db/sessions.js';
import { withDeadline } from '../lib/deadline.js';
import { contentDigest } from '../lib/digest.js';
import { errorLogFields, errorText } from '../lib/errorText.js';
import { createLogger, type Logger } from '../lib/log.js';
import { AGENT_EVENTS, type AgentEvent, trackAgentEvent } from '../lib/productEvents.js';
import { MINUTE_MS } from '../lib/timeUnits.js';
import { handBackForUsageHold, isClaudeUsageHold } from '../llm/claudeUsage.js';
import { UsageTracker, waitsForUsageHold } from '../llm/index.js';
import { type DealSources, dealSourcesFor } from '../platform/dealSources.js';
import { listPlatforms } from '../platform/registry.js';
import { type Edition, offersDeals, type Platform } from '../platform/types.js';
import { type RetailerPageReader, retailerPages } from '../tools/retailerPages.js';
import type { OfferPage } from '../tools/webpage.js';
import { webSearch, type SearchHit } from '../tools/webSearch.js';
import { DEAL_SCOUT_LEASE_SECONDS, platformRunLease, startLeaseHeartbeat } from './lease.js';
import { modelFor } from './runner.js';
import { claimIdentity } from './worker.js';

/** How often the scout's tick looks at every deals site. */
export const DEAL_SCOUT_INTERVAL_MINUTES = 15;

/** The least time between the starts of two scout runs of one platform, across every agent copy: each run searches every retailer. */
export const DEAL_SCOUT_EVERY_MINUTES = 60;

/** The first and last hour of the site's day (in its home edition's zone) the scout runs in. */
export const DEAL_SCOUT_FIRST_HOUR = 7;
export const DEAL_SCOUT_LAST_HOUR = 21;

/** The most product pages one run reads: each costs a model call. */
const MAX_PAGES_PER_RUN = 12;

/**
 * How long the scout passes a page by after it last looked at it, whatever
 * came of that, so the pages it refused or could not read do not take every
 * run's reads from the candidates after them, even once the price checker
 * stops watching them. The price checker reads a page still watched
 * meanwhile, so a drop that would make a deal is still seen.
 */
export const RESCOUT_AFTER_HOURS = 24;

const defaultLog = createLogger('deal-scout');

const scoutLease = platformRunLease('deal_scout_leases');

const sendEvent = (event: AgentEvent): void => void trackAgentEvent(event);

/** What one look at a platform came to. */
export const DEAL_SCOUT_OUTCOMES = ['off', 'night', 'target_met', 'held', 'busy', 'ran'] as const;
export type DealScoutOutcome = (typeof DEAL_SCOUT_OUTCOMES)[number];

export function isDealScoutOutcome(value: unknown): value is DealScoutOutcome {
  return DEAL_SCOUT_OUTCOMES.some((outcome) => outcome === value);
}

export interface DealScoutDeps {
  now?: () => Date;
  log?: Logger;
  trackEvent?: (event: AgentEvent) => void;
  /** Every platform; the tick visits those that offer deals. */
  platforms?: () => Promise<Platform[]>;
  search?: (query: string, maxResults: number) => Promise<SearchHit[]>;
  pages?: RetailerPageReader;
  draft?: typeof draftDeal;
  model?: (platformId: string) => Promise<string>;
  /** Whether work on the model has to wait for the Claude usage hold. */
  heldForUsage?: (platformId: string, model: string) => Promise<boolean>;
  claimedBy?: () => string;
}

/** What publishing one candidate came to. */
type CandidateOutcome =
  | { kind: 'published'; deal: DealRow }
  | { kind: 'refused'; checks: DealCheck[] }
  | { kind: 'skipped'; reason: string }
  | { kind: 'target_met' };

/** One pass over every platform that offers deals. Never rejects: each failure is one error line. */
export async function dealScoutTick(deps: DealScoutDeps = {}): Promise<void> {
  const log = deps.log ?? defaultLog;
  try {
    const platforms = (await (deps.platforms ?? listPlatforms)()).filter((platform) => offersDeals(platform.monetisation));
    await Promise.all(
      platforms.map((platform) =>
        scoutDeals(platform, deps).catch((err: unknown) =>
          log.error('deal scout failed', { platform_id: platform.id, ...errorLogFields(err) }),
        ),
      ),
    );
  } catch (err) {
    log.error('deal scout tick failed', { ...errorLogFields(err) });
  }
}

/** Scout one platform's deals when it is due, and say what that came to. */
export async function scoutDeals(platform: Platform, deps: DealScoutDeps = {}): Promise<DealScoutOutcome> {
  const now = deps.now ?? (() => new Date());
  const settings = await dealsSettings(platform);
  const sources = dealSourcesFor(platform.id);
  const [home] = platform.editions;
  if (!settings.enabled || settings.dailyTarget <= 0 || sources === null || !home) return 'off';
  const hour = hourIn(home.timeZone, now());
  if (hour < DEAL_SCOUT_FIRST_HOUR || hour > DEAL_SCOUT_LAST_HOUR) return 'night';
  if ((await newLiveDealsToday(platform.id, home.timeZone)) >= settings.dailyTarget) return 'target_met';

  const model = await (deps.model ?? ((platformId) => modelFor(DEAL_SCOUT_AGENT, platformId)))(platform.id);
  if (await (deps.heldForUsage ?? waitsForUsageHold)(platform.id, model)) return 'held';

  const claimedBy = (deps.claimedBy ?? claimIdentity)();
  const claimed = await scoutLease.claim(platform.id, claimedBy, {
    leaseSeconds: DEAL_SCOUT_LEASE_SECONDS,
    everyMinutes: DEAL_SCOUT_EVERY_MINUTES,
  });
  if (!claimed) return 'busy';
  (deps.log ?? defaultLog).info('deal scout claimed', { platform_id: platform.id, claimed_by: claimedBy });
  const run = new ScoutRun(platform, home, sources, settings.dailyTarget, model, claimedBy, deps);
  return run.go();
}

/** One claimed scout run of one platform. */
class ScoutRun {
  private readonly log: Logger;
  private readonly now: () => Date;
  private readonly tracker = new UsageTracker();
  private readonly startedAt: number;
  private leaseLost = false;
  private published = 0;
  private refused = 0;
  private pagesRead = 0;

  constructor(
    private readonly platform: Platform,
    private readonly home: Edition,
    private readonly sources: DealSources,
    private readonly dailyTarget: number,
    private readonly model: string,
    private readonly claimedBy: string,
    private readonly deps: DealScoutDeps,
  ) {
    this.log = deps.log ?? defaultLog;
    this.now = deps.now ?? (() => new Date());
    this.startedAt = this.now().getTime();
  }

  private get fields() {
    return { platform_id: this.platform.id, claimed_by: this.claimedBy };
  }

  async go(): Promise<DealScoutOutcome> {
    const stopHeartbeat = startLeaseHeartbeat(
      () => scoutLease.renew(this.platform.id, this.claimedBy, DEAL_SCOUT_LEASE_SECONDS),
      this.fields,
      {
        onLost: () => {
          this.leaseLost = true;
          this.log.warn('deal scout lease lost', this.fields);
        },
        onError: (err) => this.log.warn('deal scout lease renewal failed', { ...this.fields, ...errorLogFields(err) }),
      },
    );
    let outcome: DealScoutOutcome = 'ran';
    let error: unknown = null;
    let released = false;
    const release = async (): Promise<void> => {
      released = true;
      await scoutLease.release(this.platform.id, this.claimedBy);
    };
    const handBack = async (): Promise<void> => {
      released = true;
      await scoutLease.handBack(this.platform.id, this.claimedBy, DEAL_SCOUT_EVERY_MINUTES);
    };
    try {
      const search = this.deps.search ?? ((query: string, maxResults: number) => webSearch(query, maxResults));
      const { candidates, failedSearches } = await findDealCandidates(this.sources, search);
      const rested = await pagesScoutedWithin(
        this.platform.id,
        candidates.map((candidate) => candidate.productUrl),
        RESCOUT_AFTER_HOURS,
      );
      for (const candidate of candidates.filter((each) => !rested.has(each.productUrl))) {
        if (this.leaseLost || this.pagesRead >= MAX_PAGES_PER_RUN) break;
        const result = await this.consider(candidate);
        if (result?.kind === 'target_met') break;
      }
      this.log.info('deal scout run finished', {
        ...this.fields,
        candidates: candidates.length,
        recently_scouted: rested.size,
        failed_searches: failedSearches,
        pages_read: this.pagesRead,
        deals_published: this.published,
        deals_refused: this.refused,
        duration_ms: this.now().getTime() - this.startedAt,
      });
    } catch (err) {
      error = err;
      if (!isClaudeUsageHold(err)) throw err;
      outcome = 'held';
      // The run is over unspent; the first tick after the hold starts the next one.
      await handBackForUsageHold(err, { release: handBack, log: this.log, fields: this.fields });
    } finally {
      stopHeartbeat();
      if (!released) await release();
      await this.recordSession(error);
    }
    return outcome;
  }

  /** Read, draft, check and publish one candidate page. Null when the run moves on to the next. */
  private async consider(candidate: DealCandidate): Promise<CandidateOutcome | null> {
    const { productUrl, retailer } = candidate;
    const fields = { ...this.fields, retailer_id: retailer.id, page_url: productUrl };
    // Checked again under the publish lock; here it saves the read and the model call.
    if ((await newLiveDealsToday(this.platform.id, this.home.timeZone)) >= this.dailyTarget) return { kind: 'target_met' };
    const earlierDeals = await earlierDealsOn(this.platform.id, productUrl, REPEAT_WINDOW_DAYS);
    if (earlierDeals.some((earlier) => earlier.is_live)) return null;
    await watchProductPage(this.platform.id, { page_url: productUrl, retailer: retailer.name });
    await recordPageScouted(this.platform.id, productUrl, RESCOUT_AFTER_HOURS);
    if (await this.repeatsAtLastCheckedPrice(productUrl, earlierDeals)) {
      this.log.info('deal candidate repeats a recent deal at its last checked price', fields);
      return null;
    }

    this.pagesRead += 1;
    const read = await (this.deps.pages ?? retailerPages).read(retailer, productUrl);
    if (read.kind !== 'read') {
      this.log.info('deal candidate not read', {
        ...fields,
        read: read.kind,
        ...(read.kind === 'failed' ? errorLogFields(read.error) : read.kind === 'refused' ? { why: read.why } : {}),
      });
      return null;
    }
    const draft = await this.draft(candidate, read.page);
    if (draft === null) return null;
    if (!draft.is_product) {
      this.log.info('deal candidate is not a product page', fields);
      return null;
    }
    let outcome: CandidateOutcome;
    try {
      outcome = await this.publish(candidate, read.page, draft);
    } catch (err) {
      if (!(err instanceof DealGoSlugTakenError)) throw err;
      this.log.warn('deal not published: its /go/ slug is taken', { ...fields, go_slug: err.goSlug });
      return null;
    }
    this.report(outcome, fields);
    return outcome;
  }

  /**
   * Whether a deal at the price our checks last recorded on the page would
   * repeat one of its recent deals. The page is watched, so the price checker
   * records a drop that would make a new deal before the scout spends a read
   * and a model call on it.
   */
  private async repeatsAtLastCheckedPrice(productUrl: string, earlierDeals: readonly EarlierDeal[]): Promise<boolean> {
    if (earlierDeals.length === 0) return false;
    const [lastCheck] = await priceChecksFor(this.platform.id, productUrl, 1);
    return lastCheck !== undefined && repeatsEarlierDeal(earlierDeals, lastCheck.price_cents, this.now());
  }

  /** The model's draft of the page's deal; null, logged, when it could not give one in time. */
  private async draft(candidate: DealCandidate, page: OfferPage): Promise<DealDraft | null> {
    const draft = this.deps.draft ?? draftDeal;
    try {
      return await withDeadline(
        DEAL_DRAFT_TIMEOUT_MINUTES * MINUTE_MS,
        () =>
          draft(this.platform, candidate.retailer, page, this.sources.categorySlugs, this.model, this.tracker),
        () => new Error(`the deal scout did not draft the deal within ${DEAL_DRAFT_TIMEOUT_MINUTES} minutes`),
      );
    } catch (err) {
      if (isClaudeUsageHold(err)) throw err;
      this.log.warn('deal draft failed', {
        ...this.fields,
        retailer_id: candidate.retailer.id,
        page_url: candidate.productUrl,
        ...errorLogFields(err),
      });
      return null;
    }
  }

  /** Prove the page's price, run the checks and, when they pass, publish the deal with its /go/ link. */
  private async publish(candidate: DealCandidate, page: OfferPage, draft: DealDraft): Promise<CandidateOutcome> {
    const { productUrl, retailer } = candidate;
    const timeZone = this.home.timeZone;
    const accepted = acceptedPrice(page, draft.price_text);
    if (accepted === null) return { kind: 'refused', checks: ['price'] };
    const read: PriceRead = {
      pageUrl: page.url,
      priceCents: accepted.priceCents,
      currency: accepted.currency,
      inStock: sellsNow(accepted, draft.in_stock),
      saleEndsAt: saleEndOf(accepted.offer?.priceValidUntil ?? null, timeZone),
      readAt: new Date(page.readAt),
    };
    await recordPriceCheck(this.platform.id, {
      page_url: productUrl,
      price_cents: read.priceCents,
      currency: read.currency,
      in_stock: read.inStock,
      stated_was_cents: accepted.offer?.statedWasCents ?? null,
    });
    const wasPrice = backedWasPrice(await priceChecksFor(this.platform.id, productUrl, PRICE_HISTORY_CHECKS), read.priceCents, timeZone);

    return withTransaction(async (client): Promise<CandidateOutcome> => {
      await lockAdvisoryXact(client, 'deal-publish', this.platform.id);
      if ((await newLiveDealsToday(this.platform.id, timeZone, client)) >= this.dailyTarget) return { kind: 'target_met' };
      const now = this.now();
      const checks = dealGoLiveProblems(
        {
          productUrl,
          categorySlug: draft.category,
          read,
          newDeal: {
            description: draft.description,
            pageText: page.text,
            earlierDeals: await earlierDealsOn(this.platform.id, productUrl, REPEAT_WINDOW_DAYS, client),
          },
        },
        { sources: this.sources, timeZone, now },
      );
      if (checks.length > 0) return { kind: 'refused', checks };
      const slug = dealSlug(draft.title, productUrl, read.priceCents, todayIn(timeZone, now));
      const deal = await publishDeal(
        this.platform.id,
        {
          slug,
          title: draft.title,
          description: draft.description,
          brand: draft.brand,
          brand_mark: brandMark(draft.brand),
          retailer: retailer.name,
          category_slug: draft.category,
          product_url: productUrl,
          go_slug: `deal-${slug}`,
          price_now_cents: read.priceCents,
          was_price_cents: wasPrice?.was_price_cents ?? null,
          was_price_from: wasPrice?.was_price_from ?? null,
          was_price_to: wasPrice?.was_price_to ?? null,
          checked_url: page.url,
          ends: read.saleEndsAt ? { at: read.saleEndsAt } : { afterDays: UNDATED_DEAL_DAYS },
          featured: false,
        },
        timeZone,
        client,
      );
      return deal ? { kind: 'published', deal } : { kind: 'refused', checks: ['repeat'] };
    });
  }

  /** One log line and one product event for a candidate that was published or refused. */
  private report(outcome: CandidateOutcome, fields: Record<string, unknown> & { retailer_id: string }): void {
    const trackEvent = this.deps.trackEvent ?? sendEvent;
    if (outcome.kind === 'published') {
      this.published += 1;
      const { deal } = outcome;
      this.log.info('deal published', { ...fields, deal_id: deal.id, slug: deal.slug, go_slug: deal.go_slug });
      trackEvent({
        name: AGENT_EVENTS.dealPublished,
        distinctId: this.platform.id,
        properties: {
          platform_id: this.platform.id,
          deal_id: deal.id,
          retailer_id: fields.retailer_id,
          category_slug: deal.category_slug,
          has_was_price: deal.was_price_cents !== null,
        },
      });
    }
    if (outcome.kind === 'refused') {
      this.refused += 1;
      const [check] = outcome.checks;
      this.log.info('deal refused', { ...fields, failed_checks: outcome.checks });
      trackEvent({
        name: AGENT_EVENTS.dealRefused,
        distinctId: this.platform.id,
        properties: {
          platform_id: this.platform.id,
          retailer_id: fields.retailer_id,
          check,
          failed_checks: outcome.checks,
        },
      });
    }
  }

  /** The run's model calls, recorded as one finished session; nothing when it made none. */
  private async recordSession(error: unknown): Promise<void> {
    if (this.tracker.llmCalls === 0) return;
    await insertFinishedSession({
      platform_id: this.platform.id,
      article_id: null,
      agent: DEAL_SCOUT_AGENT,
      model: this.model,
      status: error === null ? 'done' : 'failed',
      summary: `read ${this.pagesRead} product pages: published ${this.published} deals, refused ${this.refused}`,
      error: error === null ? null : errorText(error),
      kind: 'pipeline',
      attempt: 1,
      usage: this.tracker,
      elapsed_ms: this.now().getTime() - this.startedAt,
    }).catch((err: unknown) => this.log.warn('deal scout session not recorded', { ...this.fields, ...errorLogFields(err) }));
  }
}

/** How much of its digest a deal's slug ends with. */
const DEAL_SLUG_DIGEST_CHARS = 8;

/**
 * A deal's slug: its title, then a short digest of its page, price and the
 * site's day it went live, so a deal of the same page and price on a later
 * day - no repeat once the earlier one is old enough - has a slug of its own.
 */
export function dealSlug(title: string, productUrl: string, priceCents: number, day: string): string {
  const digest = contentDigest([productUrl, priceCents, day], DEAL_SLUG_DIGEST_CHARS);
  const words = slugify(title).slice(0, 60).replace(/-+$/, '');
  return words ? `${words}-${digest}` : digest;
}

/** The one or two characters of a brand's logo tile: the first letters of its first two words. */
export function brandMark(brand: string): string {
  const initials = (brand.match(/[A-Za-z0-9]+/g) ?? []).slice(0, 2).map((word) => word[0].toUpperCase());
  return initials.join('') || '?';
}
