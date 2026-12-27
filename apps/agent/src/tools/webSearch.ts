// Web and image search for every stage that reads the live web: the topic
// scout, the researcher, the keyword strategist, Claude's web_search tool and
// the image agent. Web access answers first, and the agent's own SearXNG
// service ([agent.web-search]) when it cannot, so a fact a model checks is
// looked up the same way research looked it up. Only an image search kept to
// sites starts at SearXNG, which asks those sites' own searches.
import { z } from 'zod';
import { config } from '../config.js';
import { atMostAtOnce } from '../lib/atMostAtOnce.js';
import { withDeadline } from '../lib/deadline.js';
import { errorText } from '../lib/errorText.js';
import { excerpt } from '../lib/excerpt.js';
import { httpStatusError } from '../lib/httpStatusError.js';
import { createLogger } from '../lib/log.js';
import { MissingConfigError } from '../lib/missingConfigError.js';
import { plural } from '../lib/plural.js';
import { siteUrl } from '../lib/siteUrl.js';
import { sleep } from '../lib/sleep.js';
import { SECOND_MS } from '../lib/timeUnits.js';
import { publishedDay, type SearchCategory, type SearchPeriod, type WebAccess, webAccess } from './webAccess.js';
import type { PageRead } from './webpage.js';
import { notePeriodSearch, noteSearch, noteWebAccessTrouble } from './webUse.js';

/**
 * Matches webpage.ts. A SearXNG search is one HTTP call inside a stage that is
 * otherwise waiting on a model, and a search that hung would take the whole
 * stage with it.
 */
const SEARCH_TIMEOUT_MS = 15_000;
const SEARCH_SERVICE = 'SearXNG';
const SEARCHES_AT_ONCE = 3;
const LONGEST_TURN_MS = 60 * SECOND_MS;
const RESULTS_ASKED_FOR = 10;
/**
 * The words a query names a period with, the shorter period first. Mirrors
 * apps/admin/src/platform.ts (scoutQueriesHint), which explains them to an admin.
 */
const NAMED_PERIODS: ReadonlyArray<readonly [RegExp, SearchPeriod]> = [
  [/\b(?:this\s+week(?:end)?s?|right\s+now)\b/i, 'week'],
  [/\bthis\s+months?\b/i, 'month'],
];
/** How much of a result's snippet a search listing quotes. */
const SNIPPET_CHARS = 400;
/** How much of SearXNG's list of engines that failed an empty search quotes. */
const FAILED_ENGINES_CHARS = 300;

const log = createLogger('web-search');
const searchTurn = atMostAtOnce(SEARCHES_AT_ONCE);

export interface SearchHit {
  title: string;
  url: string;
  content: string;
  /** The day the result is dated, YYYY-MM-DD, or only its month or year when no more is known. */
  published?: string;
  /** What a caller read from the page itself: the parts of its text the caller chose, on one line. Absent when only the snippet is known. */
  page?: Pick<PageRead, 'text' | 'readAt'>;
}

export interface SerpRead {
  query: string;
  /** Ranked organic results - the closest thing to reading the SERP. */
  results: SearchHit[];
  /** Set when the search failed, which says nothing about what there is to find. */
  failed?: true;
  /** The setting it failed for, when there is no search service to ask. */
  missing?: MissingConfigError;
}

export interface ImageHit {
  /** The full image. */
  url: string;
  /** Its title, then its caption: a photo library's titles are often a machine's, and only the photographer's caption is right. */
  description: string;
  /** The page the image is on. */
  page: string;
}

/** A site an image search keeps to. */
export interface ImageSite {
  site: string;
  /** The SearXNG engine that asks the site's own search, switched on in apps/searxng/settings.yml. */
  engine: string;
}

export interface ImageSearchOptions {
  maxResults?: number;
  /** Only images on these sites. */
  sites?: readonly ImageSite[];
  /** Whether an image is one of those asked for. A service that finds no such image has not answered, and the next is asked. */
  fits?: (image: ImageHit) => boolean;
}

/** What a search reaches, each defaulting to the real one. */
export interface WebSearchDeps {
  webAccess?: WebAccess;
  searxngUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export const SEARCH_SERVICES = ['web_access', 'searxng'] as const;
export type SearchService = (typeof SEARCH_SERVICES)[number];

export function isSearchService(value: unknown): value is SearchService {
  return typeof value === 'string' && (SEARCH_SERVICES as readonly string[]).includes(value);
}

interface Patience {
  paceWaitMs: number;
  goesFirst: boolean;
}

const SWEEP: Patience = { paceWaitMs: 90 * SECOND_MS, goesFirst: false };
const MODEL_RUN: Patience = { paceWaitMs: 10 * SECOND_MS, goesFirst: true };

interface Search<T> {
  query: string;
  category: SearchCategory;
  within?: SearchPeriod;
  sites?: readonly ImageSite[];
  maxResults: number;
  patience: Patience;
  read: Record<SearchService, (results: unknown[]) => T[]>;
}

/** What can keep web access from answering a search, in the words a session's summary uses. */
export const WEB_ACCESS_TROUBLES = ['not set up', 'set aside', 'at its pace limit', 'failing', 'without a usable result'] as const;
export type WebAccessTrouble = (typeof WEB_ACCESS_TROUBLES)[number];

export function isWebAccessTrouble(value: unknown): value is WebAccessTrouble {
  return typeof value === 'string' && (WEB_ACCESS_TROUBLES as readonly string[]).includes(value);
}

export interface Answered<T> {
  hits: T[];
  answeredBy: SearchService;
}

const siteAddress = z.string().trim().refine((address) => siteUrl(address) !== null);

const webResult = z.object({
  url: siteAddress,
  title: z.string().optional().default(''),
  content: z.string().optional().default(''),
  publishedDate: z.unknown(),
});

const webAccessResult = z.object({
  url: siteAddress,
  title: z.string().optional().default(''),
  snippet: z.string().optional().default(''),
  published_at: z.unknown(),
});

const imageResult = z.object({
  url: siteAddress,
  img_src: z.string(),
  title: z.string().optional().default(''),
  content: z.string().optional().default(''),
});

const webAccessImage = z.object({
  url: siteAddress,
  image_url: z.string(),
  title: z.string().optional().default(''),
  snippet: z.string().optional().default(''),
});

const searchReply = z.object({
  results: z.array(z.unknown()),
  unresponsive_engines: z.array(z.tuple([z.string(), z.string()])).catch([]),
});

/** One search, its ranked results only. */
export async function webSearch(query: string, maxResults = 6, deps: WebSearchDeps = {}): Promise<SearchHit[]> {
  return searchOnce(pageSearch(query, maxResults, MODEL_RUN, deps), deps);
}

/**
 * Several searches, a few at a time. A search that fails, times out or answers with
 * something other than results comes back empty for its query, marked as failed: a
 * thin dossier is a finding, a crashed stage is not.
 */
export async function webSearchMany(queries: string[], maxResults = 6, deps: WebSearchDeps = {}): Promise<SerpRead[]> {
  return sweep(queries, maxResults, () => undefined, deps);
}

/**
 * webSearchMany for what is new: a query that names a period is searched within
 * it, and without it only when that finds nothing or fails. To a search engine
 * "this week" is only two words, and it answers with pages that are months old.
 */
export async function recentWebSearchMany(queries: string[], maxResults = 6, deps: WebSearchDeps = {}): Promise<SerpRead[]> {
  return sweep(queries, maxResults, periodNamedIn, deps);
}

/** The period a query asks about in its own words, as in "best sellers this month"; undefined when it names none. */
export function periodNamedIn(query: string): SearchPeriod | undefined {
  return NAMED_PERIODS.find(([words]) => words.test(query))?.[1];
}

async function sweep(
  queries: string[],
  maxResults: number,
  periodOf: (query: string) => SearchPeriod | undefined,
  deps: WebSearchDeps,
): Promise<SerpRead[]> {
  const settled = await Promise.allSettled(
    queries.map((query) => searchPeriodFirst({ ...pageSearch(query, maxResults, SWEEP, deps), within: periodOf(query) }, deps)),
  );
  recordOutcomes(settled);
  return settled.map((outcome, i) => {
    if (outcome.status === 'fulfilled') return { query: queries[i], results: outcome.value.hits };
    const missing = outcome.reason instanceof MissingConfigError ? { missing: outcome.reason } : {};
    return { query: queries[i], results: [], failed: true, ...missing };
  });
}

/** Image results for a query - candidate hero photos for the image agent: the full image, what it is called and its page. */
export async function imageSearch(
  query: string,
  { maxResults = 8, sites, fits = () => true }: ImageSearchOptions = {},
  deps: WebSearchDeps = {},
): Promise<ImageHit[]> {
  return searchOnce(
    {
      query,
      category: 'images',
      sites,
      maxResults,
      patience: SWEEP,
      read: {
        web_access: (results) =>
          parsedItems(results, webAccessImage).flatMap(({ image_url, title, snippet, url }) => imageHit(image_url, [title, snippet], url)).filter(fits),
        searxng: (results) =>
          parsedItems(results, imageResult).flatMap(({ img_src, title, content, url }) => imageHit(img_src, [title, content], url)).filter(fits),
      },
    },
    deps,
  );
}

/** An image to download, a scheme-relative address read as https; none when the address is on no real site. */
function imageHit(address: string, titleAndCaption: readonly string[], page: string): ImageHit[] {
  const url = siteUrl(address.startsWith('//') ? `https:${address}` : address);
  const words = new Set(titleAndCaption.map((text) => text.trim()).filter(Boolean));
  return url ? [{ url: url.toString(), description: [...words].join(' - '), page }] : [];
}

/** The query with the `site:` terms every engine behind SearXNG reads. Web access adds its own. */
function withSites(query: string, sites: readonly ImageSite[] = []): string {
  if (sites.length === 0) return query;
  const terms = sites.map(({ site }) => `site:${site}`).join(' OR ');
  return `${query} ${sites.length > 1 ? `(${terms})` : terms}`;
}

function pageSearch(query: string, maxResults: number, patience: Patience, { now = Date.now }: WebSearchDeps): Search<SearchHit> {
  const pageHit = (title: string, url: string, content: string, date: unknown): SearchHit => {
    const published = publishedDay(date, now());
    return { title, url, content, ...(published ? { published } : {}) };
  };
  return {
    query,
    category: 'general',
    maxResults,
    patience,
    read: {
      web_access: (results) =>
        parsedItems(results, webAccessResult).map(({ url, title, snippet, published_at }) => pageHit(title, url, snippet, published_at)),
      searxng: (results) =>
        parsedItems(results, webResult).map(({ url, title, content, publishedDate }) => pageHit(title, url, content, publishedDate)),
    },
  };
}

async function searchOnce<T>(wanted: Search<T>, deps: WebSearchDeps): Promise<T[]> {
  const [outcome] = await Promise.allSettled([search(wanted, deps)]);
  recordOutcomes([outcome]);
  if (outcome.status === 'rejected') throw outcome.reason;
  return outcome.value.hits;
}

/**
 * A search kept to its period, and asked again without it when that finds
 * nothing or fails: fewer engines can search by date, and an older result is
 * still better than none.
 */
async function searchPeriodFirst<T>(wanted: Search<T>, deps: WebSearchDeps): Promise<Answered<T>> {
  const { within, ...anyTime } = wanted;
  if (within) {
    try {
      const recent = await search(wanted, deps);
      notePeriodSearch(recent.hits.length === 0);
      if (recent.hits.length > 0) return recent;
      log.info('nothing found within the period; asking without it', { period: within });
    } catch (err) {
      notePeriodSearch(true);
      log.warn('search within the period failed; asking without it', { period: within, error: errorText(err) });
    }
  }
  return search(anyTime, deps);
}

async function search<T>(wanted: Search<T>, deps: WebSearchDeps): Promise<Answered<T>> {
  const now = deps.now ?? Date.now;
  const giveUpAt = now() + wanted.patience.paceWaitMs;
  for (;;) {
    const answer = await searchTurn(
      () =>
        withDeadline(
          LONGEST_TURN_MS,
          () => askOnce(wanted, giveUpAt - now(), deps),
          () => new Error(`the ${wanted.category} search did not end within ${LONGEST_TURN_MS / SECOND_MS}s`),
        ),
      wanted.patience.goesFirst,
    );
    if ('hits' in answer) return { ...answer, hits: answer.hits.slice(0, wanted.maxResults) };
    await (deps.sleep ?? sleep)(answer.retryInMs);
  }
}

async function askOnce<T>(
  wanted: Search<T>,
  patienceMs: number,
  deps: WebSearchDeps,
): Promise<Answered<T> | { retryInMs: number }> {
  const { query, category, within, sites, maxResults, read } = wanted;
  const client = deps.webAccess ?? webAccess;
  const hasFallback = Boolean(deps.searxngUrl ?? config.searxngUrl);
  // The sites' own searches come first: they know every image there, and they spare
  // the general image engines, which turn the agent away after a few quick searches.
  if (sites && hasFallback) {
    try {
      const engines = sites.map(({ engine }) => engine).join(',');
      return { hits: await searchSearxng({ q: query, engines }, wanted, deps), answeredBy: 'searxng' };
    } catch (err) {
      log.warn("the sites' own searches failed; asking the general engines instead", { category, error: errorText(err) });
    }
  }
  if (client.ready() || (client.configured && !hasFallback)) {
    let trouble: WebAccessTrouble = 'failing';
    try {
      const domains = sites?.map(({ site }) => site);
      const answer = await client.search(query, category, Math.max(RESULTS_ASKED_FOR, maxResults), within, domains);
      if ('results' in answer) {
        trouble = 'without a usable result';
        const hits = read.web_access(answer.results);
        if (hits.length === 0 && answer.results.length > 0) {
          throw new Error(`web access ${category} search found ${nothingUsableIn(answer.results)}`);
        }
        return { hits, answeredBy: 'web_access' };
      }
      if (answer.retryInMs <= patienceMs) return { retryInMs: answer.retryInMs };
      trouble = 'at its pace limit';
      if (!hasFallback) throw new Error(answer.problem);
    } catch (err) {
      if (!hasFallback) {
        noteWebAccessTrouble(trouble);
        throw err;
      }
      log.warn('web access search failed; asking SearXNG instead', { category, error: errorText(err) });
    }
    noteWebAccessTrouble(trouble);
  } else {
    noteWebAccessTrouble(client.configured ? 'set aside' : 'not set up');
  }
  const asked = { q: withSites(query, sites), categories: category, ...(within ? { time_range: within } : {}) };
  return { hits: await searchSearxng(asked, wanted, deps), answeredBy: 'searxng' };
}

function recordOutcomes(outcomes: Array<PromiseSettledResult<Answered<unknown>>>): void {
  for (const outcome of outcomes) noteSearch(outcome.status === 'fulfilled' ? outcome.value : null);
  const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
  if (failures.length > 0) {
    log.warn('web_search_failed', { failed_searches: failures.length, searches: outcomes.length, error: errorText(failures[0].reason) });
  }
  const answers = outcomes.flatMap((outcome) => (outcome.status === 'fulfilled' ? [outcome.value] : []));
  if (answers.length === 0) return;
  const answeredBy = SEARCH_SERVICES.map((service) => [service, answers.filter((answer) => answer.answeredBy === service).length]);
  log.info('web searches answered', {
    ...Object.fromEntries(answeredBy),
    without_results: answers.filter(({ hits }) => hits.length === 0).length,
  });
}

/** One bounded call to SearXNG's JSON search with the parameters in `asked`, its results as the search reads them. */
async function searchSearxng<T>(
  asked: Record<string, string>,
  { category, read }: Pick<Search<T>, 'category' | 'read'>,
  deps: WebSearchDeps,
): Promise<T[]> {
  const base = deps.searxngUrl ?? config.searxngUrl;
  if (!base) throw new MissingConfigError('SEARXNG_URL', 'web search is off until it names the SearXNG service');
  const url = new URL(`${base}/search`);
  url.search = new URLSearchParams({ ...asked, format: 'json' }).toString();
  try {
    const res = await (deps.fetch ?? fetch)(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    if (!res.ok) throw await httpStatusError(SEARCH_SERVICE, `${category} search`, res);
    // Inside the try as well: the signal covers reading the body, and a body
    // that stalls aborts here rather than at the fetch.
    const body: unknown = await res.json().catch((err: unknown) => {
      throw isAbort(err)
        ? err
        : new Error(`${SEARCH_SERVICE} ${category} search answered with something other than JSON`, { cause: err });
    });
    const reply = searchReply.safeParse(body);
    if (!reply.success) throw new Error(`${SEARCH_SERVICE} ${category} search answered without a results list`);
    const { results, unresponsive_engines } = reply.data;
    const hits = read.searxng(results);
    if (hits.length === 0 && (results.length > 0 || unresponsive_engines.length > 0)) {
      const found = results.length > 0 ? nothingUsableIn(results) : 'nothing';
      const engines = unresponsive_engines.map(([engine, reason]) => `${engine} (${reason})`).join(', ');
      const failed = engines ? `, and these engines failed: ${excerpt(engines, FAILED_ENGINES_CHARS)}` : '';
      throw new Error(`${SEARCH_SERVICE} ${category} search found ${found}${failed}`);
    }
    return hits;
  } catch (err) {
    // The abort arrives as a DOMException nobody can act on; say what happened.
    if (isAbort(err)) {
      throw new Error(`${SEARCH_SERVICE} ${category} search did not answer within ${SEARCH_TIMEOUT_MS / SECOND_MS}s`, { cause: err });
    }
    throw err;
  }
}

function nothingUsableIn(results: unknown[]): string {
  return `nothing usable in ${plural(results.length, 'result')}`;
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

/** The items that have the schema's shape; a malformed result is skipped, not fatal. */
function parsedItems<T>(items: unknown[], schema: z.ZodType<T, z.ZodTypeDef, unknown>): T[] {
  return items.flatMap((item) => {
    const result = schema.safeParse(item);
    return result.success ? [result.data] : [];
  });
}

/**
 * Render SERP reads for a keyword-analysis prompt: ranked position, domain and
 * the snippet, so the model can judge who holds the page and in what format.
 */
export function formatSerps(serps: SerpRead[]): string {
  return serps
    .map((serp) => {
      const ranked =
        serp.results.length === 0
          ? '(no results)'
          : serp.results
              .map(
                (r, i) =>
                  `${i + 1}. ${r.title}\n   ${domainOf(r.url)} — ${r.url}\n${publishedLine(r, '   ')}   ${excerpt(r.content, SNIPPET_CHARS)}`,
              )
              .join('\n');
      return `### SERP: "${serp.query}"\n${ranked}`;
    })
    .join('\n\n');
}

/** Render searches as evidence: each result's snippet, and the page's own text where it was read. */
export function formatSearches(searches: SerpRead[]): string {
  return searches
    .map(
      (s) =>
        `### Search: "${s.query}"\n` +
        (s.results.length === 0
          ? '(no results)'
          : s.results
              .map(
                (r) =>
                  `- ${r.title}\n  URL: ${r.url}\n${publishedLine(r, '  ')}  ${excerpt(r.content, SNIPPET_CHARS)}` +
                  (r.page ? `\n  Page text (read at ${r.page.readAt}, … where parts are left out): ${r.page.text}` : ''),
              )
              .join('\n')),
    )
    .join('\n\n');
}

/** The line a listing dates a result with, so a model can tell news from an old page; empty when it has no date. */
export function publishedLine({ published }: Pick<SearchHit, 'published'>, indent: string): string {
  return published ? `${indent}Published: ${published}\n` : '';
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
