// The one way a topic becomes an article, whether a person approves it or the
// site picks it for itself.
import { pool, type Queryable } from '../db/pool.js';
import { AGENT_EVENTS, type AgentEvent, type TopicApprovedBy, type TopicApprovedFrom } from '../lib/productEvents.js';
import type { ArticleRow, TopicRow } from './types.js';

/**
 * The queued article, as far as whoever started it reports on it, and the
 * scout run that found its topic (null for a topic a person wrote).
 */
export type StartedArticle = Pick<ArticleRow, 'id' | 'title' | 'stage' | 'status' | 'edition_id' | 'post_type'> &
  Pick<TopicRow, 'scout_run_id'>;

export interface TopicApproval {
  platformId: string;
  topicId: string;
  /** What the topic has to be now: 'suggested', or 'draft' for one a person is briefing. */
  from: TopicApprovedFrom;
  /** Whether it counts towards the articles the site starts on its own. */
  dailyAuto?: boolean;
}

/**
 * Approve the topic and queue its article, stamped with the profile version in
 * force right now - what the piece is written under, so a later profile edit
 * can always be told apart from what this article saw. Null when the topic is
 * no longer what it had to be. Both writes are one statement, so an article
 * that cannot be queued leaves the topic waiting. `db` is the transaction the
 * decision to start it was made in.
 */
export async function createArticleFromTopic(
  { platformId, topicId, from, dailyAuto = false }: TopicApproval,
  db: Queryable = pool,
): Promise<StartedArticle | null> {
  const { rows } = await db.query<StartedArticle>(
    `WITH approved AS (
       UPDATE topics SET status = 'approved', updated_at = now()
        WHERE id = $1 AND platform_id = $2 AND status = $3
        RETURNING *
     )
     , started AS (
       INSERT INTO articles (platform_id, edition_id, topic_id, title, category, post_type,
                             hero_image_url, hero_alt, event_starts_at, profile_version, daily_auto)
       SELECT t.platform_id, t.edition_id, t.id, t.title, t.category, t.post_type,
              t.hero_image_url, t.hero_alt, t.event_starts_at, p.profile_version, $4
         FROM approved t JOIN platforms p ON p.id = t.platform_id
       RETURNING id, topic_id, title, stage, status, edition_id, post_type
     )
     SELECT s.id, s.title, s.stage, s.status, s.edition_id, s.post_type, t.scout_run_id
       FROM started s JOIN approved t ON t.id = s.topic_id`,
    [topicId, platformId, from, dailyAuto],
  );
  return rows[0] ?? null;
}

/**
 * The topic_approved event for an article createArticleFromTopic started. The
 * caller sends it once the write has committed; it counts under the platform,
 * so it joins the scout_run_completed of the run that found the topic.
 */
export function topicApprovedEvent(
  { platformId, topicId, from }: Pick<TopicApproval, 'platformId' | 'topicId' | 'from'>,
  article: StartedArticle,
  approvedBy: TopicApprovedBy,
): AgentEvent {
  return {
    name: AGENT_EVENTS.topicApproved,
    distinctId: platformId,
    properties: {
      topic_id: topicId,
      article_id: article.id,
      platform_id: platformId,
      edition_id: article.edition_id,
      post_type: article.post_type,
      scout_run_id: article.scout_run_id,
      approved_by: approvedBy,
      from,
    },
  };
}
