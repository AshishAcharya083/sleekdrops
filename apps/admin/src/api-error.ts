/**
 * Request failures, classified so the panel can say what actually went wrong.
 *
 * Every tab used to render the same "API unreachable" banner for every
 * failure, which told the operator nothing: a missing admin token, a stopped
 * agent server and a failing query all read the same. api.ts (the panel's one
 * fetch chokepoint) raises an ApiError instead, carrying the kind of failure,
 * the HTTP status and the trace id the agent returned, and describeApiError()
 * turns that into the sentence the banner shows.
 *
 * Pure and dependency-free on purpose: it is unit-tested in isolation (see
 * api-error.test.ts).
 */

/**
 * What went wrong, from the operator's point of view:
 * - `unauthorized`: the agent rejected the bearer token (or none was sent).
 * - `unreachable`: the request never got an answer (server down, CORS, DNS).
 * - `server`: the agent answered 5xx; the detail is in its logs.
 * - `request`: the call itself was refused (4xx other than 401/403).
 */
export type ApiFailureKind = 'unauthorized' | 'unreachable' | 'server' | 'request';

/** Classify a response the agent did answer with. */
export function failureKindForStatus(status: number): ApiFailureKind {
  if (status === 401 || status === 403) return 'unauthorized';
  return status >= 500 ? 'server' : 'request';
}

/** A failed API call. The message stays the raw one, for logs and dedupe. */
export class ApiError extends Error {
  readonly kind: ApiFailureKind;
  /** null when the request never reached the agent. */
  readonly status: number | null;
  /** The agent's trace id, when it returned one - it names its own log lines. */
  readonly traceId: string | null;
  /**
   * The rest of the error body, for a refusal that says more than a sentence -
   * the profile editor's 409 carries the version that is now current.
   */
  readonly body: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    detail: {
      kind: ApiFailureKind;
      status?: number | null;
      traceId?: string | null;
      body?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = 'ApiError';
    this.kind = detail.kind;
    this.status = detail.status ?? null;
    this.traceId = detail.traceId ?? null;
    this.body = detail.body ?? {};
  }
}

/** The `{ error, traceId }` envelope the agent answers a failed call with. */
interface ErrorEnvelope {
  error?: string;
  traceId?: string;
  [field: string]: unknown;
}

/**
 * Classify a response the agent answered with. The trace id comes from the
 * body when the agent put one there (it does on an uncaught error) and from
 * the echoed header otherwise, so a 5xx can always name its own log lines.
 * The header name is passed in - analytics.ts owns that constant.
 */
export function apiErrorFromResponse(
  res: { status: number; headers: { get(name: string): string | null } },
  body: ErrorEnvelope,
  traceHeader: string,
): ApiError {
  return new ApiError(body.error ?? `HTTP ${res.status}`, {
    kind: failureKindForStatus(res.status),
    status: res.status,
    traceId: body.traceId ?? res.headers.get(traceHeader),
    body,
  });
}

/**
 * Normalise anything a caller caught into an ApiError, so a banner never has to
 * deal with a bare Error. A value the fetch chokepoint did not classify (an
 * unreadable response body, a rejected non-Error) counts as unreachable: the
 * call produced no usable answer.
 */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ApiError(message, { kind: 'unreachable' });
}

/** What the agent's catch-all error handler answers with: deliberately opaque. */
const GENERIC_SERVER_ERROR = 'internal server error';

/** The sentence the agent sent with a 5xx, when it sent one worth reading. */
function serverDetail(error: ApiError): string | null {
  const message = error.message.trim();
  if (!message || message === GENERIC_SERVER_ERROR) return null;
  // api.ts falls back to `HTTP <status>` when the body carried no `error`.
  return /^HTTP \d+$/.test(message) ? null : message;
}

/**
 * The banner sentence for a failure. Each kind names the thing the operator can
 * act on: the token field in the header bar, the agent process, or the trace id
 * that finds the server-side log lines.
 */
export function describeApiError(error: ApiError): string {
  switch (error.kind) {
    case 'unauthorized':
      return 'Not authorized - check the admin token in the header bar above.';
    case 'unreachable':
      return `API unreachable - the agent server is not responding (${error.message}).`;
    case 'server': {
      // A route that can explain its own 5xx sends a scrubbed sentence (the
      // isolated stage test is the one that does); the catch-all handler sends
      // GENERIC_SERVER_ERROR, which says nothing the banner does not already.
      const said = serverDetail(error);
      const trace = error.traceId ? `trace id ${error.traceId}` : 'check the agent logs';
      return said
        ? `The agent server errored: ${said} (${trace}).`
        : `The agent server errored - ${trace}.`;
    }
    default:
      return `Request failed: ${error.message}`;
  }
}

/**
 * The agent's own sentence when it refused a request it understood - a value
 * it will not store - so a form can show it beside the field it names; any
 * other failure reads as the banner sentence.
 */
export function agentRefusalText(error: ApiError): string {
  return error.kind === 'request' ? error.message : describeApiError(error);
}
