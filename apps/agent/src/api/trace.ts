/**
 * Request tracing for the admin API.
 *
 * The admin panel sends the trace id of its analytics session as
 * X-Devteam-Trace-Id on every call (apps/admin/src/api.ts); a panel built
 * before that sends it as X-Trace-Id, which is still accepted. This middleware
 * adopts that id - or mints one when the caller sent none - puts it in scope
 * for the whole request so every log line carries it, logs one line per
 * request (except a successful health probe), and echoes it back as
 * X-Trace-Id so the browser can attach the server-side id to its own error
 * reports.
 *
 * The same session is recorded as the request span's session_id by the
 * telemetry setup (see lib/telemetry.ts).
 */
import { randomUUID } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { routePath } from 'hono/route';
import { createLogger, runWithTrace } from '../lib/log.js';
import { nameRequestSpan } from '../lib/telemetry.js';
import { SESSION_HEADER, sessionIdFromHeader } from '../lib/telemetrySession.js';

/** Header carrying the trace id back to the panel, and to the agent from a panel built before X-Devteam-Trace-Id. */
export const TRACE_HEADER = 'X-Trace-Id';

/** Hono environment: the resolved trace id, readable from handlers and onError. */
export type TraceEnv = { Variables: { traceId: string } };

/**
 * Trace ids we accept from a client: alphanumeric/dash only and length-bounded.
 * Anything else is a caller mistake or an injection attempt (the id lands in
 * log lines), so it is replaced with a freshly generated id rather than trusted.
 */
const TRACE_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

const log = createLogger('api');

/** Probed every few seconds by Hera Cloud; only a failed probe is worth a log line. */
const HEALTH_PATH = '/api/health';

/** Generate a trace id in the same 32-hex-character shape the panel's SDK uses. */
export function generateTraceId(): string {
  return randomUUID().replace(/-/g, '');
}

/**
 * Resolve the trace id for a request: the caller's when it is well-formed,
 * otherwise a fresh one. Pure apart from the injected generator, so it is
 * unit-tested in isolation (see trace.test.ts).
 */
export function resolveTraceId(header: string | undefined, generate = generateTraceId): string {
  const candidate = header?.trim();
  return candidate && TRACE_ID_RE.test(candidate) ? candidate : generate();
}

/**
 * Resolve the trace id for a request from both headers: the analytics session
 * in X-Devteam-Trace-Id, lower-cased, when it is 32 hex characters; otherwise
 * the older X-Trace-Id when it is well-formed; otherwise a fresh id.
 */
export function resolveRequestTraceId(
  headers: { devteam?: string; legacy?: string },
  generate = generateTraceId,
): string {
  const session = sessionIdFromHeader(headers.devteam?.trim());
  if (session) return session.toLowerCase();
  return resolveTraceId(headers.legacy, generate);
}

/**
 * Put the request's trace id in scope, log one line per request (none for a
 * successful health probe), and echo the id on the response. Hono turns an
 * uncaught route error into a response further down the chain, so a failing
 * request still gets its line here - with the 500 status - alongside the stack
 * the app's onError handler logs.
 */
export function traceMiddleware(): MiddlewareHandler<TraceEnv> {
  return async (c, next) => {
    const traceId = resolveRequestTraceId({
      devteam: c.req.header(SESSION_HEADER),
      legacy: c.req.header(TRACE_HEADER),
    });
    c.set('traceId', traceId);
    const startedAt = Date.now();
    await runWithTrace(traceId, async () => {
      await next();
      if (c.req.path === HEALTH_PATH && c.res.ok) return;
      log.info('request', {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        duration_ms: Date.now() - startedAt,
      });
    });
    c.res.headers.set(TRACE_HEADER, traceId);
  };
}

/**
 * Name the request's span after the route template that answered it, such as
 * `GET /api/articles/:id`, never the raw path. Read after `next()`: only then
 * is the route index the handler's rather than this middleware's.
 */
export function routeSpanMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    nameRequestSpan(c.req.method, routePath(c));
  };
}
