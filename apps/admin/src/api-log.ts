/**
 * The one log line an agent API request writes, once its outcome is known.
 *
 * Every request ends in exactly one of four outcomes, each at the severity a
 * person would weigh it at: `ok` (info), `refused` - the agent answered 4xx -
 * (warn), `failed` - it answered 5xx or never answered - (error), and `timeout`
 * - the request was abandoned - (error). The line names the request by method
 * and route, never by what it carried.
 *
 * Pure and dependency-free, so it is unit-tested in isolation (see
 * api-log.test.ts); api.ts writes the line it returns.
 */

export type RequestOutcome = 'ok' | 'refused' | 'failed' | 'timeout';

export type RequestLogLevel = 'info' | 'warn' | 'error';

/** The request a line is about: what was asked, and how long it took to settle. */
export interface RequestFacts {
  method: string;
  route: string;
  durationMs: number;
}

/** How a request settled: an answer with its status, or no answer at all. */
export type RequestResult = { status: number } | { unreachable: unknown };

export interface RequestLogLine {
  level: RequestLogLevel;
  message: string;
  attributes: {
    operation: 'api_request';
    outcome: RequestOutcome;
    method: string;
    route: string;
    duration_ms: number;
    /** Left out when the agent never answered. */
    status?: number;
  };
}

const LEVEL_OF: Record<RequestOutcome, RequestLogLevel> = {
  ok: 'info',
  refused: 'warn',
  failed: 'error',
  timeout: 'error',
};

/** A fetch that was aborted or timed out, rather than one that could not connect. */
function isTimeout(error: unknown): boolean {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  return name === 'AbortError' || name === 'TimeoutError';
}

function outcomeOf(result: RequestResult): RequestOutcome {
  if ('unreachable' in result) return isTimeout(result.unreachable) ? 'timeout' : 'failed';
  if (result.status >= 500) return 'failed';
  return result.status >= 400 ? 'refused' : 'ok';
}

export function requestLogLine(request: RequestFacts, result: RequestResult): RequestLogLine {
  const outcome = outcomeOf(result);
  return {
    level: LEVEL_OF[outcome],
    message: `api request ${outcome}`,
    attributes: {
      operation: 'api_request',
      outcome,
      method: request.method,
      route: request.route,
      duration_ms: request.durationMs,
      ...('status' in result ? { status: result.status } : {}),
    },
  };
}
