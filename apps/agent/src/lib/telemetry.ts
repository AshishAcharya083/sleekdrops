/**
 * OpenTelemetry for the agent: traces and logger lines exported to Hera
 * Analytics over OTLP/HTTP. The one module that starts, configures and shuts
 * it down, and the one that gives background work its span (withJobSpan).
 *
 * Loaded before any application module by telemetryBootstrap.ts, so the
 * instrumentations patch `http` and `pg` before the app imports them. Export
 * authenticates with the write-only server key, never the ingest key the admin
 * panel ships to the browser. With no analytics host or server key nothing is
 * started: no SDK, no exporter, no timer, and every function here behaves as
 * the plain call it wraps.
 *
 * What never leaves the process: URL query strings (stripped from every URL
 * attribute), request and response header values (header capture stays off,
 * and the attributes the instrumentations derive from headers are dropped) and
 * SQL parameter values (pg enhanced reporting stays off, and a Postgres
 * error, whose message can echo them, leaves only as its type and code).
 */
import {
  context,
  diag,
  DiagLogLevel,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type DiagLogger,
  type SpanStatus,
} from '@opentelemetry/api';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { defaultResource, resourceFromAttributes, type Resource } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  AlwaysOnSampler,
  BatchSpanProcessor,
  type ReadableSpan,
  type Span as SdkSpan,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import {
  ATTR_DB_SYSTEM_NAME,
  ATTR_EXCEPTION_MESSAGE,
  ATTR_HTTP_ROUTE,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
  DB_SYSTEM_NAME_VALUE_POSTGRESQL,
} from '@opentelemetry/semantic-conventions';
import { register as registerLoaderThread } from 'node:module';
import { register as registerInThread, supportsSyncHooks } from 'import-in-the-middle/register-hooks.mjs';
import { config } from '../config.js';
import { scrubSecrets } from '../pipeline/stageTimeout.js';
import { createLogger, formatLogLine } from './log.js';
import {
  checkTelemetryDelivery,
  TELEMETRY_CHECK_TIMEOUT_MS,
  WatchedSpanExporter,
  type SelfRequestTarget,
  type TracePipeline,
} from './telemetryCheck.js';
import { databaseErrorSummary } from './telemetryPrivacy.js';
import {
  SERVICE_NAME,
  SESSION_ATTRIBUTE,
  SESSION_HEADER,
  sessionIdFromHeader,
  sessionIdOfSpan,
} from './telemetrySession.js';

const TRACES_PATH = '/v1/ingest/otlp/v1/traces';
const LOGS_PATH = '/v1/ingest/otlp/v1/logs';
const KEY_HEADER = 'X-DevTeam-Key';

/** One export request to the ingest host, and the batch processor's wait for it. */
const EXPORT_TIMEOUT_MS = 5_000;
/** The most a shutdown flush may take when the caller gives no tighter bound. */
const SHUTDOWN_TIMEOUT_MS = 3_000;
/** The same diagnostic is written at most once in this window, so an unreachable host does not flood stderr. */
const DIAGNOSTIC_REPEAT_MS = 60_000;
const DIAGNOSTIC_MAX_LENGTH = 500;
/** How many distinct diagnostics are remembered for that window before the memory starts over. */
const DIAGNOSTIC_MEMORY = 100;

/**
 * The modules the ESM loader hook intercepts: the ones instrumented by
 * patching. Fetch is traced through diagnostics channels and needs no hook,
 * and wrapping every other module would only slow the boot down.
 */
const HOOKED_MODULES = ['pg', 'pg-pool', 'http', 'https'];

/** Polled by health checks every few seconds and says nothing about a request. */
const UNTRACED_PATHS = new Set(['/api/health']);

const URL_ATTRIBUTES = new Set(['url.full', 'url.original', 'http.url', 'http.target']);
const HEADER_ATTRIBUTE = /^http\.(request|response)\.header\./;
/**
 * Attributes the instrumentations fill from header values or the caller's
 * socket, and the prompt and tool content the Google ADK writes onto its own
 * spans: none of it is needed to read a trace, and all of it is the caller's.
 */
const DROPPED_ATTRIBUTES = new Set([
  'url.query',
  'user_agent.original',
  'http.user_agent',
  'client.address',
  'client.port',
  'http.client_ip',
  'network.peer.address',
  'network.peer.port',
  'net.peer.ip',
  'net.peer.port',
  'net.sock.peer.addr',
  'net.sock.peer.port',
  'gcp.vertex.agent.llm_request',
  'gcp.vertex.agent.llm_response',
  'gcp.vertex.agent.tool_call_args',
  'gcp.vertex.agent.tool_response',
]);

export type JobSpanAttributeValue = string | number | boolean;
export type JobSpanAttributes = Record<string, JobSpanAttributeValue | null | undefined>;

export interface JobSpan {
  /** Adds or overwrites attributes; null, undefined and empty-string values are skipped, never sent as blanks. */
  setAttributes(attributes: JobSpanAttributes): void;
  /** Marks the span as an error (status ERROR, status message = message). Never throws. Last call wins. */
  fail(message: string): void;
}

/** The values the exporter needs, as config.ts reads them. */
export type TelemetrySettings = Pick<
  typeof config.telemetry,
  'analyticsHost' | 'serverKey' | 'environment' | 'releaseVersion' | 'commitSha'
>;

/** The environment a laptop runs in; any other names a hosted environment. */
const LOCAL_ENVIRONMENT = 'local';

const log = createLogger('telemetry');

let sdk: NodeSDK | null = null;
/** The trace pipeline of the started SDK, read by the boot telemetry check. */
let tracePipeline: TracePipeline | null = null;
/** Whether the started SDK exports from a hosted environment, where the boot telemetry check applies. */
let exportingFromHost = false;
/** Set from the start of the boot telemetry check until it passes. */
let deliveryCheckPending = false;

/**
 * Start exporting, or write the one boot line that says export is off. Call
 * once, before the application's modules are imported.
 */
export function startTelemetry(settings: TelemetrySettings = config.telemetry): void {
  if (!settings.analyticsHost || !settings.serverKey) {
    log.info('telemetry off');
    return;
  }
  if (sdk) throw new Error('telemetry is already started');

  registerEsmHook();

  diag.setLogger(new StderrDiagLogger(settings.serverKey), {
    logLevel: DiagLogLevel.WARN,
    suppressOverrideMessage: true,
  });
  const headers = { [KEY_HEADER]: settings.serverKey };
  const traceExporter = new WatchedSpanExporter(
    new OTLPTraceExporter({
      url: `${settings.analyticsHost}${TRACES_PATH}`,
      headers,
      timeoutMillis: EXPORT_TIMEOUT_MS,
    }),
  );
  const spanProcessor = new PrivateSpanProcessor(
    new BatchSpanProcessor({ exporter: traceExporter, exportTimeoutMillis: EXPORT_TIMEOUT_MS }),
  );
  tracePipeline = { exporter: traceExporter, flush: () => spanProcessor.forceFlush() };
  exportingFromHost = settings.environment !== LOCAL_ENVIRONMENT;
  sdk = new NodeSDK({
    resource: resourceOf(settings),
    autoDetectResources: false,
    // Not parent-based: a caller's traceparent with the sampled flag off must
    // not switch tracing off for the agent's own request.
    sampler: new AlwaysOnSampler(),
    spanProcessors: [spanProcessor],
    logRecordProcessors: [
      new BatchLogRecordProcessor({
        exporter: new OTLPLogExporter({
          url: `${settings.analyticsHost}${LOGS_PATH}`,
          headers,
          timeoutMillis: EXPORT_TIMEOUT_MS,
        }),
        exportTimeoutMillis: EXPORT_TIMEOUT_MS,
      }),
    ],
    metricReaders: [],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) => UNTRACED_PATHS.has(pathOf(request.url)),
        startIncomingSpanHook: (request) => {
          const sessionId = sessionIdFromHeader(request.headers[SESSION_HEADER.toLowerCase()]);
          return sessionId ? { [SESSION_ATTRIBUTE]: sessionId } : {};
        },
        requireParentforOutgoingSpans: true,
      }),
      // Global fetch - every outbound client the agent has - goes through undici, not `http`.
      new UndiciInstrumentation({ requireParentforSpans: true }),
      new PgInstrumentation({ requireParentSpan: true, enhancedDatabaseReporting: false }),
    ],
  });
  sdk.start();
}

/**
 * Flush what is buffered and stop exporting, within `timeoutMs` and never
 * longer than SHUTDOWN_TIMEOUT_MS. Never rejects, so a shutdown deadline still
 * holds when the ingest host does not answer.
 */
export async function shutdownTelemetry(timeoutMs = SHUTDOWN_TIMEOUT_MS): Promise<void> {
  const running = sdk;
  if (!running) return;
  sdk = null;
  tracePipeline = null;
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, Math.min(timeoutMs, SHUTDOWN_TIMEOUT_MS)));
  });
  await Promise.race([running.shutdown().catch(() => {}), timedOut]);
  clearTimeout(timer);
}

/**
 * Arm the boot telemetry check when it applies - telemetry is on and the
 * environment is a hosted one - and say whether it does. Call it before the
 * admin API starts serving, so the health check never answers 200 too early.
 */
export function beginTelemetryCheck(): boolean {
  if (!tracePipeline || !exportingFromHost) return false;
  deliveryCheckPending = true;
  return true;
}

/**
 * True while a hosted agent with telemetry on has not yet proven that Hera
 * Analytics accepts its traces. The health check answers 503 until then, so
 * the new version is not marked ready.
 */
export function telemetryCheckPending(): boolean {
  return deliveryCheckPending;
}

/**
 * The boot telemetry check, run once the admin API is serving: true when it
 * passed or was never begun, false after its one error line when it failed.
 * The caller exits on false.
 */
export async function confirmTelemetryDelivery(target: SelfRequestTarget): Promise<boolean> {
  if (!deliveryCheckPending || !tracePipeline) return true;
  const result = await checkTelemetryDelivery(target, tracePipeline);
  if (!result.ok) {
    log.error('telemetry check failed', {
      session_id: result.sessionId,
      reason: result.reason,
      status_code: result.statusCode,
      timeout_ms: TELEMETRY_CHECK_TIMEOUT_MS,
    });
    return false;
  }
  deliveryCheckPending = false;
  log.info('telemetry check passed', { session_id: result.sessionId, duration_ms: result.elapsedMs });
  return true;
}

/**
 * Run background work as the root span of a trace of its own, so the database
 * queries and fetch calls it makes nest under it and its log lines carry its
 * trace id. A throw marks the span as an error with the error's scrubbed text
 * (a Postgres error's type and code only) and is rethrown unchanged. With telemetry off `run` is simply called.
 *
 * `name` is a fixed `<src folder>.<job>` such as `pipeline.stage`; identifiers
 * go in `attributes`, never in the name.
 */
export async function withJobSpan<T>(
  name: string,
  attributes: JobSpanAttributes,
  run: (span: JobSpan) => Promise<T>,
): Promise<T> {
  const span = trace.getTracer(SERVICE_NAME).startSpan(name, {
    root: true,
    kind: SpanKind.INTERNAL,
    attributes: definedAttributes(attributes),
  });
  const handle: JobSpan = {
    setAttributes: (more) => span.setAttributes(definedAttributes(more)),
    fail: (message) => span.setStatus({ code: SpanStatusCode.ERROR, message }),
  };
  try {
    return await context.with(trace.setSpan(context.active(), span), () => run(handle));
  } catch (err) {
    handle.fail(databaseErrorSummary(err) ?? scrubSecrets(err instanceof Error ? err.message : String(err)));
    throw err;
  } finally {
    span.end();
  }
}

/**
 * Name the incoming request's span after the route that matched it, such as
 * `GET /api/articles/:id`, so requests group by route instead of by path.
 */
export function nameRequestSpan(method: string, route: string): void {
  const span = trace.getActiveSpan();
  if ((span as Partial<ReadableSpan> | undefined)?.kind !== SpanKind.SERVER) return;
  span?.updateName(`${method} ${route}`);
  span?.setAttribute(ATTR_HTTP_ROUTE, route);
}

/**
 * The agent is ESM and imports pg and node:http with `import`, which the
 * instrumentations' require hook never sees; this loader hook hands them over.
 * In-thread where Node supports it (module.register is deprecated there), on
 * the loader thread otherwise.
 */
function registerEsmHook(): void {
  if (supportsSyncHooks()) {
    registerInThread({ include: HOOKED_MODULES });
    return;
  }
  registerLoaderThread('@opentelemetry/instrumentation/hook.mjs', import.meta.url, {
    data: { include: HOOKED_MODULES },
  });
}

/**
 * The service.version every span and log record carries: the release version,
 * else the commit's first 7 characters - a Development deploy is a commit with
 * no version - else none.
 */
export function serviceVersionOf(settings: Pick<TelemetrySettings, 'releaseVersion' | 'commitSha'>): string | undefined {
  return settings.releaseVersion || settings.commitSha.slice(0, 7) || undefined;
}

function resourceOf(settings: TelemetrySettings): Resource {
  return defaultResource().merge(
    resourceFromAttributes(
      definedAttributes({
        [ATTR_SERVICE_NAME]: SERVICE_NAME,
        'deployment.environment': settings.environment,
        [ATTR_SERVICE_VERSION]: serviceVersionOf(settings),
        'devteam.commit_sha': settings.commitSha,
      }),
    ),
  );
}

/** Attributes without the null, undefined and empty-string values that would be sent as blanks. */
function definedAttributes(attributes: JobSpanAttributes): Attributes {
  const defined: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== null && value !== undefined && value !== '') defined[key] = value;
  }
  return defined;
}

/**
 * Hands each span its parent's session as it starts, and takes out what must
 * never leave the process as it ends - whichever instrumentation set it -
 * before the batch processor queues it.
 */
class PrivateSpanProcessor implements SpanProcessor {
  constructor(private readonly next: SpanProcessor) {}

  onStart(span: SdkSpan, parentContext: Context): void {
    const inherited = sessionIdOfSpan(trace.getSpan(parentContext));
    if (inherited && span.attributes[SESSION_ATTRIBUTE] === undefined) {
      span.setAttribute(SESSION_ATTRIBUTE, inherited);
    }
    this.next.onStart(span, parentContext);
  }

  onEnd(span: ReadableSpan): void {
    scrubAttributes(span.attributes);
    if (span.kind === SpanKind.SERVER) dropHostHeader(span.attributes);
    for (const event of span.events) {
      if (event.attributes) scrubAttributes(event.attributes);
    }
    if (span.attributes[ATTR_DB_SYSTEM_NAME] === DB_SYSTEM_NAME_VALUE_POSTGRESQL) summariseDatabaseError(span);
    this.next.onEnd(span);
  }

  forceFlush(): Promise<void> {
    return this.next.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.next.shutdown();
  }
}

/** In place: the attributes object is the span's own, and the exporter reads it after this. */
function scrubAttributes(attributes: Attributes): void {
  const writable = attributes as Record<string, Attributes[string]>;
  for (const [key, value] of Object.entries(writable)) {
    if (DROPPED_ATTRIBUTES.has(key) || HEADER_ATTRIBUTE.test(key)) {
      delete writable[key];
    } else if (URL_ATTRIBUTES.has(key) && typeof value === 'string') {
      writable[key] = withoutQuery(value);
    }
  }
}

/**
 * instrumentation-pg records a failed query's exception event as the error's
 * type and code, but sets the span status to the raw message, which can echo a
 * bound value. The status gets the event's summary instead.
 */
function summariseDatabaseError(span: ReadableSpan): void {
  if (span.status.code !== SpanStatusCode.ERROR) return;
  const recorded = span.events.find((event) => event.name === 'exception')?.attributes?.[ATTR_EXCEPTION_MESSAGE];
  const status: SpanStatus = {
    code: SpanStatusCode.ERROR,
    message: typeof recorded === 'string' ? recorded : 'PostgreSQL error',
  };
  // The span has ended, so setStatus would be ignored; the exporter reads this field after onEnd.
  (span as { status: SpanStatus }).status = status;
}

/** On an incoming request these are read from its Host header, and name only the agent itself. */
function dropHostHeader(attributes: Attributes): void {
  const writable = attributes as Record<string, Attributes[string]>;
  delete writable['server.address'];
  delete writable['server.port'];
}

/** A URL without its query, fragment or credentials; a bare target such as `/path?x=1` loses its query. */
function withoutQuery(value: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      url.username = '';
      url.password = '';
      url.search = '';
      url.hash = '';
      return url.toString();
    } catch {
      // Not parseable as a URL: cut at the first ? or # below.
    }
  }
  return pathOf(value);
}

function pathOf(url: string | undefined): string {
  const raw = url ?? '/';
  const cut = raw.search(/[?#]/);
  return cut === -1 ? raw : raw.slice(0, cut);
}

/**
 * OpenTelemetry's own warnings and errors - a failed export above all -
 * written straight to stderr as one JSON line. Never through the logger: its
 * lines are exported too, and a line about a failed export would feed the
 * failure. The server key is cut out of every message.
 */
class StderrDiagLogger implements DiagLogger {
  private readonly lastWritten = new Map<string, number>();

  constructor(private readonly serverKey: string) {}

  error(message: string, ...args: unknown[]): void {
    this.write('error', message, args);
  }

  warn(message: string, ...args: unknown[]): void {
    this.write('warn', message, args);
  }

  info(): void {}

  debug(): void {}

  verbose(): void {}

  private write(level: 'warn' | 'error', message: string, args: unknown[]): void {
    const text = [message, ...args.map((arg) => (arg instanceof Error ? arg.message : String(arg)))].join(' ');
    const detail = text.split(this.serverKey).join('[redacted]').slice(0, DIAGNOSTIC_MAX_LENGTH);
    const now = Date.now();
    const last = this.lastWritten.get(detail);
    if (last !== undefined && now - last < DIAGNOSTIC_REPEAT_MS) return;
    if (this.lastWritten.size >= DIAGNOSTIC_MEMORY) this.lastWritten.clear();
    this.lastWritten.set(detail, now);
    process.stderr.write(`${formatLogLine(level, 'telemetry', 'telemetry export problem', { detail })}\n`);
  }
}
