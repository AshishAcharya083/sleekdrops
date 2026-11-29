// The match preview page's model: what the page shows for a preview post at a
// given moment. `now` is passed in, so a build decides expiry with its own
// clock and tests with a fixed one; the browser re-checks pages built before
// kick-off through the expiry markup SiteLayout's script reads.
import type { Edition } from '../data/editions.ts';
import { isEventExpired } from './expiry.ts';
import { picksIn, splitPreviewBody, type PreviewSegment, type RecognisedPick } from './picks.ts';
import type { PeakOddsPost } from './posts.ts';

export type StartLabel = 'Kick-off' | 'Start';

export interface PreviewModel {
  readonly expired: boolean;
  /** 'Kick-off' for the football codes, 'Start' for every other sport. */
  readonly startLabel: StartLabel;
  readonly segments: readonly PreviewSegment[];
  /** Every recognised pick, in body order; empty when the picks table fell back to a plain table. */
  readonly picks: readonly RecognisedPick[];
  /** The sport as it reads mid-sentence: 'football', 'rugby union', 'AFL'. */
  readonly sportInSentence: string;
}

const FOOTBALL_CODES =
  /\b(?:football|soccer|futsal|afl|aflw|nrl|nrlw|rugby|a-league|premier league|epl|la liga|serie a|bundesliga|ligue 1|nfl|uefa|fifa|gaelic)\b/i;

export function buildPreview(post: PeakOddsPost, now: Date): PreviewModel {
  const segments = splitPreviewBody(post);
  return {
    expired: isEventExpired(post.eventStartsAt, now),
    startLabel: FOOTBALL_CODES.test(post.sport) ? 'Kick-off' : 'Start',
    segments,
    picks: picksIn(segments),
    sportInSentence: post.sport
      .split(' ')
      .map((word) => (/^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word))
      .join(' '),
  };
}

/** Article structured data for any post, from its own fields. */
export function articleStructuredData(
  post: Pick<PeakOddsPost, 'title' | 'description' | 'author' | 'pubDate' | 'updatedDate'>,
  edition: Pick<Edition, 'locale'>,
  canonicalUrl: string,
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: post.title,
    description: post.description || post.title,
    author: { '@type': 'Organization', name: post.author },
    datePublished: post.pubDate,
    dateModified: post.updatedDate ?? post.pubDate,
    inLanguage: edition.locale,
    mainEntityOfPage: canonicalUrl,
    publisher: { '@type': 'Organization', name: 'PeakOdds' },
  };
}

/** JSON for a <script type="application/ld+json">, with '<' escaped so no value can close the script. */
export function jsonLdText(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}
