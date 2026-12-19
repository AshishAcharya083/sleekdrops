/**
 * What a card sent back from assembly says about itself on the board.
 *
 * When the agent's assembly check rejects a draft it sends the article back to
 * the edit stage with the reasons, a bounded number of times, instead of
 * failing it for a person (agent pipeline/assemblyRewrite.ts). While the
 * rewrite is under way the card says which round it is on and the first
 * reason, so an operator can tell a card working its way back from one that
 * is new to the lane.
 *
 * Pure and dependency-free so it can be unit-tested (see send-back.test.ts).
 */

/** The stages of the Write & Optimize lane, where a sent-back article is rewritten. */
export const WRITE_LANE_STAGES: readonly string[] = ['write', 'seo_review', 'edit'];

export interface SentBackNote {
  /** The one-line badge: "sent back to writer (round 1 of 2)". */
  badge: string;
  /** The first reason assembly gave, as the card shows it. */
  reason: string;
}

interface SentBackArticle {
  stage: string;
  assembly_rewrite_round?: number;
  /** The first reason of a send-back assembly has not yet re-checked; null when none is pending. */
  assembly_send_back_reason?: string | null;
}

/**
 * The note for an article sent back from assembly and still being rewritten;
 * null otherwise. `maxRounds` is the platform's limit, left out of the badge
 * when the agent did not send one.
 */
export function sentBackNote(article: SentBackArticle, maxRounds?: number): SentBackNote | null {
  const round = article.assembly_rewrite_round ?? 0;
  const reason = article.assembly_send_back_reason;
  if (round <= 0 || !reason || !WRITE_LANE_STAGES.includes(article.stage)) return null;
  const of = maxRounds === undefined ? '' : ` of ${maxRounds}`;
  return { badge: `sent back to writer (round ${round}${of})`, reason };
}
