// The one way a topic becomes an article, whether a person approves it or the
// site picks it for itself.
import type pg from 'pg';
import { pool } from '../db/pool.js';
import type { ArticleRow, TopicRow } from './types.js';

/** The queued article, as far as whoever started it reports on it. */
export type StartedArticle = Pick<ArticleRow, 'id' | 'title' | 'stage' | 'status' | 'edition_id' | 'post_type'>;

export interface TopicApproval {
  platformId: string;
  topicId: string;
  /** What the topic has to be now: 'suggested', or 'draft' for one a person is briefing. */
  from: TopicRow['status'];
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
  db: pg.Pool | pg.PoolClient = pool,
): Promise<StartedArticle | null> {
  const { rows } = await (db as pg.Pool).query<StartedArticle>(
    `WITH approved AS (
       UPDATE topics SET status = 'approved', updated_at = now()
        WHERE id = $1 AND platform_id = $2 AND status = $3
        RETURNING *
     )
     INSERT INTO articles (platform_id, edition_id, topic_id, title, category, post_type,
                           hero_image_url, hero_alt, event_starts_at, profile_version, daily_auto)
     SELECT t.platform_id, t.edition_id, t.id, t.title, t.category, t.post_type,
            t.hero_image_url, t.hero_alt, t.event_starts_at, p.profile_version, $4
       FROM approved t JOIN platforms p ON p.id = t.platform_id
     RETURNING id, title, stage, status, edition_id, post_type`,
    [topicId, platformId, from, dailyAuto],
  );
  return rows[0] ?? null;
}
