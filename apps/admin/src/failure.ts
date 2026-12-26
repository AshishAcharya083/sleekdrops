/**
 * What a failed card says about itself, in the one line an operator reads
 * before deciding whether to open it.
 *
 * The pipeline classifies every stage failure (agent pipeline/failures.ts) and
 * auto-retries the transient ones. By the time a card is on the board as
 * failed, the interesting question is no longer "did it fail" - the red status
 * badge already says so - it is "does this need me, another topic, or just
 * running again, now or later". That is the whole job of this badge.
 *
 * Pure and dependency-free so it can be unit-tested (see failure.test.ts).
 */

export interface FailureNote {
  /** The imperative: what this failure asks of the operator. */
  label: string;
  /** Label plus the attempt count - the one-line badge on the board. */
  badge: string;
  /** A badge colour class the stylesheet already defines. */
  tone: 'red' | 'amber' | 'gray';
  /** The hover explanation - the part that tells an operator what to do. */
  title: string;
}

interface FailedArticle {
  status: string;
  failure_class: string | null;
  stage_attempts: number;
}

/**
 * What becomes of a stopped article without anybody's help. Mirrors
 * apps/agent/src/pipeline/dailyArticles.ts (START_GAP_HOURS, MAX_ARTICLE_ATTEMPTS).
 */
export const RUN_AGAIN_BY_ITSELF =
  'An article the site started itself is run again after an hour, up to 3 attempts.';

/**
 * And of one the web search stopped. Mirrors
 * apps/agent/src/pipeline/dailyArticles.ts (SEARCH_GAP_HOURS, RETRY_WINDOW_HOURS).
 */
const RUN_AGAIN_AFTER_OUTAGE = 'An article the site started itself is run again every 3 hours, for up to a day.';

export function failureNote(article: FailedArticle): FailureNote | null {
  if (article.status !== 'failed') return null;

  const attempts = article.stage_attempts ?? 0;
  const tried = attempts > 1 ? ` · ${attempts} attempts` : '';

  switch (article.failure_class) {
    case 'transient':
      return {
        label: 'retry it',
        badge: `retry it${tried}`,
        tone: 'amber',
        title:
          'A model or network fault, not a problem with the article: malformed JSON, a timeout, ' +
          'a dropped connection or a throttled provider. ' +
          (attempts > 1 ? 'The pipeline already retried it and kept hitting the same fault. ' : '') +
          `Running it again is usually all it needs. ${RUN_AGAIN_BY_ITSELF}`,
      };
    case 'outage':
      return {
        label: 'retry it later',
        badge: `retry it later${tried}`,
        tone: 'amber',
        title:
          'The web search was down, which says nothing about the topic. Running it again works once the ' +
          `search is back. ${RUN_AGAIN_AFTER_OUTAGE}`,
      };
    case 'content':
      return {
        label: 'try another topic',
        badge: `try another topic${tried}`,
        tone: 'gray',
        title:
          'The article itself was turned down: not enough evidence for the topic, no product to ' +
          'link, or a draft that kept failing its checks. It was not retried because another run ' +
          'reaches the same verdict. A site that starts its own articles picks another topic by itself.',
      };
    case 'genuine':
      return {
        label: 'needs a human',
        badge: `needs a human${tried}`,
        tone: 'red',
        title:
          'Something is wrong that another run does not clear, such as a missing credential, so it ' +
          `was not retried. Read the message, fix what it names, then retry the stage. ${RUN_AGAIN_BY_ITSELF}`,
      };
    // A card that failed before the taxonomy existed carries no class. Say
    // nothing rather than guess at it - the error message is still there.
    default:
      return null;
  }
}

/** The board pill for a failed card, in the shape ToneBadge draws. */
export function failureBadge(
  article: FailedArticle,
): { tone: FailureNote['tone']; label: string; title: string } | null {
  const note = failureNote(article);
  return note && { tone: note.tone, label: note.badge, title: note.title };
}
