// The one client the Meta adapters call Graph through: Facebook Pages and the
// Instagram professional accounts linked to them answer on the same host, take
// the same Page token and fail in the same envelope.
//
// It authorises every call with a bearer header rather than a query parameter,
// so a URL that ends up in a log or an error carries no token, and it refuses
// any path outside the organic Page, post, media and token endpoints - an ads
// account (`act_...`) or a promotion edge cannot be reached by accident.
import { config } from '../../config.js';
import { errorText } from '../../lib/errorText.js';
import { createLogger } from '../../lib/log.js';
import { redactToken } from '../channels.js';
import { PermanentProviderError } from '../types.js';

const log = createLogger('distribution');

const GRAPH_HOST = 'https://graph.facebook.com';

/** One Graph call's wall-clock budget. Comfortably inside the posting lease. */
const CALL_TIMEOUT_MS = 20_000;

/** What Graph puts in the `error` object of a failed call. */
interface GraphErrorBody {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  error_user_msg?: string;
}

/**
 * A call Graph refused. Carries the codes an adapter turns into an actionable
 * message, and a `detail` that is Meta's own wording - which is the part an
 * operator searches for.
 */
export class GraphCallError extends Error {
  readonly code: number | null;
  readonly subcode: number | null;
  readonly status: number;
  readonly detail: string;

  constructor(service: string, path: string, status: number, error: GraphErrorBody | null, body: string) {
    const detail = error?.error_user_msg || error?.message || body.slice(0, 300) || `HTTP ${status}`;
    super(`${service} refused ${path}: ${detail}`);
    this.name = 'GraphCallError';
    this.status = status;
    this.code = typeof error?.code === 'number' ? error.code : null;
    this.subcode = typeof error?.error_subcode === 'number' ? error.error_subcode : null;
    this.detail = detail;
  }
}

/** Codes Graph uses for a credential that will not work again as it is. */
export const TOKEN_CODES: ReadonlySet<number> = new Set([102, 190, 463, 467]);

/** Codes Graph uses for a call this token is not scoped for. */
export const PERMISSION_CODES: ReadonlySet<number> = new Set([3, 10, 200, 299]);

export function isTokenRejection(err: unknown): boolean {
  return err instanceof GraphCallError && err.code !== null && TOKEN_CODES.has(err.code);
}

export function isPermissionRefusal(err: unknown): boolean {
  return err instanceof GraphCallError && err.code !== null && PERMISSION_CODES.has(err.code);
}

export interface GraphCall {
  path: string;
  method?: 'GET' | 'POST';
  /** The credential, sent as a bearer header. Null for the OAuth endpoints. */
  token: string | null;
  params?: Record<string, string>;
  /** Who an error names as refusing the call. Facebook unless given. */
  service?: string;
}

/** What a Graph call needs from its caller's runtime. */
export interface GraphRuntime {
  fetch: typeof globalThis.fetch;
}

/**
 * Every Graph path an adapter may call: the token and Page lookups, a Page's
 * or post's own feed, photos, comments and insights, and an Instagram
 * account's media, publishing and publishing limit. An ads account (`act_...`)
 * or any promotion edge is outside it, which is what keeps every post organic.
 */
const ORGANIC_PATH =
  /^(?:debug_token|me|me\/accounts|me\/permissions|oauth\/access_token|(?!act_)[\w-]+(?:\/(?:feed|photos|comments|insights|media|media_publish|content_publishing_limit))?)$/;

/** Whether `path` is one of the organic calls above. */
export function isOrganicGraphPath(path: string): boolean {
  return ORGANIC_PATH.test(path);
}

/**
 * One Graph call. Parameters go in the query on a GET and in a form body on a
 * POST, and the credential authorising the call goes in neither: it is a bearer
 * header, so a URL that ends up in a log or an error carries no token.
 */
export async function graph<T>(call: GraphCall, rt: GraphRuntime): Promise<T> {
  const service = call.service ?? 'Facebook';
  if (!isOrganicGraphPath(call.path)) {
    throw new PermanentProviderError(
      `refusing the ${service} Graph call ${call.path}: distribution posts organically and never calls an ads or promotion endpoint`,
    );
  }
  const method = call.method ?? 'GET';
  const url = new URL(`${GRAPH_HOST}/${config.facebook.graphVersion}/${call.path}`);
  const params = new URLSearchParams(call.params ?? {});
  if (method === 'GET') for (const [key, value] of params) url.searchParams.set(key, value);

  let res: Response;
  try {
    res = await rt.fetch(url.toString(), {
      method,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      headers: {
        ...(call.token ? { Authorization: `Bearer ${call.token}` } : {}),
        ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        accept: 'application/json',
      },
      body: method === 'POST' ? params.toString() : undefined,
    });
  } catch (err) {
    // A transport failure, not an answer: worth another attempt later.
    const reason =
      err instanceof Error && err.name === 'TimeoutError'
        ? `no answer within ${CALL_TIMEOUT_MS}ms`
        : redactToken(errorText(err), call.token);
    throw new Error(`the ${service} Graph call ${call.path} could not be made: ${reason}`, { cause: err });
  }

  const text = await res.text();
  let body: unknown = null;
  try {
    body = text === '' ? null : JSON.parse(text);
  } catch {
    body = null;
  }
  const error = (body as { error?: GraphErrorBody } | null)?.error ?? null;
  if (!res.ok || error) throw new GraphCallError(service, call.path, res.status, error, text);
  return (body ?? {}) as T;
}

/** What Meta says about one token. */
export interface TokenInspection {
  /** False when Meta would not tell us, which is not the same as invalid. */
  known: boolean;
  valid: boolean;
  /** Seconds from now, or null for a token that does not expire. */
  expiresIn: number | null;
}

/**
 * What Meta says about this token.
 *
 * `debug_token` wants an app access token, and with FACEBOOK_APP_ID/SECRET set
 * that is exactly what it gets. Without them the token inspects itself, which
 * Meta answers for a token minted by an app the caller has a role on and
 * refuses otherwise. A refusal is not a failure: a Business Manager System User
 * Page token never expires at all, so "no expiry could be read" must never be
 * what stops a post going out.
 */
export async function inspectToken(token: string, rt: GraphRuntime & { now: () => Date }): Promise<TokenInspection> {
  const { appId, appSecret } = config.facebook;
  const inspector = appId && appSecret ? `${appId}|${appSecret}` : token;
  try {
    const body = await graph<{ data?: { is_valid?: boolean; expires_at?: number } }>(
      { path: 'debug_token', params: { input_token: token }, token: inspector },
      rt,
    );
    const data = body.data ?? {};
    const expiresAt = typeof data.expires_at === 'number' ? data.expires_at : 0;
    return {
      known: true,
      valid: data.is_valid !== false,
      // 0 is Meta's "this one does not expire", which is `expires_at` NULL here.
      expiresIn: expiresAt > 0 ? Math.max(0, Math.round(expiresAt - rt.now().getTime() / 1000)) : null,
    };
  } catch (err) {
    log.info('meta token expiry could not be read', {
      reason: redactToken(err instanceof GraphCallError ? err.detail : 'the debug_token call failed', token),
    });
    return { known: false, valid: true, expiresIn: null };
  }
}
