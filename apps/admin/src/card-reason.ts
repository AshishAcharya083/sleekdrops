/**
 * The line a card on the board carries under its badges: the error that stopped
 * the article, why assembly sent it back, or what the approver holds it for.
 * Only an error is a failure, so only an error is red. A card has room for the
 * start of it; opening the card shows the whole.
 *
 * Pure and dependency-free so it can be unit-tested (see card-reason.test.ts).
 */
import type { ArticleSummary } from './api.ts';
import { excerpt } from './format.ts';
import type { SentBackNote } from './send-back.ts';

/** How much of a reason a card has room for. */
const CARD_REASON_CHARS = 160;

export interface CardReason {
  tone: 'red' | 'amber';
  text: string;
}

/** What the card says; null for one that nothing stopped. */
export function cardReason(
  article: Pick<ArticleSummary, 'status' | 'error' | 'approval_reason'>,
  sentBack: SentBackNote | null,
): CardReason | null {
  if (article.error) return { tone: 'red', text: excerpt(article.error, CARD_REASON_CHARS) };
  const waiting = sentBack?.reason ?? (article.status === 'waiting_approval' ? article.approval_reason : null);
  return waiting ? { tone: 'amber', text: excerpt(waiting, CARD_REASON_CHARS) } : null;
}
