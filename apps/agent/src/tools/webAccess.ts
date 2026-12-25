import { z } from 'zod';
import { config } from '../config.js';
import { withDeadline } from '../lib/deadline.js';
import { errorText } from '../lib/errorText.js';
import { httpStatusErrorOf } from '../lib/httpStatusError.js';
import { createLogger, type Logger } from '../lib/log.js';
import { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from '../lib/timeUnits.js';

const SERVICE = 'web access';
const SEARCH_TIMEOUT_MS = 30 * SECOND_MS;
const PAGE_TIMEOUT_MS = 65 * SECOND_MS;
const FAILURES_BEFORE_SET_ASIDE = 2;
const SET_ASIDE_MS = 5 * MINUTE_MS;
const SHORTEST_PACE_WAIT_MS = SECOND_MS;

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
  metadata: z.object({ title: z.string().nullish() }).catch({}),
  content: z.string(),
  next_offset: z.number().nullish(),
  warnings: z.array(z.string()).catch([]),
});

export const SEARCH_CATEGORIES = ['general', 'images'] as const;
export type SearchCategory = (typeof SEARCH_CATEGORIES)[number];

export function isSearchCategory(value: unknown): value is SearchCategory {
  return typeof value === 'string' && (SEARCH_CATEGORIES as readonly string[]).includes(value);
}

export type SearchAnswer = { results: unknown[] } | { retryInMs: number; problem: string };

export interface ReadPage {
  url: string;
  title: string;
  content: string;
  truncated: boolean;
  warnings: string[];
}

export type PageAnswer = { page: ReadPage } | { unreadable: string };

export interface WebAccess {
  readonly configured: boolean;
  ready(): boolean;
  search(query: string, category: SearchCategory, limit: number): Promise<SearchAnswer>;
  readPage(url: string, maxChars: number): Promise<PageAnswer>;
}

export interface WebAccessDeps {
  url?: string;
  token?: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: Logger;
}

type Reply = { ok: true; body: unknown } | { ok: false; kind: string; message: string };

const defaultLog = createLogger('web-access');

export function createWebAccess(deps: WebAccessDeps = {}): WebAccess {
  const url = deps.url ?? config.webAccess.url;
  const token = deps.token ?? config.webAccess.token;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? defaultLog;
  const configured = url !== '';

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
    if (token && !SENDABLE_TOKEN.test(token)) throw noteFailure(unsendableToken(), startedAt);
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
    const abort = new AbortController();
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
        signal: abort.signal,
      });
      return { status: res.status, ok: res.ok, text: await res.text() };
    };
    return withDeadline(
      timeoutMs,
      () => exchange().catch((err: unknown) => Promise.reject(unreachable(err))),
      () => {
        abort.abort();
        return new Error(`${SERVICE} did not answer within ${timeoutMs / SECOND_MS}s`);
      },
    );
  }

  return {
    configured,

    ready: () => configured && now() >= setAsideUntil,

    async search(query, category, limit) {
      const operation = `${category} search`;
      const reply = await post(operation, '/v1/search', { query, limit, category, scope: 'web' }, SEARCH_TIMEOUT_MS);
      if (reply.ok) {
        const parsed = searchBody.safeParse(reply.body);
        if (!parsed.success) throw new Error(`${SERVICE} ${operation} answered without a results list`);
        return { results: parsed.data.results };
      }
      const problem = `${SERVICE} ${operation} failed: ${reply.message}`;
      const retryInMs = reply.kind === 'rate_limited' ? namedWaitMs(reply.message) : null;
      if (retryInMs === null) throw new Error(problem);
      notePace(retryInMs);
      return { retryInMs, problem };
    },

    async readPage(pageUrl, maxChars) {
      const body = { url: pageUrl, max_chars: maxChars, format: 'markdown' };
      const reply = await post('page read', '/v1/fetch', body, PAGE_TIMEOUT_MS);
      if (!reply.ok) {
        if (PAGE_VERDICTS.has(reply.kind)) return { unreadable: reply.message };
        throw new Error(`${SERVICE} page read failed: ${reply.message}`);
      }
      const parsed = pageBody.safeParse(reply.body);
      if (!parsed.success) throw new Error(`${SERVICE} page read answered without a page`);
      const { final_url, metadata, content, next_offset, warnings } = parsed.data;
      if (content.trim() === '') return { unreadable: 'the page has no readable text' };
      return {
        page: { url: final_url, title: metadata.title ?? '', content, truncated: typeof next_offset === 'number', warnings },
      };
    },
  };
}

export const webAccess = createWebAccess();

function readReply(status: number, ok: boolean, text: string): Reply | null {
  if (ACCESS_REFUSED_STATUSES.has(status)) return null;
  const body = parsedJson(text);
  if (ok) return body === undefined ? null : { ok: true, body };
  const failure = failureBody.safeParse(body);
  return failure.success ? { ok: false, ...failure.data.error } : null;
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

function unsendableToken(): Error {
  return new Error('WEB_ACCESS_TOKEN has a space, a line break or another character a header cannot carry');
}

function unreachable(err: unknown): Error {
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause : err;
  const code = cause instanceof Error && 'code' in cause ? String(cause.code) : '';
  const reason = cause instanceof Error ? cause.message || code || cause.name : String(cause);
  return new Error(`${SERVICE} could not be reached: ${reason}`, { cause: err });
}
