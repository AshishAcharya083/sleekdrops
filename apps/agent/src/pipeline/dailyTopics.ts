// The topics a site's own articles may be started from, and what its topic
// picker is shown beside them.
//
// Only a finished topic search supplies one, never an operator's draft. A
// suggestion stays pickable for a week. A match preview is worth reading only
// close to its event, so what counts for one is how near the event is, not how
// old the suggestion is.
import { q } from '../db/pool.js';
import type { TopicFailure, PickableTopic, PublishedTopic, TopicPickerInput } from '../agents/topicPicker.js';
import { excerpt } from '../lib/excerpt.js';
import { COMMISSION_LEAD_HOURS, commissionMayStartSql } from './eventWindow.js';
import { TURNED_DOWN } from './failures.js';
import { type ArticleRow, PENDING_ARTICLE_STATUSES } from './types.js';

/** How long a suggestion with no event stays worth picking. */
export const TOPIC_FRESH_HOURS = 7 * 24;

/** How far ahead an event may be for its preview to be picked. */
export const EVENT_HORIZON_HOURS = 7 * 24;

/** The most topics the picker chooses between. */
const MAX_CANDIDATES = 40;

/** How many of the site's own recent articles, and of its dropped topics, the picker reads. */
const RECENT_ARTICLES = 30;
const RECENT_FAILURES = 15;

/** How much of a dropped topic's error the picker reads: its first line says what the research was short of. */
const FAILURE_REASON_CHARS = 300;

/**
 * The FROM and WHERE of every topic a site could start an article from now; `t`
 * is the topic. The first parameters of a query with it are
 * eligibleTopicsParams, and its own come after them.
 */
export const ELIGIBLE_TOPICS_SQL = `topics t
  JOIN scout_runs s ON s.id = t.scout_run_id AND s.platform_id = t.platform_id
                   AND s.edition_id = t.edition_id AND s.status = 'done'
 WHERE t.platform_id = $1 AND t.status = 'suggested'
   AND ${commissionMayStartSql('t', '$2')}
   AND CASE WHEN t.post_type = 'preview'
            THEN t.event_starts_at <= now() + make_interval(hours => $3)
            ELSE t.created_at > now() - make_interval(hours => $4) END`;

/** $1 to $4 of a query with ELIGIBLE_TOPICS_SQL in it: the site, and the hours the rule counts in. */
export const eligibleTopicsParams = (platformId: string): [string, number, number, number] => [
  platformId,
  COMMISSION_LEAD_HOURS,
  EVENT_HORIZON_HOURS,
  TOPIC_FRESH_HOURS,
];

/** Whether this site has any topic it could start an article from now. */
export async function anyTopicEligible(platformId: string): Promise<boolean> {
  const [row] = await q<{ eligible: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM ${ELIGIBLE_TOPICS_SQL}) AS eligible`,
    eligibleTopicsParams(platformId),
  );
  return row.eligible;
}

/** The two sides of the explainer rotation. */
export const ROTATION_TURNS = ['preview', 'explainer'] as const;

export type RotationTurn = (typeof ROTATION_TURNS)[number];

export function isRotationTurn(value: unknown): value is RotationTurn {
  return ROTATION_TURNS.some((turn) => turn === value);
}

/**
 * The turn after the last of the site's own articles that went out: an
 * explainer after a preview, otherwise a preview. Null, for either, on a site
 * that does not rotate, and once one of the kind that is due was started since
 * `dayStart` and did not go out: topics of one kind tend to fall short
 * together, and the day would pass on them.
 */
export async function rotationTurn(platformId: string, rotates: boolean, dayStart: Date): Promise<RotationTurn | null> {
  if (!rotates) return null;
  const [last] = await q<Pick<ArticleRow, 'post_type'>>(
    `SELECT post_type FROM articles
      WHERE platform_id = $1 AND daily_auto AND pub_date IS NOT NULL
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [platformId],
  );
  const turn = last?.post_type === 'preview' ? 'explainer' : 'preview';
  const missed = await q(
    `SELECT 1 FROM articles
      WHERE platform_id = $1 AND daily_auto AND pub_date IS NULL AND created_at >= $2
        AND (post_type = 'preview') = $3 LIMIT 1`,
    [platformId, dayStart, turn === 'preview'],
  );
  return missed.length > 0 ? null : turn;
}

/**
 * The topics to choose between, in the order they are taken when nobody
 * chooses: the soonest event first, then the newest suggestion. When the
 * rotation is due a kind and one of it waits, only that kind is offered.
 */
export async function topicCandidates(platformId: string, turn: RotationTurn | null): Promise<PickableTopic[]> {
  const rows = await q<PickableTopic>(
    `SELECT t.id, t.title, t.post_type, t.category, t.edition_id, t.angle, t.why_trending, t.keywords,
            t.sources, t.event_starts_at, t.created_at
       FROM ${ELIGIBLE_TOPICS_SQL}
      ORDER BY CASE WHEN $5::text IS NULL OR (t.post_type = 'preview') = ($5 = 'preview') THEN 0 ELSE 1 END,
               CASE WHEN t.event_starts_at <= now() + make_interval(hours => $3)
                    THEN t.event_starts_at END ASC NULLS LAST,
               t.created_at DESC, t.id
      LIMIT ${MAX_CANDIDATES}`,
    [...eligibleTopicsParams(platformId), turn],
  );
  const due = turn === null ? [] : rows.filter((topic) => (topic.post_type === 'preview') === (turn === 'preview'));
  return due.length > 0 ? due : rows;
}

/** What the picker weighs the topics against: what the site has covered, and what its research could not support. */
export async function pickerBackground(
  platformId: string,
): Promise<Pick<TopicPickerInput, 'published' | 'inProgress' | 'failures'>> {
  const published = await q<PublishedTopic>(
    `SELECT title, post_type, category, pub_date::text AS pub_date FROM posts
      WHERE platform_id = $1 AND status = 'published'
      ORDER BY pub_date DESC, created_at DESC LIMIT ${RECENT_ARTICLES}`,
    [platformId],
  );
  const inProgress = await q<Pick<ArticleRow, 'title'>>(
    `SELECT title FROM articles
      WHERE platform_id = $1 AND pub_date IS NULL AND status = ANY($2::text[])
      ORDER BY created_at DESC LIMIT ${RECENT_ARTICLES}`,
    [platformId, PENDING_ARTICLE_STATUSES],
  );
  const dropped = await q<Pick<ArticleRow, 'title' | 'post_type' | 'error'>>(
    `SELECT title, post_type, error FROM articles
      WHERE platform_id = $1 AND status = 'failed' AND stage = 'research' AND failure_class = $2
      ORDER BY created_at DESC LIMIT ${RECENT_FAILURES}`,
    [platformId, TURNED_DOWN],
  );
  const failures = dropped.map(({ title, post_type, error }): TopicFailure => {
    const [reason] = (error ?? '').split('\n');
    return { title, post_type, reason: excerpt(reason, FAILURE_REASON_CHARS) };
  });
  return { published, inProgress: inProgress.map((row) => row.title), failures };
}
