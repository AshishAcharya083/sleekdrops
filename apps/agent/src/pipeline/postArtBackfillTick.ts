// The post art backfill tick: on every site whose posts get drawn art, the
// published posts that have no picture get theirs a few at a time
// (backfillPostArt), and the site is rebuilt when any was stored, so the new
// art reaches its pages.
//
// One agent copy at a time draws for a platform, under a lease, and a run
// starts at most every POST_ART_BACKFILL_EVERY_MINUTES across every copy. A
// paused platform is passed over. The Claude usage hold hands the run back
// unspent, and the posts not yet drawn wait for the first tick after it.
import { usesArtDirector } from '../agents/artDirector.js';
import { insertFinishedSession } from '../db/sessions.js';
import { errorLogFields, errorText } from '../lib/errorText.js';
import { createLogger, type Logger } from '../lib/log.js';
import { handBackForUsageHold, isClaudeUsageHold } from '../llm/claudeUsage.js';
import { UsageTracker, waitsForUsageHold } from '../llm/index.js';
import { publishTargetFor } from '../platform/publishTarget.js';
import type { Platform } from '../platform/types.js';
import { setPostHero } from '../tools/contentStore.js';
import { dispatchContentUpdated } from '../tools/github.js';
import { LeaseLostError, platformRunLease, POST_ART_BACKFILL_LEASE_SECONDS, startLeaseHeartbeat } from './lease.js';
import { forEachActivePlatform } from './platforms.js';
import { backfillPostArt, type PostArtBackfillDeps } from './postArtBackfill.js';
import { modelFor, STAGE_AGENT } from './runner.js';
import { claimIdentity } from './worker.js';

/** How often the tick looks at every site that gets drawn art. */
export const POST_ART_BACKFILL_INTERVAL_MINUTES = 10;

/** The least time between the starts of two runs for one platform, across every agent copy: each run may rebuild the site. */
export const POST_ART_BACKFILL_EVERY_MINUTES = 30;

/** How many posts one run draws for. */
export const POST_ART_BACKFILL_POSTS = 3;

const defaultLog = createLogger('post-art-backfill');

const lease = platformRunLease('post_art_backfill_leases');

/** What one look at a platform came to. */
export const POST_ART_BACKFILL_OUTCOMES = ['held', 'busy', 'ran'] as const;
export type PostArtBackfillOutcome = (typeof POST_ART_BACKFILL_OUTCOMES)[number];

export function isPostArtBackfillOutcome(value: unknown): value is PostArtBackfillOutcome {
  return POST_ART_BACKFILL_OUTCOMES.some((outcome) => outcome === value);
}

/** What one look at a platform came to, and whether its site was asked to rebuild. */
export interface PostArtBackfillRun {
  outcome: PostArtBackfillOutcome;
  /** How many posts were given their art. */
  stored: number;
  /** Whether the site's rebuild was dispatched: null when none was owed. */
  rebuild: { dispatched: boolean; dispatch_error: string | null } | null;
}

export interface PostArtBackfillTickDeps {
  log?: Logger;
  now?: () => Date;
  /** Every platform; the tick visits those that get drawn art. Active platforms unless given. */
  platforms?: () => Promise<Platform[]>;
  /** The image agent's model for a platform: the one the art director asks. */
  model?: (platformId: string) => Promise<string>;
  /** Whether work on the model has to wait for the Claude usage hold. */
  heldForUsage?: (platformId: string, model: string) => Promise<boolean>;
  backfill?: typeof backfillPostArt;
  /** What backfillPostArt reaches; setPostHero is wrapped to count the posts stored. */
  backfillDeps?: PostArtBackfillDeps;
  /** Starts the platform's site rebuild; rejects when it could not be started. */
  dispatch?: (platformId: string) => Promise<void>;
  claimedBy?: () => string;
}

async function dispatchRebuild(platformId: string): Promise<void> {
  await dispatchContentUpdated(await publishTargetFor(platformId));
}

/** One pass over every active platform that gets drawn art. Never rejects: each failure is one error line. */
export async function postArtBackfillTick(deps: PostArtBackfillTickDeps = {}): Promise<void> {
  await forEachActivePlatform(
    {
      name: 'post art backfill',
      log: deps.log ?? defaultLog,
      include: (platform) => usesArtDirector(platform.id),
      platforms: deps.platforms,
    },
    (platform) => backfillPlatformArt(platform, deps),
  );
}

/** Draw art for a few of one platform's posts when its run is due, and rebuild its site when any was stored. */
export async function backfillPlatformArt(
  platform: Platform,
  deps: PostArtBackfillTickDeps = {},
): Promise<PostArtBackfillRun> {
  const log = deps.log ?? defaultLog;
  const now = deps.now ?? (() => new Date());
  const model = await (deps.model ?? ((platformId) => modelFor(STAGE_AGENT.image, platformId)))(platform.id);
  if (await (deps.heldForUsage ?? waitsForUsageHold)(platform.id, model)) {
    return { outcome: 'held', stored: 0, rebuild: null };
  }

  const claimedBy = (deps.claimedBy ?? claimIdentity)();
  const claimed = await lease.claim(platform.id, claimedBy, {
    leaseSeconds: POST_ART_BACKFILL_LEASE_SECONDS,
    everyMinutes: POST_ART_BACKFILL_EVERY_MINUTES,
  });
  if (!claimed) return { outcome: 'busy', stored: 0, rebuild: null };

  const fields = { platform_id: platform.id, claimed_by: claimedBy };
  const startedAt = now().getTime();
  const tracker = new UsageTracker();
  let leaseLost = false;
  const stopHeartbeat = startLeaseHeartbeat(
    () => lease.renew(platform.id, claimedBy, POST_ART_BACKFILL_LEASE_SECONDS),
    fields,
    {
      onLost: () => {
        leaseLost = true;
        log.warn('post art backfill lease lost', fields);
      },
      onError: (err) => log.warn('post art backfill lease renewal failed', { ...fields, ...errorLogFields(err) }),
    },
  );

  // Counted as each hero is written, so the posts stored before a hold still
  // get their rebuild. A run whose lease is gone writes nothing: another copy
  // may be drawing for the same posts.
  let stored = 0;
  const writeHero = deps.backfillDeps?.setPostHero ?? setPostHero;
  const backfillDeps: PostArtBackfillDeps = {
    ...deps.backfillDeps,
    tracker,
    setPostHero: async (...args) => {
      if (leaseLost) throw new LeaseLostError();
      const written = await writeHero(...args);
      if (written) stored += 1;
      return written;
    },
  };

  let outcome: PostArtBackfillOutcome = 'ran';
  let error: unknown = null;
  let tried = 0;
  let released = false;
  try {
    const run = await (deps.backfill ?? backfillPostArt)(platform.id, POST_ART_BACKFILL_POSTS, backfillDeps);
    tried = run.posts.length;
  } catch (err) {
    error = err;
    if (!isClaudeUsageHold(err)) throw err;
    outcome = 'held';
    released = true;
    await handBackForUsageHold(err, {
      release: () => lease.handBack(platform.id, claimedBy, POST_ART_BACKFILL_EVERY_MINUTES),
      log,
      fields,
    });
  } finally {
    stopHeartbeat();
    if (!released) await lease.release(platform.id, claimedBy);
    await recordSession(platform.id, model, tracker, { tried, stored, error, elapsedMs: now().getTime() - startedAt }, log);
  }

  const rebuild = stored > 0 ? await requestRebuild(platform.id, stored, deps, log) : null;
  return { outcome, stored, rebuild };
}

/** Start the site's rebuild for the art just stored. A failed dispatch is one error line, never a failed run: the art is stored either way. */
async function requestRebuild(
  platformId: string,
  stored: number,
  deps: PostArtBackfillTickDeps,
  log: Logger,
): Promise<NonNullable<PostArtBackfillRun['rebuild']>> {
  try {
    await (deps.dispatch ?? dispatchRebuild)(platformId);
  } catch (err) {
    log.error('post art rebuild dispatch failed', { platform_id: platformId, posts_stored: stored, ...errorLogFields(err) });
    return { dispatched: false, dispatch_error: errorText(err) };
  }
  log.info('post art rebuild dispatched', { platform_id: platformId, posts_stored: stored });
  return { dispatched: true, dispatch_error: null };
}

/**
 * The run's model work, recorded as an image agent session so it is billed.
 * Nothing is recorded when no model was asked. A run the Claude usage hold
 * stopped is not a failure: it is recorded as done, saying where it stopped.
 */
async function recordSession(
  platformId: string,
  model: string,
  tracker: UsageTracker,
  run: { tried: number; stored: number; error: unknown; elapsedMs: number },
  log: Logger,
): Promise<void> {
  if (tracker.llmCalls === 0) return;
  const held = isClaudeUsageHold(run.error);
  const failed = run.error !== null && !held;
  const posts = (n: number): string => `${n} ${n === 1 ? 'post' : 'posts'}`;
  await insertFinishedSession({
    platform_id: platformId,
    article_id: null,
    agent: STAGE_AGENT.image,
    model,
    status: failed ? 'failed' : 'done',
    summary: held
      ? `post art backfill: drew art for ${posts(run.stored)} without a picture, then waited for the Claude usage hold`
      : `post art backfill: drew art for ${run.stored} of ${posts(run.tried)} without a picture`,
    error: failed ? errorText(run.error) : null,
    kind: 'pipeline',
    attempt: 1,
    usage: tracker,
    elapsed_ms: run.elapsedMs,
  }).catch((err: unknown) => log.warn('post art backfill session not recorded', { platform_id: platformId, ...errorLogFields(err) }));
}
