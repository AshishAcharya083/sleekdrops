// Scouting and commissioning are separate, per-site switches. Manual topic
// selection remains the default, even for a site with auto publish enabled.
import { getSetting, lockAdvisoryXact, q, withTransaction } from '../db/pool.js';
import { stageMayStartSql } from './eventWindow.js';
import type { Platform } from '../platform/types.js';
import { activePlatforms } from './platforms.js';
import { enqueueScoutRun, hasPendingScoutRuns, recoverStaleScoutRuns } from './scout.js';

// Don't pile up suggestions nobody has triaged yet. Counted per platform, since
// each platform's suggestions are triaged on their own; a platform's
// `max_pending_suggestions` setting overrides it.
const MAX_PENDING_SUGGESTIONS = 30;

async function automatic(platformId: string): Promise<boolean> {
  return (await getSetting(platformId, 'daily_auto_topic', false)) === true &&
    (await getSetting<string>(platformId, 'publish_mode', 'approval')) === 'auto';
}

// Only successful scouts can supply a topic, never an operator's draft. The
// lock serialises ticks, while the row lock also respects a concurrent editor.
// An insert failure rolls the approval back. Failed articles still use the
// day's allowance so a provider outage cannot drain the backlog or budget.
export async function scheduleArticle(platform: Platform): Promise<string | null> {
  const id = platform.id;
  if (!(await automatic(id)) ||
      !(await getSetting(id, 'worker_enabled', true)) ||
      !(await getSetting(id, 'scout_interval_hours', 24) > 0)) return null;
  return withTransaction(async (client) => {
    await lockAdvisoryXact(client, 'daily-topic', id);
    const { rows } = await client.query<{ id: string }>(
      `WITH candidate AS (
         SELECT t.id FROM topics t
         JOIN scout_runs s ON s.id = t.scout_run_id AND s.platform_id = t.platform_id
                          AND s.edition_id = t.edition_id AND s.status = 'done'
         WHERE t.platform_id = $1 AND t.status = 'suggested'
           AND t.created_at > now() - interval '48 hours'
           AND (t.post_type <> 'preview' OR t.event_starts_at IS NOT NULL)
           AND ${stageMayStartSql('t')}
           AND NOT EXISTS (
             SELECT 1 FROM articles a WHERE a.platform_id = $1 AND a.daily_auto
               AND (a.created_at > now() - interval '24 hours'
                    OR a.status IN ('queued','running','waiting_approval'))
           )
         ORDER BY t.event_starts_at ASC NULLS LAST, t.created_at DESC, t.id
         LIMIT 1 FOR UPDATE OF t SKIP LOCKED
       ), picked AS (
         UPDATE topics t SET status = 'approved', updated_at = now()
         FROM candidate c WHERE t.id = c.id AND t.status = 'suggested' RETURNING t.*
       )
       INSERT INTO articles (platform_id, edition_id, topic_id, title, category, post_type,
                             hero_image_url, hero_alt, event_starts_at, profile_version, daily_auto)
       SELECT t.platform_id, t.edition_id, t.id, t.title, t.category, t.post_type,
              t.hero_image_url, t.hero_alt, t.event_starts_at, p.profile_version, true
       FROM picked t JOIN platforms p ON p.id = t.platform_id RETURNING id`,
      [id],
    );
    return rows[0]?.id ?? null;
  });
}

/**
 * Queue one topic search per edition of this platform when its scout is due.
 * Returns the queued run ids, empty when it was not due.
 */
export async function scheduleScout(platform: Platform, now: Date = new Date()): Promise<string[]> {
  const hours = await getSetting<number>(platform.id, 'scout_interval_hours', 24);
  if (!hours || hours <= 0) return [];
  if (await hasPendingScoutRuns(platform.id)) return [];

  // An old, untriaged backlog must not permanently stop a daily site.
  const daily = await automatic(platform.id);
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

  console.log(`[scheduler] ${platform.id} scout due (every ${hours}h) — queueing topic search`);
  const queued: string[] = [];
  for (const edition of platform.editions) {
    queued.push(await enqueueScoutRun(platform.id, edition.id));
  }
  return queued;
}

async function tick(): Promise<void> {
  // A killed worker's request goes back onto the same durable queue.
  await recoverStaleScoutRuns();

  for (const platform of await activePlatforms()) {
    // One platform's failure (a bad setting, a missing edition) must not stop
    // the others from being scheduled.
    await scheduleScout(platform).catch((err) =>
      console.error(`[scheduler] ${platform.id} tick failed:`, err),
    );
    await scheduleArticle(platform).catch((err) =>
      console.error(`[scheduler] ${platform.id} daily article failed:`, err),
    );
  }
}

export function startScheduler(): void {
  const interval = setInterval(() => {
    void tick().catch((err) => console.error('[scheduler] tick failed:', err));
  }, 60_000);
  interval.unref();
  console.log('[scheduler] autonomous topic scout active per platform (interval set in admin Settings)');
}
