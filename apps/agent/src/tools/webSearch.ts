// Web and image search for every stage that reads the live web: the topic
// scout, the researcher, the keyword strategist, Claude's web_search tool and
// the image agent. The one client of the agent's own SearXNG service
// ([agent.web-search]), so a fact a model checks comes back from the same
// index research used.
import { z } from 'zod';
import { config } from '../config.js';
import { excerpt } from '../lib/excerpt.js';
import { httpStatusError } from '../lib/httpStatusError.js';
import { createLogger } from '../lib/log.js';
import { MissingConfigError } from '../lib/missingConfigError.js';
import { SECOND_MS } from '../lib/timeUnits.js';

/**
 * Matches webpage.ts. A search is one HTTP call inside a stage that is
 * otherwise waiting on a model, and a search that hung would take the whole
 * stage with it.
 */
const SEARCH_TIMEOUT_MS = 15_000;
const SEARCH_SERVICE = 'SearXNG';
/** How much of a result's snippet a search listing quotes. */
const SNIPPET_CHARS = 400;

const log = createLogger('web-search');

export interface SearchHit {
  title: string;
  url: string;
  content: string;
  /** Text a caller read from the page itself, already cut to its own limit. Absent when only the snippet is known. */
  pageText?: string;
}

export interface SerpRead {
  query: string;
  /** Ranked organic results - the closest thing to reading the SERP. */
  results: SearchHit[];
}

export interface ImageHit {
  url: string;
  description: string;
}

/** What a search reaches, each defaulting to the real one. */
export interface WebSearchDeps {
  searxngUrl?: string;
  fetch?: typeof fetch;
}

type SearchCategory = 'general' | 'images';

const webResult = z.object({
  url: z.string(),
  title: z.string().optional().default(''),
  content: z.string().optional().default(''),
});

const imageResult = z.object({
  img_src: z.string(),
  title: z.string().optional().default(''),
});

const searchReply = z.object({ results: z.array(z.unknown()) });

/** One search, its ranked results only. */
export async function webSearch(query: string, maxResults = 6, deps: WebSearchDeps = {}): Promise<SearchHit[]> {
  return (await readSerp(query, maxResults, deps)).results;
}

/** One SERP read: the ranked results for a query, in SearXNG's order. */
export async function readSerp(query: string, maxResults = 6, deps: WebSearchDeps = {}): Promise<SerpRead> {
  const results = await search(query, 'general', deps);
  return { query, results: parsedItems(results, webResult, maxResults).map(({ url, title, content }) => ({ title, url, content })) };
}

/**
 * Several searches at once. A search that fails, times out or answers with
 * something other than results comes back empty for its query: a thin
 * dossier is a finding, a crashed stage is not.
 */
export async function webSearchMany(queries: string[], maxResults = 6, deps: WebSearchDeps = {}): Promise<SerpRead[]> {
  const settled = await Promise.allSettled(queries.map((query) => readSerp(query, maxResults, deps)));
  const failures = settled.filter((outcome) => outcome.status === 'rejected');
  if (failures.length > 0) {
    log.warn('web_search_failed', { failed_searches: failures.length, searches: queries.length, error: failures[0].reason });
  }
  return settled.map((outcome, i) => (outcome.status === 'fulfilled' ? outcome.value : { query: queries[i], results: [] }));
}

/** Image results for a query - candidate hero images for the image agent: the full image and its title. */
export async function imageSearch(query: string, maxResults = 8, deps: WebSearchDeps = {}): Promise<ImageHit[]> {
  const results = await search(query, 'images', deps);
  return parsedItems(results, imageResult, Number.POSITIVE_INFINITY)
    .flatMap(({ img_src, title }) => {
      const url = webUrl(img_src);
      return url ? [{ url, description: title }] : [];
    })
    .slice(0, maxResults);
}

/** One bounded call to SearXNG's JSON search, its results as it sent them. */
async function search(query: string, category: SearchCategory, deps: WebSearchDeps): Promise<unknown[]> {
  const base = deps.searxngUrl ?? config.searxngUrl;
  if (!base) throw new MissingConfigError('SEARXNG_URL', 'web search is off until it names the SearXNG service');
  const url = new URL(`${base}/search`);
  url.search = new URLSearchParams({ q: query, format: 'json', categories: category }).toString();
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
    return reply.data.results;
  } catch (err) {
    // The abort arrives as a DOMException nobody can act on; say what happened.
    if (isAbort(err)) {
      throw new Error(`${SEARCH_SERVICE} ${category} search did not answer within ${SEARCH_TIMEOUT_MS / SECOND_MS}s`, { cause: err });
    }
    throw err;
  }
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

/** The first `limit` items that have the schema's shape; a malformed result is skipped, not fatal. */
function parsedItems<T>(items: unknown[], schema: z.ZodType<T, z.ZodTypeDef, unknown>, limit: number): T[] {
  const parsed: T[] = [];
  for (const item of items) {
    if (parsed.length >= limit) break;
    const result = schema.safeParse(item);
    if (result.success) parsed.push(result.data);
  }
  return parsed;
}

/** An absolute http(s) URL, with a scheme-relative one read as https; anything else is no image to download. */
function webUrl(value: string): string | null {
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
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
              .map((r, i) => `${i + 1}. ${r.title}\n   ${domainOf(r.url)} — ${r.url}\n   ${excerpt(r.content, SNIPPET_CHARS)}`)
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
                  `- ${r.title}\n  URL: ${r.url}\n  ${excerpt(r.content, SNIPPET_CHARS)}` +
                  (r.pageText ? `\n  Page text: ${r.pageText}` : ''),
              )
              .join('\n')),
    )
    .join('\n\n');
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
