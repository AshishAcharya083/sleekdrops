import { z } from 'zod';
import { config } from '../config.js';
import { isWebUrl, todayIn } from '../content/contract.js';
import { normaliseDate } from '../content/evidence.js';
import { withDeadline } from '../lib/deadline.js';
import { errorText } from '../lib/errorText.js';
import { excerpt } from '../lib/excerpt.js';
import { httpStatusErrorOf } from '../lib/httpStatusError.js';
import { createLogger, type Logger } from '../lib/log.js';
import { isThisMachine } from '../lib/thisMachine.js';
import { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from '../lib/timeUnits.js';

const SERVICE = 'web access';
const SEARCH_TIMEOUT_MS = 30 * SECOND_MS;
const PAGE_TIMEOUT_MS = 65 * SECOND_MS;
const FAILURES_BEFORE_SET_ASIDE = 2;
const SET_ASIDE_MS = 5 * MINUTE_MS;
const SHORTEST_PACE_WAIT_MS = SECOND_MS;
/** How much of the service's reason a page it could not read is given. */
const UNREADABLE_REASON_CHARS = 300;
/** Where a new day begins before it does anywhere else. */
const FIRST_TO_SEE_A_DAY = 'Pacific/Kiritimati';

const SENDABLE_TOKEN = /^[\x21-\x7e]+$/;
const ACCESS_REFUSED_STATUSES = new Set([401, 421]);
const INVALID_REQUEST_STATUS = 422;

const PAGE_VERDICTS = new Set([
  'bad_request',
  'blocked',
  'empty',
  'forbidden_target',
  'not_found',
  'rate_limited',
  'too_large',
  'unreadable',
]);

const NAMED_WAIT = /\bTry again in (\d+) (second|minute|hour|day)s?\b/;
const WAIT_UNIT_MS: Record<string, number> = { second: SECOND_MS, minute: MINUTE_MS, hour: HOUR_MS, day: DAY_MS };

const failureBody = z.object({ error: z.object({ kind: z.string(), message: z.string() }) });

const searchBody = z.object({ results: z.array(z.unknown()) });

const pageBody = z.object({
  final_url: z.string(),
  metadata: z.object({ title: z.string().nullish(), published_at: z.unknown() }).catch({}),
  content: z.string(),
  next_offset: z.number().nullish(),
  warnings: z.array(z.string()).catch([]),
  fetched_at: z
    .string()
    .datetime({ offset: true })
    .transform((time) => new Date(time).toISOString())
    .optional()
    .catch(undefined),
});

const productBody = z.object({
  product: z.object({ name: z.string(), images: z.array(z.string()), price: z.string().nullish() }),
});

export const SEARCH_CATEGORIES = ['general', 'images'] as const;
export type SearchCategory = (typeof SEARCH_CATEGORIES)[number];

export function isSearchCategory(value: unknown): value is SearchCategory {
  return typeof value === 'string' && (SEARCH_CATEGORIES as readonly string[]).includes(value);
}

/** How far back a search may look, in the words both search services take. */
export const SEARCH_PERIODS = ['week', 'month'] as const;
export type SearchPeriod = (typeof SEARCH_PERIODS)[number];

export function isSearchPeriod(value: unknown): value is SearchPeriod {
  return typeof value === 'string' && (SEARCH_PERIODS as readonly string[]).includes(value);
}

/**
 * The day a search service or a page gives for itself, or only its month or
 * year when it gives no more. Undefined when that cannot be read, or has not
 * begun anywhere at `now`: that is the day of the match a page is about, not of
 * the page.
 */
export function publishedDay(date: unknown, now: number): string | undefined {
  const day = normaliseDate(date);
  return day && day <= todayIn(FIRST_TO_SEE_A_DAY, new Date(now)) ? day : undefined;
}

export type SearchAnswer = { results: unknown[] } | { retryInMs: number; problem: string };

export interface ServicePage {
  url: string;
  title: string;
  content: string;
  truncated: boolean;
  warnings: string[];
  published?: string;
  /** When the service read the page, which can be hours ago: it keeps pages for a while. */
  readAt?: string;
}

export type PageAnswer = { page: ServicePage } | { unreadable: string };

/** The product a page is about, as the page itself describes it to machines. */
export interface ServiceProduct {
  name: string;
  /** Its pictures at full size, in the page's own order: the main one comes first. */
  images: string[];
  /** Whether the page gives a price for it, as a shop's does and a review does not. */
  sold: boolean;
}

export interface WebAccess {
  readonly configured: boolean;
  ready(): boolean;
  /** `within` keeps the results to that long before now, and `sites` to those domains. */
  search(
    query: string,
    category: SearchCategory,
    limit: number,
    within?: SearchPeriod,
    sites?: readonly string[],
  ): Promise<SearchAnswer>;
  readPage(url: string, maxChars: number): Promise<PageAnswer>;
  /** The product a page is about, or null when it is about none. */
  readProduct(url: string): Promise<ServiceProduct | null>;
}

export interface WebAccessDeps {
  url?: string;
  token?: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: Logger;
}

type Reply = { ok: true; body: unknown } | { ok: false; status: number; kind: string; message: string };

const defaultLog = createLogger('web-access');

export function createWebAccess(deps: WebAccessDeps = {}): WebAccess {
  const url = deps.url ?? config.webAccess.url;
  const token = deps.token ?? config.webAccess.token;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? defaultLog;
  const configured = url !== '';
  const unusable = settingsProblem(url, token);

  let failuresInARow = 0;
  let lastAnswerAt = 0;
  let setAsideUntil = 0;
  let pacedUntil = 0;

  function noteFailure(problem: Error, startedAt: number): Error {
    if (lastAnswerAt > startedAt) return problem;
    failuresInARow += 1;
    if (failuresInARow >= FAILURES_BEFORE_SET_ASIDE && now() >= setAsideUntil) {
      setAsideUntil = now() + SET_ASIDE_MS;
      log.warn('web access set aside after repeated failures', {
        set_aside_minutes: SET_ASIDE_MS / MINUTE_MS,
        error: errorText(problem),
      });
    }
    return problem;
  }

  function noteAnswer(): void {
    if (setAsideUntil > 0) log.info('web access answers again');
    failuresInARow = 0;
    setAsideUntil = 0;
    lastAnswerAt = now();
  }

  function notePace(retryInMs: number): void {
    if (now() < pacedUntil) return;
    pacedUntil = now() + retryInMs;
    log.info('web access pace reached', { retry_in_seconds: retryInMs / SECOND_MS });
  }

  async function post(operation: string, path: string, body: Record<string, unknown>, timeoutMs: number): Promise<Reply> {
    const startedAt = now();
    if (unusable) throw noteFailure(new Error(unusable), startedAt);
    const { status, ok, text } = await send(path, body, timeoutMs).catch((err: Error) => {
      throw noteFailure(err, startedAt);
    });
    const reply = readReply(status, ok, text);
    if (!reply) {
      const problem = ok
        ? new Error(`${SERVICE} ${operation} answered with something other than JSON`)
        : httpStatusErrorOf(SERVICE, operation, status, text);
      if (status !== INVALID_REQUEST_STATUS) throw noteFailure(problem, startedAt);
      noteAnswer();
      throw problem;
    }
    if (!reply.ok && reply.kind === 'timeout') noteFailure(new Error(reply.message), startedAt);
    else noteAnswer();
    return reply;
  }

  function send(path: string, body: Record<string, unknown>, timeoutMs: number) {
    const timedOut = () => new Error(`${SERVICE} did not answer within ${timeoutMs / SECOND_MS}s`);
    const exchange = async () => {
      const res = await (deps.fetch ?? fetch)(`${url}${path}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { status: res.status, ok: res.ok, text: await res.text() };
    };
    // The deadline backs up the signal: an answer that stops halfway must end
    // on time even when the abort never reaches the body read.
    return withDeadline(
      timeoutMs,
      () => exchange().catch((err: unknown) => Promise.reject(isTimeout(err) ? timedOut() : unreachable(err))),
      timedOut,
    );
  }

  return {
    configured,

    ready: () => configured && now() >= setAsideUntil,

    async search(query, category, limit, within, sites = []) {
      const operation = `${category} search`;
      const body = {
        query,
        limit,
        category,
        scope: 'web',
        ...(within ? { freshness: within } : {}),
        ...(sites.length > 0 ? { include_domains: sites } : {}),
      };
      const reply = await post(operation, '/v1/search', body, SEARCH_TIMEOUT_MS);
      if (reply.ok) {
        const parsed = searchBody.safeParse(reply.body);
        if (!parsed.success) throw new Error(`${SERVICE} ${operation} answered without a results list`);
        return { results: parsed.data.results };
      }
      const problem = httpStatusErrorOf(SERVICE, operation, reply.status, reply.message);
      const retryInMs = reply.kind === 'rate_limited' ? namedWaitMs(reply.message) : null;
      if (retryInMs === null) throw problem;
      notePace(retryInMs);
      return { retryInMs, problem: problem.message };
    },

    async readPage(pageUrl, maxChars) {
      const body = { url: pageUrl, max_chars: maxChars, format: 'markdown' };
      const operation = 'page read';
      const reply = await post(operation, '/v1/fetch', body, PAGE_TIMEOUT_MS);
      if (!reply.ok) {
        if (PAGE_VERDICTS.has(reply.kind)) return { unreadable: unreadableReason(reply.message) };
        throw httpStatusErrorOf(SERVICE, operation, reply.status, reply.message);
      }
      const parsed = pageBody.safeParse(reply.body);
      if (!parsed.success) throw new Error(`${SERVICE} ${operation} answered without a page`);
      const { final_url, metadata, content, next_offset, warnings, fetched_at } = parsed.data;
      if (content.trim() === '') return { unreadable: unreadableReason('the page has no readable text') };
      const published = publishedDay(metadata.published_at, now());
      return {
        page: {
          url: final_url,
          title: metadata.title ?? '',
          content,
          truncated: typeof next_offset === 'number',
          warnings,
          ...(published ? { published } : {}),
          ...(fetched_at ? { readAt: fetched_at } : {}),
        },
      };
    },

    async readProduct(pageUrl) {
      const operation = 'product read';
      const reply = await post(operation, '/v1/product', { url: pageUrl }, PAGE_TIMEOUT_MS);
      if (!reply.ok) {
        if (reply.kind === 'empty') return null;
        throw httpStatusErrorOf(SERVICE, operation, reply.status, reply.message);
      }
      const parsed = productBody.safeParse(reply.body);
      if (!parsed.success) throw new Error(`${SERVICE} ${operation} answered without a product`);
      const { name, images, price } = parsed.data.product;
      return { name, images: images.filter(isWebUrl), sold: Boolean(price) };
    },
  };
}

export const webAccess = createWebAccess();

function readReply(status: number, ok: boolean, text: string): Reply | null {
  if (ACCESS_REFUSED_STATUSES.has(status)) return null;
  const body = parsedJson(text);
  if (ok) return body === undefined ? null : { ok: true, body };
  const failure = failureBody.safeParse(body);
  return failure.success ? { ok: false, status, ...failure.data.error } : null;
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function namedWaitMs(message: string): number | null {
  const named = NAMED_WAIT.exec(message);
  return named ? Math.max(Number(named[1]) * WAIT_UNIT_MS[named[2]], SHORTEST_PACE_WAIT_MS) : null;
}

function unreadableReason(reason: string): string {
  return `${SERVICE} could not read the page: ${excerpt(reason, UNREADABLE_REASON_CHARS)}`;
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === 'TimeoutError';
}

/**
 * Why nothing may be sent with these settings, or null when it may. The address
 * is parsed, because fetch also reads "http:/host" as plain http to that host.
 */
function settingsProblem(address: string, token: string): string | null {
  if (token && !SENDABLE_TOKEN.test(token)) {
    return 'WEB_ACCESS_TOKEN has a space, a line break or another character a header cannot carry';
  }
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.username || url.password) {
    return 'WEB_ACCESS_URL has a user name or a password in it, and the service takes only WEB_ACCESS_TOKEN';
  }
  if (token && url.protocol === 'http:' && !isThisMachine(url)) {
    return 'WEB_ACCESS_URL is a plain http address, and WEB_ACCESS_TOKEN is sent only over https or to this machine';
  }
  return null;
}

function unreachable(err: unknown): Error {
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause : err;
  const code = cause instanceof Error && 'code' in cause ? String(cause.code) : '';
  const reason = cause instanceof Error ? cause.message || code || cause.name : String(cause);
  return new Error(`${SERVICE} could not be reached: ${reason}`, { cause: err });
}
