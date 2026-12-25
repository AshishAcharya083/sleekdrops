// The lastmod the sitemap gives each page, by site path, so crawlers can tell
// which pages changed since they last read them. A post's is its updated or
// published day; a listing's (edition home, sport, round) the newest of the
// posts it lists, which are both editions' posts. Pages built from code alone take FIXED_PAGES_UPDATED, and a
// best-betting-apps page the day its countries were last checked. A path with
// no entry gets no lastmod, which the built-site check refuses.
import { BETTING_COUNTRIES, type BettingCountry } from '../data/betting-apps.ts';
import { EDITIONS, editionHref } from '../data/editions.ts';
import { FIXED_PAGES_UPDATED } from '../data/site.ts';
import { TRUST_PAGES } from '../data/trust-pages.ts';
import { advertiseHref } from './advertise.ts';
import { bettingAppsPageHref, bettingAppsPages, lastCheckedSpan } from './betting-app-pages.ts';
import { calculatorHref, calculatorRoutes } from './calculator-pages.ts';
import { editionListing } from './listing.ts';
import type { PeakOddsPost } from './posts.ts';

/** 'YYYY-MM-DD' by site path, such as '/au/afl', for every page the site builds from these posts. */
export function sitemapLastmods(
  posts: readonly PeakOddsPost[],
  now: Date,
  countries: readonly BettingCountry[] = BETTING_COUNTRIES,
): ReadonlyMap<string, string> {
  const lastmods = new Map<string, string>();
  for (const edition of EDITIONS) {
    for (const post of posts.filter((candidate) => candidate.editionId === edition.id)) {
      lastmods.set(editionHref(edition.id, post.slug), postLastmod(post));
    }
    lastmods.set(editionHref(edition.id), listingLastmod(posts));
    for (const sport of editionListing(posts, now, edition.id).sports) {
      lastmods.set(editionHref(edition.id, sport.slug), listingLastmod([...sport.upcoming, ...sport.expired, ...sport.reading]));
      for (const round of sport.rounds) {
        lastmods.set(editionHref(edition.id, sport.slug, round.slug), listingLastmod([...round.previews, ...round.reading]));
      }
    }
    for (const page of TRUST_PAGES) lastmods.set(editionHref(edition.id, page.id), FIXED_PAGES_UPDATED);
    lastmods.set(advertiseHref(edition.id), FIXED_PAGES_UPDATED);
  }
  for (const { edition, page } of calculatorRoutes()) lastmods.set(calculatorHref(edition.id, page), FIXED_PAGES_UPDATED);
  for (const page of bettingAppsPages(countries)) {
    lastmods.set(bettingAppsPageHref(page), page.kind === 'all' ? lastCheckedSpan(countries).last : page.country.lastChecked);
  }
  return lastmods;
}

function postLastmod(post: Pick<PeakOddsPost, 'pubDate' | 'updatedDate'>): string {
  return post.updatedDate ?? post.pubDate;
}

/** The newest of the posts' lastmods; FIXED_PAGES_UPDATED for a listing with no posts yet. */
function listingLastmod(posts: readonly Pick<PeakOddsPost, 'pubDate' | 'updatedDate'>[]): string {
  return posts.map(postLastmod).reduce((newest, day) => (day > newest ? day : newest), '') || FIXED_PAGES_UPDATED;
}
