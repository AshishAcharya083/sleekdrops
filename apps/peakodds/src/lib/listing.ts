// How an edition lists posts: which sport and round each post belongs to, the
// slugs of the sport and round pages, the order of every list and the counts
// the pages print. Every edition lists the posts of both editions, its own
// first (ownEditionFirst). Pure: pages pass in the posts and one build-time
// `now`, and every expiry decision goes through isEventExpired.
import type { Edition, EditionId } from '../data/editions.ts';
import { SITE_SPORTS } from '../data/site.ts';
import { isEventExpired } from './expiry.ts';
import { addCalendarDays, calendarDay, formatDayHeading, formatKickOff, plural, type DayHeading } from './format.ts';
import type { PeakOddsPost } from './posts.ts';

export interface RoundRef {
  readonly slug: string;
  readonly name: string;
}

export interface RoundListing extends RoundRef {
  /** The round's previews, own edition first, each by start time. */
  readonly previews: readonly PeakOddsPost[];
  /** The round's guides and articles, own edition first, each newest first. */
  readonly reading: readonly PeakOddsPost[];
  /** The first and last start among the round's dated posts; null when none has a start. */
  readonly startsBetween: { readonly first: Date; readonly last: Date } | null;
  /** When the last preview starts, once every preview has a start: the round's expiry scope. */
  readonly lastPreviewStartsAt: Date | null;
  /** Every preview has started. A round with no previews never expires. */
  readonly expired: boolean;
}

export interface SportListing {
  readonly slug: string;
  readonly name: string;
  /** Previews that have not started, own edition first, each by start time; previews with no start last. */
  readonly upcoming: readonly PeakOddsPost[];
  /** Previews that have started, own edition first, each most recent start first. */
  readonly expired: readonly PeakOddsPost[];
  /** Guides and articles, own edition first, each newest first. */
  readonly reading: readonly PeakOddsPost[];
  /** Newest first. */
  readonly rounds: readonly RoundListing[];
}

export interface EditionListing {
  /** Sports with posts, most posts first, then the site's other sports by name, each with an empty page. */
  readonly sports: readonly SportListing[];
  /** Every upcoming preview of both editions, by start time; groupByDay puts the edition's own first within each day. */
  readonly upcoming: readonly PeakOddsPost[];
  /** Every guide and article of both editions, own edition first, each newest first. */
  readonly reading: readonly PeakOddsPost[];
  /** The round each post is listed under, by post slug. */
  readonly roundOf: ReadonlyMap<string, RoundListing>;
  /** The slugs of the previews that have started. */
  readonly expiredSlugs: ReadonlySet<string>;
}

export interface DayGroup {
  /** The day's heading in the edition's zone, as formatDayHeading gives it; null for previews with no start. */
  readonly day: DayHeading | null;
  /** The edition's own previews first, each group by start time. */
  readonly previews: readonly PeakOddsPost[];
}

/** Within one round, previews this far apart are a later playing of a round with the same name. */
const ROUND_GAP_MS = 6 * 24 * 60 * 60 * 1000;

/** The football codes, whose events kick off; every other sport's events start. */
const FOOTBALL_CODES =
  /\b(?:football|soccer|futsal|afl|aflw|nrl|nrlw|rugby|a-league|premier league|epl|la liga|serie a|bundesliga|ligue 1|nfl|uefa|fifa|gaelic)\b/i;

const ORDINAL_TESTS = 'first|second|third|fourth|fifth|sixth';

/** Where each finals stage falls in a finals series. */
const FINAL_STAGES: ReadonlyMap<string, number> = new Map([
  ['Elimination Final', 1],
  ['Qualifying Final', 1],
  ['Quarter-final', 2],
  ['Semi-final', 3],
  ['Preliminary Final', 4],
  ['Grand Final', 5],
  ['Final', 5],
]);

/** Round names a title or tag can carry, each with its display form. Checked in order. */
const ROUND_PATTERNS: readonly { pattern: RegExp; name: (match: RegExpExecArray) => string }[] = [
  { pattern: /\b(?:round|rd)\s+(\d{1,3})\b/i, name: (match) => `Round ${Number(match[1])}` },
  { pattern: /\bmatchday\s+(\d{1,3})\b/i, name: (match) => `Matchday ${Number(match[1])}` },
  { pattern: /\bweek\s+(\d{1,2})\b/i, name: (match) => `Week ${Number(match[1])}` },
  { pattern: /\bgame\s+(\d{1,3})\b/i, name: (match) => `Game ${Number(match[1])}` },
  { pattern: new RegExp(`\\b(${ORDINAL_TESTS})\\s+test\\b`, 'i'), name: (match) => `${capitalise(match[1])} Test` },
  {
    pattern: /\b(grand|preliminary|qualifying|elimination)\s+final\b/i,
    name: (match) => `${capitalise(match[1])} Final`,
  },
  { pattern: /\b(semi|quarter)[-\s]?final\b/i, name: (match) => `${capitalise(match[1])}-final` },
];

/** 'Rugby Union' -> 'rugby-union'. Throws for a name with no letters or digits. */
export function sportSlug(sport: string): string {
  const slug = slugify(sport);
  if (slug === '') throw new Error(`PeakOdds sport '${sport}' has no letters or digits to make a URL from`);
  return slug;
}

/**
 * The fill token each of SITE_SPORTS is coloured with, by sport slug
 * ([peakodds.sport-fills]). tokens.css defines every one, and ink is the only
 * text colour on any of them.
 */
export const SPORT_FILLS: Readonly<Record<string, `--sport-${string}`>> = {
  afl: '--sport-afl',
  nrl: '--sport-nrl',
  cricket: '--sport-cricket',
  football: '--sport-football',
  'rugby-union': '--sport-rugby-union',
  basketball: '--sport-basketball',
  tennis: '--sport-tennis',
  golf: '--sport-golf',
  nfl: '--sport-nfl',
  'combat-sports': '--sport-combat-sports',
};

/** The slug of one of SITE_SPORTS, such as 'rugby-union'; null for a sport the site does not list. */
export function siteSportSlug(sport: string): string | null {
  const slug = slugify(sport);
  return Object.hasOwn(SPORT_FILLS, slug) ? slug : null;
}

/** The fill a sport is coloured with, as a CSS value: 'var(--sport-afl)', or 'var(--sport-other)' for a sport with none. */
export function sportFill(sport: string): string {
  const slug = siteSportSlug(sport);
  return `var(${slug === null ? '--sport-other' : SPORT_FILLS[slug]})`;
}

/**
 * The round a post names, from its tags first, then its title: 'Round 5',
 * 'Matchday 12', 'Week 3', 'Game 18', 'First Test', 'Grand Final',
 * 'Semi-final', or a tag that is just 'Final'. Null when it names none.
 */
export function postRound(post: Pick<PeakOddsPost, 'title' | 'tags'>): RoundRef | null {
  for (const tag of post.tags) {
    if (tag.trim().toLowerCase() === 'final') return roundRef('Final');
    const name = roundName(tag);
    if (name) return roundRef(name);
  }
  const name = roundName(post.title);
  return name ? roundRef(name) : null;
}

/**
 * Posts with the edition's own first, then the other edition's, each group in
 * the order given. A reader sees every post, the ones written for them first.
 */
export function ownEditionFirst<T extends Pick<PeakOddsPost, 'editionId'>>(posts: readonly T[], editionId: EditionId): T[] {
  return [...posts.filter((post) => post.editionId === editionId), ...posts.filter((post) => post.editionId !== editionId)];
}

/**
 * The posts of both editions as `editionId` lists them, grouped by sport and
 * round, own edition first in every list, with expiry decided at `now`.
 * `siteSports` names every sport the site covers; those with no posts are
 * listed with an empty page.
 */
export function editionListing(
  posts: readonly PeakOddsPost[],
  now: Date,
  editionId: EditionId,
  siteSports: readonly string[] = SITE_SPORTS,
): EditionListing {
  const bySport = groupBy(posts, (post) => sportSlug(post.sport));
  const roundOf = new Map<string, RoundListing>();
  const withPosts = [...bySport].map(([slug, sportPosts]) => {
    const sport = sportListing(slug, sportPosts, now, editionId);
    for (const round of sport.rounds) {
      for (const post of [...round.previews, ...round.reading]) roundOf.set(post.slug, round);
    }
    return { sport, postCount: sportPosts.length };
  });
  withPosts.sort((a, b) => b.postCount - a.postCount || compareText(a.sport.name, b.sport.name));

  const unpublishedNames = new Map<string, string>();
  for (const name of siteSports) {
    const slug = sportSlug(name);
    if (!bySport.has(slug) && !unpublishedNames.has(slug)) unpublishedNames.set(slug, name);
  }
  const unpublished = [...unpublishedNames]
    .map(([slug, name]) => sportListing(slug, [], now, editionId, name))
    .sort((a, b) => compareText(a.name, b.name));
  const sports = [...withPosts.map(({ sport }) => sport), ...unpublished];
  return {
    sports,
    upcoming: sports.flatMap((sport) => sport.upcoming).sort(byStartAscending),
    reading: ownEditionFirst(posts.filter(isReading), editionId),
    roundOf,
    expiredSlugs: new Set(sports.flatMap((sport) => sport.expired).map((post) => post.slug)),
  };
}

export function hasPosts(sport: SportListing): boolean {
  return sport.upcoming.length + sport.expired.length + sport.reading.length > 0;
}

/**
 * Fails the build when a sport page and a post page would share a URL:
 * /<edition>/<sport> and /<edition>/<slug> have the same shape. Only the
 * edition's own posts have a page under it.
 */
export function assertNoSportSlugClash(editionId: EditionId, listing: EditionListing): void {
  const postSlugs = new Set(
    listing.sports
      .flatMap(allPosts)
      .filter((post) => post.editionId === editionId)
      .map((post) => post.slug),
  );
  for (const sport of listing.sports) {
    if (postSlugs.has(sport.slug)) {
      throw new Error(
        `The PeakOdds sport page for '${sport.name}' and the post '${sport.slug}' would both be /${editionId}/${sport.slug}. Rename the post's slug.`,
      );
    }
  }
}

/**
 * Upcoming previews, given in start order, grouped by the day they start in the
 * edition's zone, with the edition's own previews first within each day.
 */
export function groupByDay(previews: readonly PeakOddsPost[], edition: Pick<Edition, 'id' | 'locale' | 'timeZone'>): DayGroup[] {
  const groups: { day: DayGroup['day']; previews: PeakOddsPost[] }[] = [];
  for (const preview of previews) {
    const day = preview.eventStartsAt ? formatDayHeading(preview.eventStartsAt, edition) : null;
    const last = groups.at(-1);
    if (last && last.day?.key === day?.key) last.previews.push(preview);
    else groups.push({ day, previews: [preview] });
  }
  return groups.map((group) => ({ day: group.day, previews: ownEditionFirst(group.previews, edition.id) }));
}

export type DayMarker = 'Today' | 'Tomorrow';

/** 'Today' or 'Tomorrow' when the calendar day `key` ('2026-12-19') is that day at `now` in the zone, otherwise null. */
export function dayMarker(key: string, now: Date, zone: Pick<Edition, 'timeZone'>): DayMarker | null {
  const today = calendarDay(now, zone);
  if (key === today) return 'Today';
  return key === addCalendarDays(today, 1) ? 'Tomorrow' : null;
}

/**
 * How many columns the home's sports cards run in above the tablet step: three
 * when that fills every row or when four would leave one card alone on the
 * last row, otherwise four.
 */
export function sportsColumns(count: number): 3 | 4 {
  return count % 3 === 0 || count % 4 === 1 ? 3 : 4;
}

/**
 * A sports-index card's counts, from the same posts its pages list: upcoming
 * previews when there are any, otherwise expired ones, then guides and articles.
 */
export function sportCounts(sport: SportListing): string[] {
  const guides = sport.reading.filter((post) => post.postType === 'guide').length;
  const articles = sport.reading.length - guides;
  return [
    sport.upcoming.length > 0
      ? `${sport.upcoming.length} upcoming`
      : sport.expired.length > 0
        ? plural(sport.expired.length, 'expired preview')
        : null,
    guides > 0 ? plural(guides, 'guide') : null,
    articles > 0 ? plural(articles, 'article') : null,
  ].filter((count): count is string => count !== null);
}

/** A round page's empty-state title: no previews yet when the round has articles, otherwise nothing at all. */
export function emptyRoundTitle(round: Pick<RoundListing, 'name' | 'reading'>): string {
  return round.reading.length > 0 ? `No ${round.name} previews yet` : `Nothing in ${round.name} yet`;
}

export interface StartWords {
  readonly upcoming: 'Kick-off' | 'Start';
  readonly started: 'Kicked off' | 'Started';
}

/** The words before a preview's start time: 'Kick-off' and 'Kicked off', or 'Start' and 'Started'. */
export function startWords(sport: string): StartWords {
  return FOOTBALL_CODES.test(sport)
    ? { upcoming: 'Kick-off', started: 'Kicked off' }
    : { upcoming: 'Start', started: 'Started' };
}

/** A ticket stub's start: the 24-hour time and the short day, as formatKickOff writes them in the edition's zone. */
export interface StubTime {
  /** '19:15' */
  readonly time: string;
  /** 'Sat 19' */
  readonly day: string;
}

const KICK_OFF_PARTS = /^(\S+) (\d{1,2}) \S+ \d{4}, (\d{2}:\d{2}) /;

/** The time and day a ticket stub prints, cut from formatKickOff so the stub and its when line always agree. */
export function ticketStubTime(at: Date, edition: Pick<Edition, 'locale' | 'timeZone'>): StubTime {
  const kickOff = formatKickOff(at, edition);
  const parts = KICK_OFF_PARTS.exec(kickOff);
  if (!parts) throw new Error(`Cannot read a ticket stub's time and day from '${kickOff}'`);
  const [, weekday, day, time] = parts;
  return { time, day: `${weekday} ${day}` };
}

/** A sport's name inside a sentence: 'all football', but 'all AFL'. */
export function sportInSentence(name: string): string {
  return name === name.toUpperCase() ? name : name.toLowerCase();
}

function sportListing(
  slug: string,
  posts: readonly PeakOddsPost[],
  now: Date,
  editionId: EditionId,
  name = posts[0]?.sport ?? slug,
): SportListing {
  const previews = posts.filter((post) => post.postType === 'preview');
  const upcoming = previews.filter((post) => !isEventExpired(post.eventStartsAt, now)).sort(byStartAscending);
  const expired = previews.filter((post) => isEventExpired(post.eventStartsAt, now)).sort((a, b) => byStartAscending(b, a));
  return {
    slug,
    name,
    upcoming: ownEditionFirst(upcoming, editionId),
    expired: ownEditionFirst(expired, editionId),
    reading: ownEditionFirst(posts.filter(isReading), editionId),
    rounds: sportRounds(posts, now, editionId),
  };
}

/**
 * The sport's rounds, newest first, from its previews and articles; guides are
 * evergreen and belong to no round. Posts naming the same round are one round
 * unless their starts are more than ROUND_GAP_MS apart, which makes them a
 * later playing (next season's Round 5, another tournament's Final): the first
 * keeps the plain slug and each later one adds its year.
 */
function sportRounds(posts: readonly PeakOddsPost[], now: Date, editionId: EditionId): RoundListing[] {
  const byRound = new Map<string, { ref: RoundRef; posts: PeakOddsPost[] }>();
  for (const post of posts) {
    if (post.postType === 'guide') continue;
    const ref = postRound(post);
    if (!ref) continue;
    const group = byRound.get(ref.slug) ?? { ref, posts: [] };
    group.posts.push(post);
    byRound.set(ref.slug, group);
  }

  const placed: PlacedRound[] = [];
  const taken = new Set<string>();
  for (const { ref, posts: roundPosts } of byRound.values()) {
    for (const [index, playing] of playings(roundPosts).entries()) {
      const slug = index === 0 ? ref.slug : uniqueSlug(`${ref.slug}-${new Date(playing.first).getUTCFullYear()}`, taken);
      taken.add(slug);
      placed.push({
        round: roundListing({ slug, name: ref.name }, playing.posts, now, editionId),
        latest: playing.last,
        dated: playing.dated,
        sequence: roundSequence(ref.name),
      });
    }
  }
  return placed
    .map((round) => ({ round: round.round, at: trailTime(round, placed) }))
    .sort((a, b) => b.at - a.at || compareText(a.round.slug, b.round.slug))
    .map(({ round }) => round);
}

interface Playing {
  first: number;
  last: number;
  /** Whether first and last are starts; otherwise they are published days. */
  dated: boolean;
  posts: PeakOddsPost[];
}

interface RoundSequence {
  /** 'Round', 'Matchday', 'Test', 'Finals'. */
  readonly series: string;
  readonly number: number;
}

interface PlacedRound {
  readonly round: RoundListing;
  readonly latest: number;
  readonly dated: boolean;
  readonly sequence: RoundSequence | null;
}

/**
 * When a round sits in the newest-first trail. A round with starts sits at its
 * last one. A round with none, such as one only an article names so far, sits
 * just after the highest-numbered dated round of its series below it, or just
 * before the lowest-numbered one above it, so it stays in round order; with
 * neither it sits at its newest published day.
 */
function trailTime(round: PlacedRound, rounds: readonly PlacedRound[]): number {
  if (round.dated || !round.sequence) return round.latest;
  const { series, number } = round.sequence;
  const siblings = rounds.flatMap((other) =>
    other.dated && other.sequence?.series === series ? [{ latest: other.latest, number: other.sequence.number }] : [],
  );
  const below = nearestOfNumber(siblings.filter((other) => other.number < number), Math.max, round.latest);
  if (below) return below.latest + (number - below.number);
  const above = nearestOfNumber(siblings.filter((other) => other.number > number), Math.min, round.latest);
  if (above) return above.latest - (above.number - number);
  return round.latest;
}

/** The round numbered `pick` of them all; of several playings with that number, the one nearest `at`. */
function nearestOfNumber<T extends { readonly latest: number; readonly number: number }>(
  rounds: readonly T[],
  pick: (...numbers: number[]) => number,
  at: number,
): T | undefined {
  if (rounds.length === 0) return undefined;
  const number = pick(...rounds.map((round) => round.number));
  return rounds
    .filter((round) => round.number === number)
    .reduce((best, round) => (Math.abs(round.latest - at) < Math.abs(best.latest - at) ? round : best));
}

/** A round name's place in its series: 'Round 6' is Round number 6, 'Second Test' is Test number 2. */
function roundSequence(name: string): RoundSequence | null {
  const numbered = /^(Round|Matchday|Week|Game) (\d+)$/.exec(name);
  if (numbered) return { series: numbered[1], number: Number(numbered[2]) };
  const test = /^(\w+) Test$/.exec(name);
  if (test) return { series: 'Test', number: ORDINAL_TESTS.split('|').indexOf(test[1].toLowerCase()) + 1 };
  const stage = FINAL_STAGES.get(name);
  return stage === undefined ? null : { series: 'Finals', number: stage };
}

/**
 * Splits one round name's posts into separate playings by their starts. A post
 * with no start joins the playing nearest its published day, or forms one of
 * its own when no post of the round has a start.
 */
function playings(posts: readonly PeakOddsPost[]): Playing[] {
  const dated = posts.filter((post) => post.eventStartsAt !== null).sort(byStartAscending);
  const result: Playing[] = [];
  for (const post of dated) {
    const at = startTime(post);
    const current = result.at(-1);
    if (current && at - current.last <= ROUND_GAP_MS) {
      current.last = at;
      current.posts.push(post);
    } else {
      result.push({ first: at, last: at, dated: true, posts: [post] });
    }
  }

  const undated = posts.filter((post) => post.eventStartsAt === null);
  if (result.length === 0 && undated.length > 0) {
    const days = undated.map(publishedTime);
    return [{ first: Math.min(...days), last: Math.max(...days), dated: false, posts: [...undated] }];
  }
  for (const post of undated) {
    const day = publishedTime(post);
    const nearest = result.reduce((best, playing) =>
      distanceTo(day, playing) < distanceTo(day, best) ? playing : best,
    );
    nearest.posts.push(post);
  }
  return result;
}

function roundListing(ref: RoundRef, posts: readonly PeakOddsPost[], now: Date, editionId: EditionId): RoundListing {
  const previews = posts.filter((post) => post.postType === 'preview').sort(byStartAscending);
  const starts = posts.flatMap((post) => (post.eventStartsAt ? [post.eventStartsAt.getTime()] : []));
  const previewStarts = previews.map((post) => post.eventStartsAt);
  const allPreviewsDated = previewStarts.length > 0 && previewStarts.every((start) => start !== null);
  const lastPreviewStartsAt = allPreviewsDated ? previews[previews.length - 1].eventStartsAt : null;
  return {
    ...ref,
    previews: ownEditionFirst(previews, editionId),
    reading: ownEditionFirst(posts.filter(isReading).sort(byListingOrder), editionId),
    startsBetween:
      starts.length > 0 ? { first: new Date(Math.min(...starts)), last: new Date(Math.max(...starts)) } : null,
    lastPreviewStartsAt,
    expired: lastPreviewStartsAt !== null && isEventExpired(lastPreviewStartsAt, now),
  };
}

function allPosts(sport: SportListing): PeakOddsPost[] {
  return [...sport.upcoming, ...sport.expired, ...sport.reading];
}

function isReading(post: PeakOddsPost): boolean {
  return post.postType === 'guide' || post.postType === 'article';
}

function roundName(text: string): string | null {
  for (const { pattern, name } of ROUND_PATTERNS) {
    const match = pattern.exec(text);
    if (match) return name(match);
  }
  return null;
}

function roundRef(name: string): RoundRef {
  return { slug: slugify(name), name };
}

function slugify(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function uniqueSlug(slug: string, taken: ReadonlySet<string>): string {
  if (!taken.has(slug)) return slug;
  for (let suffix = 2; ; suffix++) {
    if (!taken.has(`${slug}-${suffix}`)) return `${slug}-${suffix}`;
  }
}

function capitalise(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function startTime(post: PeakOddsPost): number {
  return post.eventStartsAt?.getTime() ?? Number.POSITIVE_INFINITY;
}

function publishedTime(post: PeakOddsPost): number {
  return Date.parse(`${post.pubDate}T00:00:00Z`);
}

function distanceTo(at: number, playing: Playing): number {
  if (at < playing.first) return playing.first - at;
  return Math.max(0, at - playing.last);
}

/** By start, earliest first; posts with no start after those with one; then by slug. */
function byStartAscending(a: PeakOddsPost, b: PeakOddsPost): number {
  return startTime(a) - startTime(b) || compareText(a.slug, b.slug);
}

/** Newest published day first, then by slug: the order loadPosts returns. */
function byListingOrder(a: PeakOddsPost, b: PeakOddsPost): number {
  return compareText(b.pubDate, a.pubDate) || compareText(a.slug, b.slug);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    groups.set(name, [...(groups.get(name) ?? []), item]);
  }
  return groups;
}
