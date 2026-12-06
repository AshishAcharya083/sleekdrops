// The Hera Analytics session a request belongs to, and the service it is
// recorded under. Its own module, with no imports of the agent's, so the
// logger (log.ts) and the telemetry setup (telemetry.ts) share one rule
// without importing each other.
import { trace, type Span } from '@opentelemetry/api';

/** The service.name every span and log record is exported under. */
export const SERVICE_NAME = 'hulaki-agent';

/** The header the admin panel sends its Hera Analytics session id in. */
export const SESSION_HEADER = 'X-Devteam-Trace-Id';

/** The span and log record attribute Hera Analytics reads as the session. */
export const SESSION_ATTRIBUTE = 'session_id';

const SESSION_ID = /^[0-9a-f]{32}$/i;

/** The header's value when it is exactly 32 hex characters; anything else names no session. */
export function sessionIdFromHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && SESSION_ID.test(value) ? value : undefined;
}

/** A recording SDK span keeps its attributes readable; a no-op or remote span has none. */
export function sessionIdOfSpan(span: Span | undefined): string | undefined {
  const value = (span as { attributes?: Record<string, unknown> } | undefined)?.attributes?.[SESSION_ATTRIBUTE];
  return typeof value === 'string' ? value : undefined;
}

/** The session of the span active right now, if it has one. */
export function activeSessionId(): string | undefined {
  return sessionIdOfSpan(trace.getActiveSpan());
}
