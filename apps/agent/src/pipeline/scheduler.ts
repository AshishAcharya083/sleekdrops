// Scouting and commissioning are separate, per-site switches. Manual topic
// selection remains the default, even for a site with auto publish enabled.
import { getSetting, lockAdvisoryXact, q, withTransaction } from '../db/pool.js';
import { createLogger, type Logger } from '../lib/log.js';
import { startTicker } from '../lib/ticker.js';
import { AGENT_EVENTS, trackAgentEvent, type AgentEvent, type DailyArticleProperties } from '../lib/productEvents.js';
import { COMMISSION_LEAD_HOURS, commissionMayStartSql } from './eventWindow.js';
import type { PublishMode } from './publishMode.js';
import type { Platform } from '../platform/types.js';
import type { ArticleRow } from './types.js';
import { activePlatforms } from './platforms.js';
import { explainerRotationOn } from './explainerRotation.js';
import { enqueueScoutRun, hasPendingScoutRuns, recoverStaleScoutRuns } from './scout.js';

// Don't pile up suggestions nobody has triaged yet. Counted per platform, since
// each platform's suggestions are triaged on their own; a platform's
// `max_pending_suggestions` setting overrides it.
const MAX_PENDING_SUGGESTIONS = 30;

const TICK_INTERVAL_MS = 60_000;

const defaultLog = createLogger('scheduler');

/** Overridable seams: where product events and log lines go, and which platforms a tick visits. */
export interface SchedulerDeps {
  trackEvent?: (event: AgentEvent) => void;
  log?: Logger;
  platforms?: () => Promise<Platform[]>;
}

const sendEvent = (event: AgentEvent): void => void trackAgentEvent(event);

/** Daily publishing: the scheduler commissions one article a day and it publishes without approval. */
export async function dailyPublishingOn(platformId: string): Promise<boolean> {
  return (await getSetting(platformId, 'daily_auto_topic', false)) === true &&
    (await getSetting<PublishMode>(platformId, 'publish_mode', 'approval')) === 'auto';
}

/** The event a save that switched daily publishing on reports, from the settings it left behind. */
export async function dailyAutoTopicEnabledEvent(platformId: string): Promise<AgentEvent> {
  return {
    name: AGENT_EVENTS.dailyAutoTopicEnabled,
    distinctId: platformId,
    properties: {
      platform_id: platformId,
      scout_interval_hours: Number(await getSetting<number>(platformId, 'scout_interval_hours', 24)),
      worker_enabled: (await getSetting(platformId, 'worker_enabled', true)) === true,
    },
  };
}

// Only successful scouts can supply a topic, never an operator's draft. The
// lock serialises ticks, while the row lock also respects a concurrent editor.
// An insert failure rolls the approval back. Failed articles still use the
// day's allowance so a provider outage cannot drain the backlog or budget.
// With the explainer rotation on, a day after a preview prefers a non-preview
// topic; either kind still stands in for the other when none of it waits.
export async function scheduleArticle(platform: Platform, deps: SchedulerDeps = {}): Promise<string | null> {
  const id = platform.id;
  if (!(await dailyPublishingOn(id)) ||
      !(await getSetting(id, 'worker_enabled', true)) ||
      !(await getSetting(id, 'scout_interval_hours', 24) > 0)) return null;
  const rotation = await explainerRotationOn(id);
  const scheduled = await withTransaction(async (client) => {
    await lockAdvisoryXact(client, 'daily-topic', id);
    const { rows } = await client.query<Pick<ArticleRow, 'id' | 'edition_id' | 'post_type'>>(
      `WITH explainer_due AS (
         SELECT $3::boolean AND COALESCE((
           SELECT a.post_type = 'preview' FROM articles a
           WHERE a.platform_id = $1 AND a.daily_auto
           ORDER BY a.created_at DESC, a.id DESC LIMIT 1
         ), false) AS due
       ), candidate AS (
         SELECT t.id FROM topics t
         JOIN scout_runs s ON s.id = t.scout_run_id AND s.platform_id = t.platform_id
                          AND s.edition_id = t.edition_id AND s.status = 'done'
         WHERE t.platform_id = $1 AND t.status = 'suggested'
           AND t.created_at > now() - interval '48 hours'
           AND (t.post_type <> 'preview' OR t.event_starts_at IS NOT NULL)
           AND ${commissionMayStartSql('t', '$2')}
           AND NOT EXISTS (
             SELECT 1 FROM articles a WHERE a.platform_id = $1 AND a.daily_auto
               AND (a.created_at > now() - interval '24 hours'
                    OR a.status IN ('queued','running','waiting_approval'))
           )
         ORDER BY CASE WHEN t.post_type <> 'preview' AND (SELECT due FROM explainer_due) THEN 0 ELSE 1 END,
                  t.event_starts_at ASC NULLS LAST, t.created_at DESC, t.id
         LIMIT 1 FOR UPDATE OF t SKIP LOCKED
       ), picked AS (
         UPDATE topics t SET status = 'approved', updated_at = now()
         FROM candidate c WHERE t.id = c.id AND t.status = 'suggested' RETURNING t.*
       )
       INSERT INTO articles (platform_id, edition_id, topic_id, title, category, post_type,
                             hero_image_url, hero_alt, event_starts_at, profile_version, daily_auto)
       SELECT t.platform_id, t.edition_id, t.id, t.title, t.category, t.post_type,
              t.hero_image_url, t.hero_alt, t.event_starts_at, p.profile_version, true
       FROM picked t JOIN platforms p ON p.id = t.platform_id
       RETURNING id, edition_id, post_type`,
      [id, COMMISSION_LEAD_HOURS, rotation],
    );
    return rows[0] ?? null;
  });
  if (!scheduled) return null;
  const properties: DailyArticleProperties = {
    platform_id: id,
    article_id: scheduled.id,
    edition_id: scheduled.edition_id,
    post_type: scheduled.post_type,
  };
  (deps.log ?? defaultLog).info('daily article scheduled', properties);
  (deps.trackEvent ?? sendEvent)({ name: AGENT_EVENTS.dailyArticleScheduled, distinctId: id, properties });
  return scheduled.id;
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
  const hours = await getSetting<number>(platform.id, 'scout_interval_hours', 24);
  if (!hours || hours <= 0) return [];
  if (await hasPendingScoutRuns(platform.id)) return [];

  // An old, untriaged backlog must not permanently stop a daily site.
  const daily = await dailyPublishingOn(platform.id);
  const [pending] = await q<{ n: string }>(
    `SELECT count(*) n FROM topics WHERE platform_id = $1 AND status = 'suggested'
       AND (NOT $2::boolean OR created_at > now() - interval '24 hours')`,
    [platform.id, daily],
  );
  const limit = await getSetting<number>(platform.id, 'max_pending_suggestions', MAX_PENDING_SUGGESTIONS);
  if (Number(pending.n) >= limit) return [];

  const [last] = await q<{ started_at: string }>(
    'SELECT started_at FROM scout_runs WHERE platform_id = $1 ORDER BY started_at DESC LIMIT 1',
    [platform.id],
  );
  if (last && now.getTime() - new Date(last.started_at).getTime() < hours * 3_600_000) return [];

  (deps.log ?? defaultLog).info('scout due', { platform_id: platform.id, scout_interval_hours: hours });
  const queued: string[] = [];
  for (const edition of platform.editions) {
    queued.push(await enqueueScoutRun(platform.id, edition.id));
  }
  return queued;
}

/**
 * One pass over every active platform: queue its scout when due and commission
 * its daily article. Never rejects - each failure is one error line.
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
    for (const platform of await (deps.platforms ?? activePlatforms)()) {
      // One platform's failure (a bad setting, a missing edition) must not stop
      // the others from being scheduled.
      await scheduleScout(platform, new Date(), deps).catch(failed('schedule_scout', platform.id));
      await scheduleArticle(platform, deps).catch(failed('schedule_daily_article', platform.id));
    }
  } catch (err) {
    failed('scheduler_tick')(err);
  }
}

/** Run a scheduler tick every minute. Returns the function that stops it. */
export function startScheduler(): () => void {
  const stop = startTicker('scheduler', TICK_INTERVAL_MS, () => schedulerTick());
  defaultLog.info('scheduler started', { interval_ms: TICK_INTERVAL_MS });
  return stop;
}
