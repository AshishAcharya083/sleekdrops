/**
 * The selected platform: which blog every request, list and setting in the
 * panel belongs to. The agent scopes each admin route by the X-Platform header
 * and has no default, so the panel always names one - the operator's choice,
 * or the first platform GET /api/platforms returns when there is none.
 *
 * The choice is held in memory per browser tab and only persisted to
 * localStorage, so a second tab switched to another platform cannot change
 * which platform this tab's requests are sent for.
 *
 * Pure and dependency-free on purpose: it is unit-tested in isolation (see
 * platform.test.ts), the same way stages.ts and channels.ts are.
 */

/**
 * The panel's own name. The "platforms" GET /api/platforms lists are the
 * sites it runs (SleekDrops, PeakOdds); Hulaki is the one platform behind
 * them all, so the tab title and header never change with the selection.
 */
export const PLATFORM_NAME = 'Hulaki';

export const PLATFORM_HEADER = 'X-Platform';

/** Matches the panel's other `sleekdrops_*` localStorage keys. */
export const PLATFORM_STORAGE_KEY = 'sleekdrops_platform';

/** The one route the panel calls before it knows which platform it is on. */
export const PLATFORMS_PATH = '/api/platforms';

/**
 * How a platform earns from its /go/ links: 'amazon' through Amazon links built
 * from the research, 'betting' only through links staff attached, 'none' not at all.
 *
 * Mirrors apps/agent/src/platform/types.ts (MONETISATION_MODES), pinned on both
 * sides by a test of the same literal list.
 */
export const MONETISATION_MODES = ['amazon', 'betting', 'none'] as const;
export type MonetisationMode = (typeof MONETISATION_MODES)[number];

/** One edition of a platform, as GET /api/platforms reports it. */
export interface EditionInfo {
  id: string;
  name: string;
  /** IANA zone the edition's event times are entered and shown in. */
  time_zone: string;
  /** BCP 47, e.g. en-AU or en-GB. */
  locale: string;
  /** ISO 4217, or null for an edition that quotes no currency amounts. */
  currency: string | null;
}

/** One deployed copy of a platform's site, as GET /api/platforms reports it. */
export interface SiteLink {
  /** The copy's origin with no trailing slash; null while the agent has none configured. */
  url: string | null;
  /**
   * The git branch the copy deploys from. A plain string on purpose: the agent
   * types it as its SiteBranch union and owns the names, so the panel shows
   * whatever branch the reply carries and never restates main or develop.
   */
  branch: string;
}

/**
 * The live and development copies of a platform's site.
 * Mirrors apps/agent/src/platform/publishTarget.ts (siteLinks), pinned on that
 * side by api/platform.db.test.ts and on this one by platform.test.ts.
 */
export interface SiteLinks {
  production: SiteLink;
  development: SiteLink;
}

export interface PlatformInfo {
  id: string;
  name: string;
  monetisation: MonetisationMode;
  /** The platform's distribution_enabled setting; a missing row reads false. */
  distribution_enabled: boolean;
  /** Whether the platform offers automatic deals (the agent's offersDeals). */
  deals_enabled: boolean;
  /** The origin its articles live on, with no trailing slash; null while the agent has none configured. */
  site_url: string | null;
  links: SiteLinks;
  categories: string[];
  post_types: string[];
  editions: EditionInfo[];
}

/** GET /api/platforms */
export interface PlatformList {
  platforms: PlatformInfo[];
}

/** The X-Platform header a request carries, if any. */
export function platformHeaders(
  path: string,
  method: string,
  platformId: string | null,
): Record<string, string> {
  const route = path.split(/[?#]/)[0];
  if (method.toUpperCase() === 'GET' && route === PLATFORMS_PATH) return {};
  return platformId ? { [PLATFORM_HEADER]: platformId } : {};
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type PlatformListener = (platformId: string) => void;

export interface PlatformSelection {
  get(): string | null;
  /**
   * Make `platformId` the selected platform: persist it and tell every
   * subscriber, so cached data from the previous platform is dropped. Returns
   * false when it was already selected and nothing changed.
   */
  select(platformId: string): boolean;
  subscribe(listener: PlatformListener): () => void;
}

export function createPlatformSelection(storage: KeyValueStore): PlatformSelection {
  let current = storage.getItem(PLATFORM_STORAGE_KEY) || null;
  const listeners = new Set<PlatformListener>();
  return {
    get: () => current,
    select(platformId) {
      if (platformId === current) return false;
      current = platformId;
      storage.setItem(PLATFORM_STORAGE_KEY, platformId);
      for (const listener of [...listeners]) listener(platformId);
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The platform the panel opens on: the remembered one while the agent still
 * lists it, otherwise the first one listed. Null only when there are none.
 */
export function resolveSelection(
  platforms: readonly PlatformInfo[],
  storedId: string | null,
): PlatformInfo | null {
  return platforms.find((p) => p.id === storedId) ?? platforms[0] ?? null;
}

/** Offers are Amazon affiliate destinations, so only an Amazon platform has them. */
export const offersEnabled = (platform: PlatformInfo): boolean => platform.monetisation === 'amazon';

export const channelsEnabled = (platform: PlatformInfo): boolean => platform.distribution_enabled;

/** Betting links are the /go/ links staff manage by hand, so only a betting platform has them. */
export const bettingLinksEnabled = (platform: PlatformInfo): boolean => platform.monetisation === 'betting';

/** Deals are found and checked by the agent, so only a platform it offers them on has them. */
export const dealsEnabled = (platform: PlatformInfo): boolean => platform.deals_enabled === true;

/**
 * What the platform's scout queries do. The agent keeps a query to the period
 * it names, except on a betting platform, where the words are about the match.
 * Mirrors apps/agent/src/tools/webSearch.ts (NAMED_PERIODS) and
 * apps/agent/src/agents/topicScout.ts (runTopicScout).
 */
export function scoutQueriesHint(platform: PlatformInfo): string {
  const order = "Searched for every edition, before that edition's own queries below.";
  if (platform.monetisation === 'betting') return order;
  return `${order} In both, a query that says "this week", "this weekend" or "right now" gets pages from the last week only, and one that says "this month" from the last month. Older pages are used only when that finds none or fails.`;
}

/**
 * The tabs the selected platform shows: Channels only while it distributes,
 * Betting links only while it earns through betting links, Deals only where
 * it offers deals.
 */
export function visibleTabs<T extends string>(tabs: readonly T[], platform: PlatformInfo): T[] {
  return tabs.filter(
    (tab) =>
      (tab !== 'Channels' || channelsEnabled(platform)) &&
      (tab !== 'Betting links' || bettingLinksEnabled(platform)) &&
      (tab !== 'Deals' || dealsEnabled(platform)),
  );
}

export function findEdition(platform: PlatformInfo, editionId: string | null | undefined): EditionInfo | null {
  return platform.editions.find((e) => e.id === editionId) ?? null;
}

/** An event-bound piece whose kick-off has passed. */
export function isEventExpired(eventStartsAt: string | null | undefined, now: number = Date.now()): boolean {
  if (!eventStartsAt) return false;
  const startsAt = Date.parse(eventStartsAt);
  return Number.isFinite(startsAt) && startsAt <= now;
}

/** An event time as the edition's readers see it, zone always named. */
export function fmtEventTime(iso: string, edition: Pick<EditionInfo, 'time_zone' | 'locale'> | null): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const timeZone = edition?.time_zone ?? 'UTC';
  try {
    return new Intl.DateTimeFormat(edition?.locale, {
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

// Same reading as apps/agent/src/agents/context.ts (editionToday), which the
// agent's earliestEndsOn dates an offer against: both tests pin the same
// literals (apps/agent/src/db/bettingLinks.test.ts and platform.test.ts).
/** Today in the edition's zone, as 'YYYY-MM-DD'. */
export function editionToday(edition: Pick<EditionInfo, 'time_zone'>, now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: edition.time_zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A stored calendar day ('YYYY-MM-DD') as the edition's readers write it, such
 * as '31 Jan 2027'. The day is a date, not an instant, so it is read and
 * formatted in UTC: no zone can move it to the day before.
 */
export function fmtCalendarDay(day: string, edition: Pick<EditionInfo, 'locale'> | null): string {
  const m = CALENDAR_DAY.exec(day);
  if (!m) return day;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat(edition?.locale ?? 'en-AU', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Minutes east of UTC that `timeZone` is at the instant `ms`. */
function zoneOffsetMinutes(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const field = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const wallAsUtc = Date.UTC(
    field('year'),
    field('month') - 1,
    field('day'),
    field('hour'),
    field('minute'),
    field('second'),
  );
  return Math.round((wallAsUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM-DDTHH:mm` of the instant as `offsetMinutes` reads it. */
function wallTime(ms: number, offsetMinutes: number): string {
  const d = new Date(ms + offsetMinutes * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/**
 * A `<input type="datetime-local">` value, read as wall time in the edition's
 * zone, as ISO 8601 with that zone's offset - what the API takes for
 * event_starts_at. Null for an empty or malformed value.
 */
export function zonedInputToIso(value: string, timeZone: string): string | null {
  const m = WALL_TIME.exec(value.trim());
  if (!m) return null;
  const wallAsUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  // The offset depends on the instant, which depends on the offset: one
  // correction settles it everywhere except inside a daylight-saving gap,
  // where the wall time does not exist and the later reading is taken.
  let offset = zoneOffsetMinutes(wallAsUtc, timeZone);
  offset = zoneOffsetMinutes(wallAsUtc - offset * 60_000, timeZone);
  const instant = wallAsUtc - offset * 60_000;
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${wallTime(instant, offset)}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** The inverse: an ISO instant as a datetime-local value in `timeZone`. */
export function isoToZonedInput(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return wallTime(ms, zoneOffsetMinutes(ms, timeZone));
}

/**
 * Where a published slug lives on the platform's site, or null when the agent
 * has no site URL for it - the slug then renders as text, never as a link to
 * the wrong site.
 * Mirrors apps/agent/src/distribution/queue.ts (articleUrl), pinned by the
 * same examples in platform.test.ts and queue.test.ts.
 */
export function siteArticleUrl(platform: Pick<PlatformInfo, 'site_url'> & { id?: string }, slug: string, edition?: string | null): string | null {
  // Falsy, not just null: an agent deployed before site_url existed omits it.
  if (!platform.site_url) return null;
  if (platform.id === 'peakodds') {
    return edition === 'au' || edition === 'global' ? `${platform.site_url}/${edition}/${slug}` : null;
  }
  return `${platform.site_url}/blog/${slug}`;
}

/**
 * A deal's page on the platform's live site - the route of
 * apps/sleekdrops/src/pages/deals/[slug].astro - or null when the agent has no
 * site URL for it, so the slug renders as text, never as a link to the wrong site.
 */
export function siteDealUrl(platform: Pick<PlatformInfo, 'site_url'>, slug: string): string | null {
  if (!platform.site_url) return null;
  return `${platform.site_url}/deals/${slug}`;
}

// Mirrors apps/peakodds/src/lib/advertise.ts (advertiseHref): the site builds
// its Advertise page at /<edition>/advertise. Both sides' tests pin the same literals.
/**
 * The first edition's Advertise page on the site's live address, or null when
 * the agent has no site URL for it, the site is not PunterGang, or it has no editions.
 */
export function siteAdvertiseUrl(platform: Pick<PlatformInfo, 'site_url' | 'editions'> & { id?: string }): string | null {
  const edition = platform.editions[0];
  if (!platform.site_url || platform.id !== 'peakodds' || !edition) return null;
  return `${platform.site_url}/${edition.id}/advertise`;
}
