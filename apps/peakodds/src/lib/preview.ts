// The match preview page's model: what the page shows for a preview post at a
// given moment. `now` is passed in, so a build decides expiry with its own
// clock and tests with a fixed one; the browser re-checks pages built before
// kick-off through the expiry markup SiteLayout's script reads.
import { editionHref, type Edition } from '../data/editions.ts';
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

/** A post's canonical address on the site: 'https://puntergang.com/au/<slug>'. */
export function postCanonicalUrl(post: Pick<PeakOddsPost, 'editionId' | 'slug'>, site: URL): string {
  return new URL(editionHref(post.editionId, post.slug), site).href;
}

/** A post's BreadcrumbList: its edition home, its sport's page, then the post itself. */
export function postBreadcrumbStructuredData(
  post: Pick<PeakOddsPost, 'title' | 'sport' | 'editionId' | 'slug'>,
  edition: Pick<Edition, 'id' | 'name'>,
  site: URL,
): Record<string, unknown> {
  const crumbs = [
    { name: `${SITE_NAME} ${edition.name}`, url: new URL(editionHref(edition.id), site).href },
    { name: post.sport, url: new URL(editionHref(edition.id, sportSlug(post.sport)), site).href },
    { name: post.title, url: postCanonicalUrl(post, site) },
  ];
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, index) => ({ '@type': 'ListItem', position: index + 1, name: crumb.name, item: crumb.url })),
  };
}

/** JSON for a <script type="application/ld+json">, with '<' escaped so no value can close the script. */
export function jsonLdText(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}
