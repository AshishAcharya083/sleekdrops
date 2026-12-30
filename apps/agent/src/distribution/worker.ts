// Distribution worker — polls the queue, opens the readiness gate, and hands
// each item to whichever provider owns it.
//
// Same shape as pipeline/worker.ts and pipeline/scheduler.ts: an unref'd
// setInterval, one `tick` that does the work, and a per-platform settings flag
// (the `distribution_enabled` gate) that stops a platform's posting without a
// redeploy. What is different is what a tick is allowed to do -
// every item it touches ends in a public post, so nothing here retries
// forever, and nothing that fails writes what it was authenticating with.
import { config } from '../config.js';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger } from '../lib/log.js';
import { type JobSpan, withJobSpan } from '../lib/telemetry.js';
import { databaseErrorSummary } from '../lib/telemetryPrivacy.js';
import { isClaudeUsageHold } from '../llm/claudeUsage.js';
import { claudeHeldUntil, claudeUsageApplies, engineOf } from '../llm/index.js';
import { isReapTick } from '../pipeline/worker.js';
import { siteTargetFor } from '../platform/publishTarget.js';
import {
  getConnection,
  redactToken,
  resolveCredential,
  setConnectionStatus,
} from './channels.js';
import { purgeExpiredSignIns } from './metaSignIn.js';
import { getProvider, registeredProviders } from './providers.js';
import {
  articleUrl,
  channelPostTimes,
  claimNextItem,
  distributableArticle,
  expectedOpenGraph,
  holdItem,
  markFailed,
  markPosted,
  recoverStrandedItems,
  releaseItem,
  releaseItemForHold,
  rescheduleItem,
  retriesExhausted,
  retryDelaySeconds,
  startPostAttempt,
  startReadinessClock,
  type SiteTarget,
} from './queue.js';
import {
  checkReadiness,
  fetchPage,
  readinessWindowExpired,
  READINESS_RETRY_SECONDS,
  READINESS_WINDOW_SECONDS,
  type PageFetcher,
} from './readiness.js';
import { socialCopyModel } from './render/copy.js';
import { nextPostingSlot } from './schedule.js';
import { socialPostingFor } from './socialPosting.js';
import { loadPlatform } from '../platform/registry.js';
import {
  itemSpanAttributes,
  PermanentProviderError,
  ProviderHoldError,
  ProviderWaitError,
  type DistributionItem,
  type SocialProvider,
} from './types.js';

const log = createLogger('distribution');

/** How many items one tick will process, so a backlog cannot monopolise a poll. */
const MAX_ITEMS_PER_TICK = 5;

/**
 * What happened to one item.
 *
 * 'waiting' is the readiness gate still closed, or an unspent wait for a hold
 * or a network allowance; 'scheduled' an item put back for the next slot its
 * site's posting hours, daily limit and gap leave free; 'retry' a spent
 * attempt that has more, 'blocked' a connection that cannot post at all until
 * an operator acts, 'held' an item a provider's ladder parked for one.
 * Returned rather than only logged so the loop is testable without reading the
 * database back.
 */
export const ITEM_OUTCOMES = ['posted', 'waiting', 'scheduled', 'retry', 'failed', 'blocked', 'held'] as const;

export type ItemOutcome = (typeof ITEM_OUTCOMES)[number];

export function isItemOutcome(value: unknown): value is ItemOutcome {
  return typeof value === 'string' && (ITEM_OUTCOMES as readonly string[]).includes(value);
}

/** Everything the loop touches that a test needs to stand in for. */
export interface DistributionDeps {
  fetchPage?: PageFetcher;
  now?: () => Date;
  resolveProvider?: (name: string) => SocialProvider | null;
  availableProviders?: () => string[];
}

/**
 * When the Claude usage hold that keeps this platform's social copy from being
 * written ends, or null when the copy may be written: it runs on Claude, on
 * the subscription token, and the hold is on.
 */
async function copyHeldUntil(platformId: string): Promise<Date | null> {
  if (!(await claudeUsageApplies(platformId))) return null;
  if (engineOf(await socialCopyModel(platformId)) !== 'claude') return null;
  return claudeHeldUntil(platformId);
}

function holdMessage(until: Date): string {
  return `waiting for the Claude subscription's usage to reset: the social copy is written after ${until.toISOString()}`;
}

/**
 * When this item may go out under its site's setup as it stands now, against
 * what its channel has already posted. Read at every claim, so a changed
 * window reaches items already waiting, and a retry's backoff never lands it
 * outside the posting hours.
 */
async function postingSlot(item: DistributionItem, platformId: string, now: () => Date): Promise<Date> {
  const setting = await socialPostingFor(await loadPlatform(platformId));
  const taken = await channelPostTimes(item.channelConnectionId, { queued: false, exceptItemId: item.id });
  return nextPostingSlot(setting, taken, { now });
}

function secondsUntil(until: Date, now: Date): number {
  return Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
}

/**
 * Take one claimed item as far as it can go this pass, as the root span of a
 * trace of its own (`distribution.publish`) carrying the outcome. Only a post
 * that finally failed marks the span as an error; a throw marks it too and
 * propagates unchanged.
 */
export function processItem(item: DistributionItem, deps: DistributionDeps = {}): Promise<ItemOutcome> {
  return withJobSpan('distribution.publish', itemSpanAttributes(item), async (span) => {
    const outcome = await publishItem(item, deps, span);
    span.setAttributes({ outcome });
    return outcome;
  });
}

/**
 * Order matters: the credential is resolved before the gate, because a channel
 * with no usable token should stop consuming polls rather than spend five
 * minutes proving the site is up first.
 */
async function publishItem(item: DistributionItem, deps: DistributionDeps, span: JobSpan): Promise<ItemOutcome> {
  const now = deps.now ?? (() => new Date());
  const resolveProvider = deps.resolveProvider ?? getProvider;

  const provider = resolveProvider(item.provider);
  if (!provider) {
    // Only reachable if an adapter is unregistered between the claim filter
    // and here. Costs no attempt: the absence is ours, not the network's.
    await releaseItem(item.id, retryDelaySeconds(1), `no adapter registered for ${item.provider}`);
    return 'blocked';
  }

  const connection = await getConnection(item.channelConnectionId);
  if (!connection) {
    const message = 'the channel connection this item was queued for is gone';
    await markFailed(item.id, message);
    span.fail(message);
    return 'failed';
  }
  span.setAttributes({ platform_id: connection.platform_id });

  // Before anything is spent: an item outside its site's posting hours, or
  // over its daily limit or gap, waits for its slot without using an attempt.
  const slot = await postingSlot(item, connection.platform_id, now);
  if (slot.getTime() > now().getTime()) {
    await rescheduleItem(item.id, slot);
    span.setAttributes({ scheduled_at: slot.toISOString() });
    log.info('distribution item waits for its posting slot', {
      platform_id: connection.platform_id,
      queue_item_id: item.id,
      slug: item.slug,
      provider: item.provider,
      scheduled_at: slot.toISOString(),
    });
    return 'scheduled';
  }

  const accessToken = await resolveCredential(
    connection.platform_id,
    connection.token_ref,
    connection.provider,
  );
  if (!accessToken) {
    // The secret the connection names is configured nowhere. That is an
    // operator action, so the connection leaves the rotation and says why -
    // by reference, never by value.
    await setConnectionStatus(connection.id, 'needs_reauth');
    await releaseItem(
      item.id,
      retryDelaySeconds(1),
      `no credential found for ${connection.token_ref}; the connection needs re-authorising`,
    );
    return 'blocked';
  }

  // The page is looked for on the channel's own platform's site. A target that
  // is not configured is an operator fix, like the credential above.
  let target: SiteTarget;
  try {
    target = await siteTargetFor(connection.platform_id, item.slug);
  } catch (err) {
    await releaseItem(item.id, retryDelaySeconds(1), err instanceof Error ? err.message : String(err));
    return 'blocked';
  }

  // The copy is written on the first post attempt, by a model. While that
  // model is held for the Claude subscription's usage the item waits for the
  // reset, unspent and with its readiness clock not yet started, rather than
  // posting the fallback caption a broken engine would get.
  if (!item.payload?.renderedAt) {
    const until = await copyHeldUntil(connection.platform_id);
    if (until) {
      await releaseItemForHold(item.id, secondsUntil(until, now()), holdMessage(until), false);
      span.setAttributes({ claude_usage_hold_until: until.toISOString() });
      return 'waiting';
    }
  }

  // Checked against the article as it stands now, not the values saved when
  // the item was queued: an item can wait days for its slot, and a hero or
  // title changed in that time would otherwise hold the gate shut for good.
  const readinessStartedAt = await startReadinessClock(item.id);
  const article = await distributableArticle(item);
  const readiness = await checkReadiness(
    articleUrl(target, item.slug),
    article ? expectedOpenGraph(article, target) : item.payload.expected,
    deps.fetchPage ?? fetchPage,
  );
  if (!readiness.ready) {
    if (readinessWindowExpired(readinessStartedAt, now())) {
      const message = `readiness gate never opened within ${READINESS_WINDOW_SECONDS}s: ${readiness.reason}`;
      await markFailed(item.id, message);
      span.fail(message);
      log.warn('distribution item abandoned at the readiness gate', {
        queue_item_id: item.id,
        slug: item.slug,
        provider: item.provider,
        reason: readiness.reason,
      });
      return 'failed';
    }
    await releaseItem(item.id, READINESS_RETRY_SECONDS, `waiting for the site: ${readiness.reason}`);
    return 'waiting';
  }

  // Spent before the call, not after it: a worker that dies mid-post has
  // already paid for the attempt it made, so recovery cannot hand the same
  // item an unbounded supply of them.
  const attempts = await startPostAttempt(item.id);
  try {
    const receipt = await provider.post({
      accessToken,
      externalAccountId: connection.external_account_id,
      item,
    });
    // A degraded post still lands, but the panel has to be able to see that it
    // did so in a reduced form - so the note is never dropped for want of a
    // provider filling it in, and it goes through the same scrub as an error
    // does: it is written to the same column an operator reads.
    const note = receipt.degraded
      ? redactToken(receipt.note ?? 'posted in a reduced form', accessToken)
      : undefined;
    await markPosted(item.id, receipt.remotePostId, note, receipt.remoteUrl);
    log.info('distributed', {
      queue_item_id: item.id,
      slug: item.slug,
      provider: item.provider,
      placement: item.placement,
      remote_post_id: receipt.remotePostId,
      degraded: receipt.degraded ?? false,
    });
    return 'posted';
  } catch (err) {
    if (isClaudeUsageHold(err)) {
      // The copy call met the hold before anything was posted: the attempt is
      // handed back and the item is due again when the hold ends.
      await releaseItemForHold(item.id, secondsUntil(err.until, now()), holdMessage(err.until), true);
      span.setAttributes({ claude_usage_hold_until: err.until.toISOString() });
      log.warn('distribution item waiting: claude usage hold', {
        queue_item_id: item.id,
        slug: item.slug,
        provider: item.provider,
        hold_until: err.until.toISOString(),
      });
      return 'waiting';
    }
    const message = redactToken(err instanceof Error ? err.message : String(err), accessToken);
    if (err instanceof ProviderWaitError) {
      // The network has no allowance left and nothing was sent: the attempt is
      // handed back, so waiting out a slow refill never runs out of retries.
      await releaseItemForHold(item.id, err.retryAfterSeconds, message, true);
      log.warn('distribution item waiting for the network allowance', {
        queue_item_id: item.id,
        slug: item.slug,
        provider: item.provider,
        retry_in_seconds: err.retryAfterSeconds,
        reason: message,
      });
      return 'waiting';
    }
    if (err instanceof ProviderHoldError) {
      // Not a failure: the provider is telling us this item must not go out as
      // it stands and that no retry changes that. It waits in the panel.
      await holdItem(item.id, message, err.reason);
      log.warn('distribution item held', {
        queue_item_id: item.id,
        slug: item.slug,
        provider: item.provider,
        hold_reason: err.reason,
        reason: message,
      });
      return 'held';
    }
    const permanent = err instanceof PermanentProviderError;
    if (permanent || retriesExhausted(attempts)) {
      const failure = permanent ? message : `${message} (${attempts} attempt(s), giving up)`;
      await markFailed(item.id, failure);
      // markPosted runs inside the try too, and a Postgres error's text can echo a bound value.
      span.fail(databaseErrorSummary(err) ?? failure);
      log.error('distribution failed', {
        queue_item_id: item.id,
        slug: item.slug,
        provider: item.provider,
        attempts,
        permanent,
        error: message,
      });
      return 'failed';
    }
    const delay = retryDelaySeconds(attempts);
    await releaseItem(item.id, delay, message);
    log.warn('distribution attempt failed, retrying', {
      queue_item_id: item.id,
      slug: item.slug,
      provider: item.provider,
      attempts,
      retry_in_seconds: delay,
      error: message,
    });
    return 'retry';
  }
}

let ticks = 0;
let stopped = false;

/** One poll: recover what a dead worker left, then drain what is due. */
export async function distributionTick(deps: DistributionDeps = {}): Promise<ItemOutcome[]> {
  if (stopped) return [];
  ticks += 1;
  // Regardless of any platform's gate, exactly as the pipeline worker reaps
  // before it checks anything: an item stranded in 'posting' stays invisible
  // for as long as nobody looks, whether or not its platform is currently
  // allowed to take new work. The gate itself is applied per item, by the claim.
  if (isReapTick(ticks)) {
    await recoverStrandedItems();
    // A sign-in nobody finished still holds tokens; none outlives its expiry.
    await purgeExpiredSignIns();
  }

  const providers = (deps.availableProviders ?? registeredProviders)();
  if (providers.length === 0) return [];

  const outcomes: ItemOutcome[] = [];
  for (let n = 0; n < MAX_ITEMS_PER_TICK && !stopped; n++) {
    const item = await claimNextItem(providers);
    if (!item) break;
    outcomes.push(await processItem(item, deps));
  }
  return outcomes;
}

export function startDistributionWorker(): void {
  // One tick at a time. A tick can spend a readiness fetch on every item it
  // claims, so it can easily outlive the poll interval, and a second tick
  // entering behind it would only queue more of the same waiting.
  let ticking = false;
  const interval = setInterval(() => {
    if (ticking) return;
    ticking = true;
    void distributionTick()
      .catch((err: unknown) =>
        log.error('distribution tick failed', { operation: 'distribution_tick', outcome: 'failed', ...errorLogFields(err) }),
      )
      .finally(() => {
        ticking = false;
      });
  }, config.distribution.pollMs);
  interval.unref();
  log.info('distribution worker started', {
    poll_ms: config.distribution.pollMs,
    readiness_window_seconds: READINESS_WINDOW_SECONDS,
  });
}

export function stopDistributionWorker(): void {
  stopped = true;
}
