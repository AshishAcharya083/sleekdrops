// The Hera Analytics sink for PunterGang's Pages Functions, and the only module
// that posts to the ingest ([peakodds.function-telemetry]). wrangler bundles it
// into each Function that reports.
//
// A Function handles one request and exits, so the browser SDK's timers,
// stored queue and sessions mean nothing there; what carries over is the wire
// format, which this speaks directly: POST <host>/v1/ingest/events and
// <host>/v1/ingest/logs with an X-DevTeam-Key header.
//
// - Its settings come from functions/_data/analytics-config.mjs, which the build
//   writes through the site's develop-only gate (function-analytics-config.ts),
//   never from the Function's runtime env.
// - Nothing here is on the request path: events and lines are collected in
//   memory, and deliver(), which never rejects, is handed to waitUntil after the
//   Response is built.
// - No visitor identity leaves here: distinct_id is a fixed label for this
//   surface, and callers pass ids, enums, counts and status codes only.
//
// Mirrors apps/sleekdrops/functions/_lib/analytics.mjs (createTelemetry). This
// file's sibling test and apps/sleekdrops/src/lib/function-telemetry.test.ts pin
// the same literal wire examples.
import { APP_SOURCE } from './analytics-events.ts';
import { baseUrl } from './base-url.ts';
import { httpError } from './http-error.ts';

/**
 * The settings the build generated for the Functions, already trimmed by
 * function-analytics-config.ts: an empty key or host keeps the sink silent.
 */
export interface FunctionAnalyticsSettings {
  readonly key: string;
  readonly host: string;
  readonly release?: { readonly version?: string; readonly commit?: string };
}

export type LogSeverity = 'info' | 'warn' | 'error';

/** An event property or log attribute value; an undefined one is left out. */
export type TelemetryValue = string | number | boolean | undefined;
export type TelemetryFields = Readonly<Record<string, TelemetryValue>>;

export interface FunctionTelemetryOptions {
  /** The Function's own name on its log lines, such as 'puntergang-web-go'. */
  readonly serviceName: string;
}

export interface FunctionTelemetryDeps {
  readonly fetch?: typeof fetch;
  /** Milliseconds since the epoch. */
  readonly now?: () => number;
  /** A fresh UUID, for each event id and the request's session id. */
  readonly mintId?: () => string;
  /** Where a lost batch is reported; the console unless given. */
  readonly reportFailure?: (message: string) => void;
}

export interface FunctionTelemetry {
  event(name: string, properties: TelemetryFields): void;
  log(severity: LogSeverity, body: string, attributes: TelemetryFields): void;
  /** Sends what was collected. Resolves on every outcome, so it can be handed to waitUntil as it is. */
  deliver(): Promise<void>;
}

/** How long one ingest call may take before it is abandoned. */
export const INGEST_TIMEOUT_MS = 2_000;

/**
 * The distinct_id every Function event carries. The ingest requires one, and
 * a Function must not identify a visitor, so it names the surface instead.
 */
export const SERVER_DISTINCT_ID = 'pages-function';

const EVENTS_PATH = '/v1/ingest/events';
const LOGS_PATH = '/v1/ingest/logs';
/** How many characters of a commit stand in for a missing version, as the SDK shortens it. */
const COMMIT_PREFIX_LENGTH = 12;

const INGEST_SERVICE = 'Hera Analytics ingest';

/**
 * Collects one request's events and log lines. Every one carries the same
 * session (and so trace) id, the build's release and app_source, stamped last
 * so no caller can relabel it.
 */
export function createFunctionTelemetry(
  config: FunctionAnalyticsSettings,
  options: FunctionTelemetryOptions,
  deps: FunctionTelemetryDeps = {},
): FunctionTelemetry {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const mintId = deps.mintId ?? (() => crypto.randomUUID());
  const reportFailure = deps.reportFailure ?? ((message: string) => console.error(`[function-telemetry] ${message}`));
  const { key } = config;
  const host = baseUrl(config.host);
  const release = releaseFields(config.release);
  const sessionId = mintId();
  const traceId = sessionId.replace(/-/g, '');
  const events: object[] = [];
  const logs: object[] = [];
  const timestamp = () => new Date(now()).toISOString();

  const post = async (path: string, payload: object): Promise<void> => {
    let response: Response;
    try {
      response = await fetchImpl(`${host}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-DevTeam-Key': key },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(INGEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new Error(`${INGEST_SERVICE} did not answer POST ${path} within ${INGEST_TIMEOUT_MS} ms`, { cause: error });
      }
      throw new Error(`${INGEST_SERVICE} POST ${path} could not be reached`, { cause: error });
    }
    if (!response.ok) throw await httpError(INGEST_SERVICE, `POST ${path}`, response);
  };

  return {
    event(name, properties) {
      events.push({
        event_id: mintId(),
        name,
        distinct_id: SERVER_DISTINCT_ID,
        session_id: sessionId,
        timestamp: timestamp(),
        ...(Object.keys(release).length > 0 ? { context: release } : {}),
        properties: defined({ ...properties, app_source: APP_SOURCE }),
      });
    },
    log(severity, body, attributes) {
      logs.push({
        timestamp: timestamp(),
        severity,
        body,
        trace_id: traceId,
        attributes: defined({ ...attributes, app_source: APP_SOURCE }),
      });
    },
    async deliver() {
      if (key === '' || host === '' || (events.length === 0 && logs.length === 0)) return;
      const batches = [
        ...(events.length > 0 ? [post(EVENTS_PATH, { sent_at: timestamp(), events })] : []),
        ...(logs.length > 0 ? [post(LOGS_PATH, { resource: { service_name: options.serviceName, ...release }, logs })] : []),
      ];
      for (const outcome of await Promise.allSettled(batches)) {
        if (outcome.status === 'rejected') reportFailure(String(outcome.reason));
      }
    },
  };
}

/**
 * The SDK's release fields: app_version is the version, or 'sha-' and the
 * commit's first 12 characters when only a commit is known.
 */
function releaseFields(release: FunctionAnalyticsSettings['release']): { app_version?: string; commit_sha?: string } {
  const version = release?.version ?? '';
  const commit = release?.commit ?? '';
  const appVersion = version || (commit ? `sha-${commit.slice(0, COMMIT_PREFIX_LENGTH)}` : '');
  return {
    ...(appVersion ? { app_version: appVersion } : {}),
    ...(commit ? { commit_sha: commit } : {}),
  };
}

function defined(fields: TelemetryFields): Record<string, string | number | boolean> {
  return Object.fromEntries(
    Object.entries(fields).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined),
  );
}
