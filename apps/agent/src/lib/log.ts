/**
 * Structured logging for the agent platform.
 *
 * One JSON object per line on stdout/stderr — Cloud Run's logging agent parses
 * those into structured entries, and locally they stay greppable (`| jq`,
 * `grep '"trace_id":"…"'`). Every line carries the scope it came from and, when
 * a request is in flight, that request's trace id: the same id the admin panel
 * sent as X-Devteam-Trace-Id (an older panel: X-Trace-Id) and reports to
 * DevTeam Analytics, so a client-side error leads straight to the server-side
 * lines of its request.
 *
 * The trace id travels through AsyncLocalStorage for the lifetime of the HTTP
 * request. It deliberately does not reach the pipeline worker: an HTTP request
 * and a stage run are decoupled by a database poll, so the join back to
 * asynchronous work is the entity id (topic/article) that the enqueue-point log
 * line records next to the trace id.
 *
 * Every line also goes to the OpenTelemetry logs pipeline, which exports it to
 * Hera Analytics when telemetry is on (telemetry.ts) and drops it otherwise.
 * There it carries the active span's trace id and, inside a request the admin
 * panel sent its session with, that session as session_id.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { logs, SeverityNumber, type AttributeValue, type Attributes } from '@opentelemetry/api';
import { databaseErrorSummary } from './telemetryPrivacy.js';
import { activeSessionId, SERVICE_NAME, SESSION_ATTRIBUTE } from './telemetrySession.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Structured detail attached to a log line. Undefined values are dropped. */
export type LogFields = Record<string, unknown>;

const traceStorage = new AsyncLocalStorage<string>();

/** Run `fn` with `traceId` in scope, so every log line inside it carries it. */
export function runWithTrace<T>(traceId: string, fn: () => T): T {
  return traceStorage.run(traceId, fn);
}

/** The trace id of the request currently in scope, if any. */
export function currentTraceId(): string | undefined {
  return traceStorage.getStore();
}

/**
 * Keys the line owns. A field may not overwrite them - a stray `trace_id` in a
 * caller's fields would quietly break the correlation the whole feature exists
 * for, which is worse than dropping that one field.
 */
const RESERVED_KEYS = new Set(['level', 'time', 'scope', 'message', 'trace_id']);

/**
 * Render one structured log line. Pure, so the wire format is unit-tested
 * without capturing stdout (see log.test.ts). Keys are ordered level → time →
 * scope → message → trace_id → fields so lines stay readable unparsed, and
 * `undefined` fields are omitted rather than serialised as null.
 *
 * Never throws: a value that cannot be serialised (circular, a BigInt) must not
 * be able to take down the request that was only trying to log itself.
 */
export function formatLogLine(
  level: LogLevel,
  scope: string,
  message: string,
  fields?: LogFields,
  traceId?: string,
  timestamp = new Date().toISOString(),
): string {
  const line: Record<string, unknown> = { level, time: timestamp, scope, message };
  if (traceId) line.trace_id = traceId;
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (value === undefined || RESERVED_KEYS.has(key)) continue;
    line[key] = value instanceof Error ? value.message : value;
  }
  try {
    return JSON.stringify(line);
  } catch {
    return JSON.stringify({ ...line, ...unserialisableFields(fields) });
  }
}

/** Replace every field with a placeholder, keeping the line's own keys intact. */
function unserialisableFields(fields?: LogFields): LogFields {
  const out: LogFields = {};
  for (const key of Object.keys(fields ?? {})) {
    if (!RESERVED_KEYS.has(key)) out[key] = '[unserialisable]';
  }
  return out;
}

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

function write(level: LogLevel, scope: string, message: string, fields?: LogFields): void {
  const line = formatLogLine(level, scope, message, fields, currentTraceId());
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  emitLogRecord(level, scope, message, fields);
}

const SEVERITY: Record<LogLevel, SeverityNumber> = {
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
};

/** Delegates to whichever provider telemetry.ts registers; a no-op until then. */
const otelLogger = logs.getLogger(SERVICE_NAME);

/**
 * The line as an OpenTelemetry log record, emitted in the active context so
 * it carries the active span's trace and span id.
 */
function emitLogRecord(level: LogLevel, scope: string, message: string, fields?: LogFields): void {
  otelLogger.emit({
    severityNumber: SEVERITY[level],
    severityText: level.toUpperCase(),
    body: message,
    attributes: logRecordAttributes(scope, fields),
  });
}

/**
 * The line's scope, fields and session as record attributes, held to the same
 * rules as the stdout line - except that a database error field's text is
 * replaced by its summary wherever it appears, its own stack included.
 */
function logRecordAttributes(scope: string, fields?: LogFields): Attributes {
  const attributes: Attributes = { scope };
  const databaseErrors = databaseErrorTexts(fields);
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (value === undefined || value === null || RESERVED_KEYS.has(key) || key === SESSION_ATTRIBUTE) continue;
    attributes[key] = withSummaries(attributeValue(value), databaseErrors);
  }
  const sessionId = activeSessionId();
  if (sessionId) attributes[SESSION_ATTRIBUTE] = sessionId;
  return attributes;
}

/** Primitives as they are; anything else as the JSON text the stdout line would show. */
function attributeValue(value: unknown): AttributeValue {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Error) return value.message;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return '[unserialisable]';
  }
}

/** Each database error field's message, mapped to the summary it is exported as. */
function databaseErrorTexts(fields?: LogFields): Map<string, string> {
  const texts = new Map<string, string>();
  for (const value of Object.values(fields ?? {})) {
    const summary = databaseErrorSummary(value);
    if (summary && value instanceof Error && value.message) texts.set(value.message, summary);
  }
  return texts;
}

function withSummaries(value: AttributeValue, databaseErrors: Map<string, string>): AttributeValue {
  if (typeof value !== 'string') return value;
  let text = value;
  for (const [message, summary] of databaseErrors) text = text.split(message).join(summary);
  return text;
}

/** A logger bound to one scope, e.g. `createLogger('api')`. */
export function createLogger(scope: string): Logger {
  return {
    debug: (message, fields) => write('debug', scope, message, fields),
    info: (message, fields) => write('info', scope, message, fields),
    warn: (message, fields) => write('warn', scope, message, fields),
    error: (message, fields) => write('error', scope, message, fields),
  };
}
