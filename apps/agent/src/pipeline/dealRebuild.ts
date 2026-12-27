// Keeps each deals site's static build in step with its live deals. Every
// tick ends the deals that have lapsed, fingerprints what the build would show
// and starts the site's rebuild when that changed, or when the deals have been
// re-checked well after the check times the last build shows - at most once
// per platform every DEAL_REBUILD_COALESCE_MINUTES.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type DealRow, endLapsedDeals, listLiveDeals } from '../db/deals.js';
import { getSetting, lockAdvisoryXact, setSetting, withTransaction } from '../db/pool.js';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger, type Logger } from '../lib/log.js';
import { AGENT_EVENTS, type AgentEvent, type DealRebuildReason, trackAgentEvent } from '../lib/productEvents.js';
import { HOUR_MS, MINUTE_MS } from '../lib/timeUnits.js';
import { publishTargetFor } from '../platform/publishTarget.js';
import { listPlatforms } from '../platform/registry.js';
import { offersDeals, type Platform } from '../platform/types.js';
import { dispatchContentUpdated } from '../tools/github.js';

export const DEAL_REBUILD_INTERVAL_MINUTES = 10;

/** The least time between two rebuilds of one platform, however often its deals change. */
export const DEAL_REBUILD_COALESCE_MINUTES = 30;

/**
 * How much newer a live deal's latest check must be than the one the build
 * shows before the build is refreshed for it. Well inside the 24 hours after
 * which the site hides a deal as stale.
 */
export const CHECK_REFRESH_HOURS = 12;

/** The per-platform setting holding what the last dispatched rebuild covered. */
export const DEAL_REBUILD_SETTING = 'deal_rebuild';

const dealRebuildCoverageSchema = z.object({
  fingerprint: z.string(),
  /** Each covered deal's id and the price check time the build shows for it. */
  checked_at: z.record(z.string(), z.string().datetime()),
  dispatched_at: z.string().datetime().nullable(),
});

export type DealRebuildCoverage = z.infer<typeof dealRebuildCoverageSchema>;

/** The fields of a live deal the build shows and this module reads. */
export type FingerprintedDeal = Pick<
  DealRow,
  'id' | 'price_now_cents' | 'was_price_cents' | 'expires_at' | 'price_checked_at'
>;

export type RebuildDecision =
  | { kind: 'current' }
  | { kind: 'held'; reason: DealRebuildReason }
  | { kind: 'due'; reason: DealRebuildReason };

export type DealRebuildOutcome = 'current' | 'held' | 'dispatched' | 'dispatch_failed';

/** What one platform's check came to, before the transaction it ran in ended. */
type CheckedRebuild =
  | { outcome: 'current' }
  | { outcome: Exclude<DealRebuildOutcome, 'current'>; reason: DealRebuildReason; liveDeals: number };

export interface DealRebuildDeps {
  now?: () => Date;
  /** Starts the platform's site rebuild; rejects when it could not be started. */
  dispatch?: (platformId: string) => Promise<void>;
  trackEvent?: (event: AgentEvent) => void;
  log?: Logger;
  /** Every platform; the tick visits those that offer deals. */
  platforms?: () => Promise<Platform[]>;
}

const defaultLog = createLogger('deal-rebuild');

const sendEvent = (event: AgentEvent): void => void trackAgentEvent(event);

async function dispatchRebuild(platformId: string): Promise<void> {
  await dispatchContentUpdated(await publishTargetFor(platformId));
}

/**
 * One pass over every platform that offers deals, side by side. Never
 * rejects: each platform's failure is one error line, and the next tick tries
 * again.
 */
export async function dealRebuildTick(deps: DealRebuildDeps = {}): Promise<void> {
  const log = deps.log ?? defaultLog;
  try {
    const platforms = (await (deps.platforms ?? listPlatforms)()).filter((platform) =>
      offersDeals(platform.monetisation),
    );
    await Promise.all(
      platforms.map((platform) =>
        rebuildForDeals(platform, deps).catch((err: unknown) =>
          log.error('deal rebuild check failed', { platform_id: platform.id, ...errorLogFields(err) }),
        ),
      ),
    );
  } catch (err) {
    log.error('deal rebuild tick failed', { ...errorLogFields(err) });
  }
}

/**
 * End the platform's lapsed deals and start its rebuild when one is due. The
 * advisory lock is held through the dispatch, so a second agent copy waits and
 * then sees the coverage the first one recorded.
 */
export async function rebuildForDeals(platform: Platform, deps: DealRebuildDeps = {}): Promise<DealRebuildOutcome> {
  const log = deps.log ?? defaultLog;
  const now = deps.now ?? (() => new Date());
  const dispatch = deps.dispatch ?? dispatchRebuild;

  const checked = await withTransaction(async (client): Promise<CheckedRebuild> => {
    await lockAdvisoryXact(client, 'deal-rebuild', platform.id);
    const ended = await endLapsedDeals(platform.id, client);
    if (ended.length > 0) log.info('lapsed deals ended', { platform_id: platform.id, deals_ended: ended.length });
    const deals = await listLiveDeals(platform.id, client);
    const decision = rebuildDecision(await dealRebuildCoverage(platform.id), deals, now());
    if (decision.kind === 'current') return { outcome: 'current' };
    const checkedRebuild = (outcome: Exclude<DealRebuildOutcome, 'current'>): CheckedRebuild => ({
      outcome,
      reason: decision.reason,
      liveDeals: deals.length,
    });
    if (decision.kind === 'held') return checkedRebuild('held');

    try {
      await dispatch(platform.id);
    } catch (err) {
      log.error('deal rebuild dispatch failed', {
        platform_id: platform.id,
        reason: decision.reason,
        ...errorLogFields(err),
      });
      return checkedRebuild('dispatch_failed');
    }
    await setSetting(platform.id, DEAL_REBUILD_SETTING, coverageOf(deals, now()));
    return checkedRebuild('dispatched');
  });

  if (checked.outcome === 'held') {
    log.debug('deal rebuild held', { platform_id: platform.id, reason: checked.reason });
  }
  if (checked.outcome === 'dispatched') {
    log.info('deal rebuild dispatched', {
      platform_id: platform.id,
      reason: checked.reason,
      live_deals: checked.liveDeals,
    });
    (deps.trackEvent ?? sendEvent)({
      name: AGENT_EVENTS.dealRebuildDispatched,
      distinctId: platform.id,
      properties: { platform_id: platform.id, reason: checked.reason },
    });
  }
  return checked.outcome;
}

/** What the platform's last dispatched rebuild covered; an empty build when none was, or the stored value is unreadable. */
export async function dealRebuildCoverage(platformId: string): Promise<DealRebuildCoverage> {
  const parsed = dealRebuildCoverageSchema.safeParse(await getSetting<unknown>(platformId, DEAL_REBUILD_SETTING, null));
  return parsed.success ? parsed.data : { fingerprint: dealFingerprint([]), checked_at: {}, dispatched_at: null };
}

/**
 * Whether the platform's site needs a rebuild for its live deals, and why: a
 * deal that is new to the build, gone from it, or shown with another price,
 * was-price or expiry, or one re-checked over CHECK_REFRESH_HOURS after the
 * check time the build shows. Held while the last rebuild is under
 * DEAL_REBUILD_COALESCE_MINUTES old.
 */
export function rebuildDecision(
  coverage: DealRebuildCoverage,
  deals: readonly FingerprintedDeal[],
  now: Date,
): RebuildDecision {
  const reason = rebuildReason(coverage, deals);
  if (reason === null) return { kind: 'current' };
  const dispatchedAt = coverage.dispatched_at === null ? null : new Date(coverage.dispatched_at);
  const coalescing =
    dispatchedAt !== null && now.getTime() - dispatchedAt.getTime() < DEAL_REBUILD_COALESCE_MINUTES * MINUTE_MS;
  return { kind: coalescing ? 'held' : 'due', reason };
}

function rebuildReason(coverage: DealRebuildCoverage, deals: readonly FingerprintedDeal[]): DealRebuildReason | null {
  const live = new Set(deals.map((deal) => deal.id));
  if (deals.some((deal) => coverage.checked_at[deal.id] === undefined)) return 'added';
  if (Object.keys(coverage.checked_at).some((id) => !live.has(id))) return 'removed';
  if (dealFingerprint(deals) !== coverage.fingerprint) return 'repriced';
  const refreshed = deals.some(
    (deal) =>
      deal.price_checked_at.getTime() - new Date(coverage.checked_at[deal.id]).getTime() >
      CHECK_REFRESH_HOURS * HOUR_MS,
  );
  return refreshed ? 'check_refresh' : null;
}

/** A digest of what the build shows of each live deal: its id, price, backed was-price and expiry, in any order. */
export function dealFingerprint(deals: readonly FingerprintedDeal[]): string {
  const shown = deals
    .map((deal) => [deal.id, deal.price_now_cents, deal.was_price_cents, deal.expires_at?.toISOString() ?? null])
    .sort(([a], [b]) => String(a).localeCompare(String(b)));
  return createHash('sha256').update(JSON.stringify(shown)).digest('hex');
}

function coverageOf(deals: readonly FingerprintedDeal[], dispatchedAt: Date): DealRebuildCoverage {
  return {
    fingerprint: dealFingerprint(deals),
    checked_at: Object.fromEntries(deals.map((deal) => [deal.id, deal.price_checked_at.toISOString()])),
    dispatched_at: dispatchedAt.toISOString(),
  };
}
