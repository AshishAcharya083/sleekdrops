// The match preview page's model: what the page shows for a preview post at a
// given moment. `now` is passed in, so a build decides expiry with its own
// clock and tests with a fixed one; the browser re-checks pages built before
// kick-off through the expiry markup SiteLayout's script reads.
import type { Edition } from '../data/editions.ts';
import { BYLINE_NAME, SITE_NAME } from '../data/site.ts';
import { isEventExpired } from './expiry.ts';
import { sportInSentence, sportSlug, startWords, type StartWords } from './listing.ts';
import { picksIn, splitPreviewBody, type PreviewSegment, type RecognisedPick } from './picks.ts';
import type { PeakOddsPost } from './posts.ts';

export type StartLabel = StartWords['upcoming'];

export interface PreviewModel {
  readonly expired: boolean;
  /** 'Kick-off' for the football codes, 'Start' for every other sport. */
  readonly startLabel: StartLabel;
  readonly segments: readonly PreviewSegment[];
  /** Every recognised pick, in body order; empty when the picks table fell back to a plain table. */
  readonly picks: readonly RecognisedPick[];
  /** The sport as it reads mid-sentence: 'football', 'rugby union', 'AFL'. */
  readonly sportInSentence: string;
  /** The post's sport page slug, where its current previews are listed. */
  readonly sportSlug: string;
}

export function buildPreview(post: PeakOddsPost, now: Date): PreviewModel {
  const segments = splitPreviewBody(post);
  return {
    expired: isEventExpired(post.eventStartsAt, now),
    startLabel: startWords(post.sport).upcoming,
    segments,
    picks: picksIn(segments),
    sportInSentence: sportInSentence(post.sport),
    sportSlug: sportSlug(post.sport),
  };
}

/** Article structured data for any post, from its own fields. */
export function articleStructuredData(
  post: Pick<PeakOddsPost, 'title' | 'description' | 'pubDate' | 'updatedDate'>,
  edition: Pick<Edition, 'locale'>,
  canonicalUrl: string,
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: post.title,
    description: post.description || post.title,
    author: { '@type': 'Organization', name: BYLINE_NAME },
    datePublished: post.pubDate,
    dateModified: post.updatedDate ?? post.pubDate,
    inLanguage: edition.locale,
    mainEntityOfPage: canonicalUrl,
    publisher: { '@type': 'Organization', name: SITE_NAME },
  };
}

/** JSON for a <script type="application/ld+json">, with '<' escaped so no value can close the script. */
export function jsonLdText(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}
