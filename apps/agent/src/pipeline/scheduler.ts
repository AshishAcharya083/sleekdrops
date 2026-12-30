// The clock: queues each site's topic search when it is due, and starts the
// site's own articles on the plan in dailyArticles.ts. A site set to no
// articles a day only gets the searches, and a person picks from them.
import { z } from 'zod';
import { runTopicPicker, TOPIC_PICKER_AGENT, type PickableTopic } from '../agents/topicPicker.js';
import { getSetting, lockAdvisoryXact, q, withTransaction } from '../db/pool.js';
import { type FinishedSession, insertFinishedSession } from '../db/sessions.js';
import { withDeadline } from '../lib/deadline.js';
import { errorText } from '../lib/errorText.js';
import { createLogger, type Logger } from '../lib/log.js';
import { startTicker } from '../lib/ticker.js';
import { AGENT_EVENTS, trackAgentEvent, type AgentEvent, type TopicPickedBy } from '../lib/productEvents.js';
import { HOUR_MS, MINUTE_MS } from '../lib/timeUnits.js';
import { isClaudeUsageHold } from '../llm/claudeUsage.js';
import { UsageTracker } from '../llm/index.js';
import type { Platform } from '../platform/types.js';
import {
  autoArticlesPerDay,
  dailyPlan,
  dailyPublishingOn,
  dailySettings,
  type DaySoFar,
  daySoFar,
} from './dailyArticles.js';
import { anyTopicEligible, pickerBackground, rotationTurn, topicCandidates } from './dailyTopics.js';
import { DEAL_PRICE_CHECK_INTERVAL_MINUTES, dealPriceCheckTick } from './dealPriceChecks.js';
import { DEAL_REBUILD_INTERVAL_MINUTES, dealRebuildTick } from './dealRebuild.js';
import { DEAL_SCOUT_INTERVAL_MINUTES, dealScoutTick } from './dealScout.js';
import { explainerRotationOn } from './explainerRotation.js';
import { activePlatforms, WORKER_ENABLED_SETTING } from './platforms.js';
import { POST_ART_BACKFILL_INTERVAL_MINUTES, postArtBackfillTick } from './postArtBackfillTick.js';
import { requeueInPlace } from './retry.js';
import { modelFor } from './runner.js';
import { enqueueScoutRun, hasPendingScoutRuns, recoverStaleScoutRuns } from './scout.js';
import { createArticleFromTopic, topicApprovedEvent } from './topicArticle.js';

// Don't pile up suggestions nobody has triaged yet. Counted per platform, since
// each platform's suggestions are triaged on their own; a platform's
// `max_pending_suggestions` setting overrides it.
const MAX_PENDING_SUGGESTIONS = 30;

const TICK_INTERVAL_MS = 60_000;

/** The per-platform setting for how many hours apart the topic scout runs on its own; 0 never. */
export const SCOUT_INTERVAL_HOURS_SETTING = 'scout_interval_hours';

/** What it may be saved as: whole hours, from never up to once a week. */
export const scoutIntervalHoursSchema = z.number().int().min(0).max(168);

/** How soon a site that starts its own articles searches again once it has no topic left to pick. */
const EMPTY_SCOUT_INTERVAL_HOURS = 6;

/** How far back the backlog counts on a daily site; an older topic has had its chance. */
const DAILY_BACKLOG_HOURS = 24;

/**
 * How long the topic picker may think before the first topic in line is taken
 * instead. Far less than the engine gives a call: the clock waits for it.
 */
const PICK_TIMEOUT_MINUTES = 3;

const defaultLog = createLogger('scheduler');

/** Overridable seams: where product events and log lines go, and which platforms a tick visits. */
export interface SchedulerDeps {
  trackEvent?: (event: AgentEvent) => void;
  log?: Logger;
  platforms?: () => Promise<Platform[]>;
}

const sendEvent = (event: AgentEvent): void => void trackAgentEvent(event);

/** The event a save that switched daily publishing on reports, from the settings it left behind. */
export async function dailyAutoTopicEnabledEvent(platformId: string): Promise<AgentEvent> {
  return {
    name: AGENT_EVENTS.dailyAutoTopicEnabled,
    distinctId: platformId,
    properties: {
      platform_id: platformId,
      articles_per_day: await autoArticlesPerDay(platformId),
      scout_interval_hours: Number(await getSetting<number>(platformId, SCOUT_INTERVAL_HOURS_SETTING, 24)),
      worker_enabled: (await getSetting(platformId, WORKER_ENABLED_SETTING, true)) === true,
    },
  };
}

/** The topic an article is started from, and how it was chosen. */
interface TopicChoice {
  topic: PickableTopic;
  pickedBy: TopicPickedBy;
  /** The picker's run, when it was asked. */
  session: Omit<FinishedSession, 'article_id'> | null;
}

/**
 * Start this platform's next article when one is due: run a stopped one again,
 * or pick a topic for a new one. Returns the article's id, or null when
 * nothing was started.
 */
export async function scheduleArticle(platform: Platform, deps: SchedulerDeps = {}): Promise<string | null> {
  const settings = await dailySettings(platform.id);
  if (settings.perDay <= 0) return null;
  const day = await daySoFar(platform);
  if (dailyPlan(settings, day).state !== 'due') return null;
  if (day.retryId !== null) return tryAgain(platform, day.retryId, deps);
  const choice = await chooseTopic(platform, day, deps);
  return choice && commissionArticle(platform, choice, deps);
}

/** Run an article again from the stage it stopped at, for the reason that was not its content. */
async function tryAgain(platform: Platform, articleId: string, deps: SchedulerDeps): Promise<string | null> {
  const requeued = await requeueInPlace(articleId);
  if (!requeued.ok) return null;
  (deps.log ?? defaultLog).info('daily article tried again', {
    platform_id: platform.id,
    article_id: articleId,
    stage: requeued.article.stage,
    attempt: requeued.article.attempt,
  });
  return articleId;
}

/**
 * The topic picker's choice. The first topic in line when there is only one,
 * or when the picker cannot answer: a day's article is worth more than the
 * best topic for it. Null when no topic waits, or when the Claude usage hold
 * stops the picker, since the article could not be researched either.
 */
async function chooseTopic(platform: Platform, day: DaySoFar, deps: SchedulerDeps): Promise<TopicChoice | null> {
  const turn = await rotationTurn(platform.id, await explainerRotationOn(platform.id), day.startsAt);
  const topics = await topicCandidates(platform.id, turn);
  const [first] = topics;
  if (!first) return null;
  if (topics.length === 1) return { topic: first, pickedBy: 'order', session: null };

  const usage = new UsageTracker();
  const startedAt = Date.now();
  let model: string | null = null;
  const run = (outcome: Pick<FinishedSession, 'status' | 'summary' | 'error'>): TopicChoice['session'] => ({
    platform_id: platform.id,
    agent: TOPIC_PICKER_AGENT,
    model,
    kind: 'pipeline',
    attempt: 1,
    usage,
    elapsed_ms: Date.now() - startedAt,
    ...outcome,
  });
  try {
    const pickerModel = await modelFor(TOPIC_PICKER_AGENT, platform.id);
    model = pickerModel;
    const background = await pickerBackground(platform.id);
    const { topic, reason } = await withDeadline(
      PICK_TIMEOUT_MINUTES * MINUTE_MS,
      () => runTopicPicker(platform, { topics, ...background, now: day.now }, pickerModel, usage),
      () => new Error(`the topic picker did not answer within ${PICK_TIMEOUT_MINUTES} minutes`),
    );
    return {
      topic,
      pickedBy: 'agent',
      session: run({ status: 'done', summary: `picked from ${topics.length} topics: ${reason}`, error: null }),
    };
  } catch (err) {
    if (isClaudeUsageHold(err)) return null;
    const error = errorText(err);
    (deps.log ?? defaultLog).warn('topic picker failed, taking the first topic in line', {
      platform_id: platform.id,
      error,
    });
    return {
      topic: first,
      pickedBy: 'order',
      session:
        model === null
          ? null
          : run({ status: 'failed', summary: `took the first of ${topics.length} topics in line`, error }),
    };
  }
}

/**
 * Start an article from the chosen topic, unless something changed while it
 * was being chosen. The lock and the second look at the day keep two agents
 * from starting one each; the topic's own status keeps a person's decision on
 * it.
 */
async function commissionArticle(platform: Platform, choice: TopicChoice, deps: SchedulerDeps): Promise<string | null> {
  const settings = await dailySettings(platform.id);
  const approval = { platformId: platform.id, topicId: choice.topic.id, from: 'suggested', dailyAuto: true } as const;
  const article = await withTransaction(async (client) => {
    await lockAdvisoryXact(client, 'daily-topic', platform.id);
    const day = await daySoFar(platform, client);
    if (day.retryId !== null || dailyPlan(settings, day).state !== 'due') return null;
    return createArticleFromTopic(approval, client);
  });
  if (article) {
    const trackEvent = deps.trackEvent ?? sendEvent;
    const properties = {
      platform_id: platform.id,
      article_id: article.id,
      edition_id: article.edition_id,
      post_type: article.post_type,
      picked_by: choice.pickedBy,
    };
    (deps.log ?? defaultLog).info('daily article scheduled', properties);
    trackEvent({ name: AGENT_EVENTS.dailyArticleScheduled, distinctId: platform.id, properties });
    trackEvent(topicApprovedEvent(approval, article, 'autopilot'));
  }
  // Recorded either way: the picker was paid for.
  if (choice.session) await insertFinishedSession({ ...choice.session, article_id: article?.id ?? null });
  return article?.id ?? null;
}

/**
 * Queue one topic search per edition of this platform when its scout is due.
 * Returns the queued run ids, empty when it was not due.
 */
export async function scheduleScout(
  platform: Platform,
  now: Date = new Date(),
  deps: SchedulerDeps = {},
): Promise<string[]> {
  const hours = await getSetting<number>(platform.id, SCOUT_INTERVAL_HOURS_SETTING, 24);
  if (!hours || hours <= 0) return [];
  if (await hasPendingScoutRuns(platform.id)) return [];

  // An old, untriaged backlog must not permanently stop a daily site, and a
  // daily site with nothing left to pick does not wait for its usual turn.
  const daily = await dailyPublishingOn(platform.id);
  const dueAfterHours =
    daily && !(await anyTopicEligible(platform.id)) ? Math.min(hours, EMPTY_SCOUT_INTERVAL_HOURS) : hours;
  const [pending] = await q<{ n: string }>(
    `SELECT count(*) n FROM topics WHERE platform_id = $1 AND status = 'suggested'
       AND (NOT $2::boolean OR created_at > now() - make_interval(hours => $3))`,
    [platform.id, daily, DAILY_BACKLOG_HOURS],
  );
  const limit = await getSetting<number>(platform.id, 'max_pending_suggestions', MAX_PENDING_SUGGESTIONS);
  if (Number(pending.n) >= limit) return [];

  const [last] = await q<{ started_at: string }>(
    'SELECT started_at FROM scout_runs WHERE platform_id = $1 ORDER BY started_at DESC LIMIT 1',
    [platform.id],
  );
  if (last && now.getTime() - new Date(last.started_at).getTime() < dueAfterHours * HOUR_MS) return [];

  (deps.log ?? defaultLog).info('scout due', { platform_id: platform.id, scout_interval_hours: dueAfterHours });
  const queued: string[] = [];
  for (const edition of platform.editions) {
    queued.push(await enqueueScoutRun(platform.id, edition.id));
  }
  return queued;
}

/**
 * One pass over every active platform: queue its scout when due and start its
 * next article. The platforms are seen to side by side, so none waits for
 * another's topic picker. Never rejects - each failure is one error line.
 */
export async function schedulerTick(deps: SchedulerDeps = {}): Promise<void> {
  const log = deps.log ?? defaultLog;
  const failed = (operation: string, platformId?: string) => (err: unknown) =>
    log.error('scheduler operation failed', {
      operation,
      outcome: 'failed',
      platform_id: platformId,
      error: err instanceof Error ? err : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
  try {
    // A killed worker's request goes back onto the same durable queue.
    await recoverStaleScoutRuns();
    const platforms = await (deps.platforms ?? activePlatforms)();
    await Promise.all(
      platforms.map(async (platform) => {
        // One platform's failure (a bad setting, a missing edition) must not stop
        // the others from being scheduled.
        await scheduleScout(platform, new Date(), deps).catch(failed('schedule_scout', platform.id));
        await scheduleArticle(platform, deps).catch(failed('schedule_daily_article', platform.id));
      }),
    );
  } catch (err) {
    failed('scheduler_tick')(err);
  }
}

/**
 * Run a scheduler tick every minute, and the deal loops and the post art
 * backfill on their own cadences. Returns the function that stops them all.
 */
export function startScheduler(): () => void {
  const stopScheduler = startTicker('scheduler', TICK_INTERVAL_MS, () => schedulerTick());
  const dealRebuildIntervalMs = DEAL_REBUILD_INTERVAL_MINUTES * MINUTE_MS;
  const stopDealRebuild = startTicker('deal-rebuild', dealRebuildIntervalMs, () => dealRebuildTick());
  // The scout and the price checker only write deals; the deal rebuild tick picks their writes up.
  const dealScoutIntervalMs = DEAL_SCOUT_INTERVAL_MINUTES * MINUTE_MS;
  const stopDealScout = startTicker('deal-scout', dealScoutIntervalMs, () => dealScoutTick());
  const dealPriceCheckIntervalMs = DEAL_PRICE_CHECK_INTERVAL_MINUTES * MINUTE_MS;
  const stopDealPriceChecks = startTicker('deal-price-checks', dealPriceCheckIntervalMs, () => dealPriceCheckTick());
  // The backfill asks for its own rebuild when it stored any art.
  const postArtBackfillIntervalMs = POST_ART_BACKFILL_INTERVAL_MINUTES * MINUTE_MS;
  const stopPostArtBackfill = startTicker('post-art-backfill', postArtBackfillIntervalMs, () => postArtBackfillTick());
  defaultLog.info('scheduler started', {
    interval_ms: TICK_INTERVAL_MS,
    deal_rebuild_interval_ms: dealRebuildIntervalMs,
    deal_scout_interval_ms: dealScoutIntervalMs,
    deal_price_check_interval_ms: dealPriceCheckIntervalMs,
    post_art_backfill_interval_ms: postArtBackfillIntervalMs,
  });
  return () => {
    stopScheduler();
    stopDealRebuild();
    stopDealScout();
    stopDealPriceChecks();
    stopPostArtBackfill();
  };
}
