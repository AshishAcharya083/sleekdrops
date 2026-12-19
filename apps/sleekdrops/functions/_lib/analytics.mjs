// DevTeam Analytics sink for Pages Functions - the server-side half of the
// site's telemetry, and the only way a Function sends an event or a log line.
//
// Why a hand-rolled sink rather than the browser SDK: the SDK batches on a
// timer, persists a queue to device storage and opens a session per client,
// none of which has any meaning inside a Worker that handles one request and
// exits. What is portable is the wire format, so this speaks it directly -
// `POST <host>/v1/ingest/{events,logs}` with an `X-DevTeam-Key` header, the same
// two endpoints @getdevteam/analytics-core posts to.
//
// Three properties this module exists to guarantee:
//
//  1. **Configuration is decided at build time, never read from the runtime.**
//     The route hands in functions/_data/analytics-config.mjs, which
//     scripts/generate-function-analytics.mjs writes through the site's
//     develop-only gate. A production build writes an empty key and host, so
//     nothing left in production's runtime settings can switch this on.
//  2. **Telemetry can never change the response.** Nothing here is awaited on
//     the request path: the caller builds its Response first and hands
//     `deliver()` to `context.waitUntil` through `handOff`. `deliver()` resolves
//     rather than rejects on every failure, and every request is bounded by a
//     timeout, so a slow or broken ingest host cannot touch a Function's status,
//     headers or latency.
//  3. **No visitor identity leaves here.** Callers pass structural attributes
//     only - no cookie, no IP, no user agent, no full URL, no device or visitor
//     identifier. `distinct_id` is a fixed label naming this surface, not a
//     person.
//
// Mirrors apps/peakodds/src/lib/function-telemetry.ts (createFunctionTelemetry).
// src/lib/function-telemetry.test.ts and that file's sibling test pin the same
// literal wire examples.

import { mintClickId } from './click.mjs';

const EVENTS_PATH = '/v1/ingest/events';
const LOGS_PATH = '/v1/ingest/logs';

/** How long an ingest request may take before it is abandoned. */
export const INGEST_TIMEOUT_MS = 2_000;

/**
 * The `distinct_id` every server-side event carries: a constant naming the
 * surface that emitted it. The wire format requires the field; this site has no
 * accounts and the redirect must not identify a visitor, so it is deliberately
 * the same value for every click rather than anything derived from the request.
 */
export const SERVER_DISTINCT_ID = 'go-redirect';

/** How many characters of a commit stand in for a version, as the SDK shortens it. */
const COMMIT_PREFIX_LENGTH = 12;

/** A generated config value, or '' when it is missing. */
function setting(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The SDK's release fields: `app_version` is the version, or
 * `sha-<first 12 characters of the commit>` when only a commit is known. The
 * browser client stamps the same two fields, so a Function's lines and the
 * page's lines group under one release.
 */
function releaseFields(release) {
  const version = setting(release?.version);
  const commit = setting(release?.commit);
  const appVersion = version || (commit ? `sha-${commit.slice(0, COMMIT_PREFIX_LENGTH)}` : '');
  return {
    ...(appVersion ? { app_version: appVersion } : {}),
    ...(commit ? { commit_sha: commit } : {}),
  };
}

/** The platform's trace id shape: a session id with its dashes stripped. */
export function traceIdFrom(traceId, clickId) {
  return traceId ?? clickId.replace(/-/g, '');
}

/** A fresh trace id in the platform's 32-hex-character shape. */
export function mintTraceId(mint = mintClickId) {
  return traceIdFrom(undefined, mint());
}

/**
 * Drop keys with no value, so an absent placement is an absent dimension rather
 * than a `null` the reporting layer has to special-case.
 */
function defined(properties) {
  return Object.fromEntries(Object.entries(properties).filter(([, value]) => value !== undefined));
}

/** An AbortSignal that fires after `ms`, or nothing where the API is absent. */
function timeoutSignal(ms) {
  try {
    return AbortSignal.timeout(ms);
  } catch {
    return undefined;
  }
}

/**
 * The `app_source` stamp from the generated config, applied after a caller's
 * own properties so no caller can relabel where a Function's telemetry came from.
 */
function appSourceStamp(config) {
  const appSource = setting(config?.appSource);
  return appSource ? { app_source: appSource } : {};
}

/**
 * Collect events and log lines for one request, then deliver them in the
 * background.
 *
 * `config` is the generated analytics config ({ key, host, release, appSource });
 * an empty key or host disables the sink silently. Every event and log line
 * carries the config's `appSource` as `app_source`. `options.serviceName` names the
 * Function on the log resource, so each Function's lines filter as a group.
 * `fetch`, `now` and `mintClickId` are injection seams for tests.
 *
 * `deliver()` is what the caller hands to `context.waitUntil`. It never throws
 * and never rejects: an unreachable host, a rejected batch and a timeout are all
 * the same outcome here - the telemetry is lost and the visitor is unaffected.
 */
export function createTelemetry(config, options) {
  const key = setting(config?.key);
  const host = setting(config?.host).replace(/\/+$/, '');
  const release = releaseFields(config?.release);
  const sourceStamp = appSourceStamp(config);
  const now = options.now ?? (() => Date.now());
  const mintId = options.mintClickId ?? mintClickId;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const events = [];
  const logs = [];

  const post = async (path, payload) => {
    const url = `${host}${path}`;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-DevTeam-Key': key },
        body: JSON.stringify(payload),
        signal: timeoutSignal(INGEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new Error(`analytics ingest ${url} did not answer within ${INGEST_TIMEOUT_MS} ms`, { cause: error });
      }
      throw error;
    }
    if (!response.ok) {
      throw new Error(`analytics ingest ${url} rejected the batch with HTTP ${response.status}`);
    }
  };

  return {
    /** One wire event; `sessionId` is the per-request random id that groups it. */
    event(name, properties, sessionId) {
      events.push({
        event_id: mintId(),
        name,
        distinct_id: SERVER_DISTINCT_ID,
        session_id: sessionId,
        timestamp: new Date(now()).toISOString(),
        ...(Object.keys(release).length > 0 ? { context: release } : {}),
        properties: defined({ ...properties, ...sourceStamp }),
      });
    },

    /** One wire log line under `traceId`. */
    log(severity, body, attributes, traceId) {
      logs.push({
        timestamp: new Date(now()).toISOString(),
        severity,
        body,
        trace_id: traceId,
        attributes: defined({ ...attributes, ...sourceStamp }),
      });
    },

    async deliver() {
      if (key === '' || host === '' || (events.length === 0 && logs.length === 0)) return;
      const batches = [];
      if (events.length > 0) batches.push(post(EVENTS_PATH, { sent_at: new Date(now()).toISOString(), events }));
      if (logs.length > 0) {
        batches.push(post(LOGS_PATH, { resource: { service_name: options.serviceName, ...release }, logs }));
      }
      const settled = await Promise.allSettled(batches);
      settled
        .filter((outcome) => outcome.status === 'rejected')
        .forEach((outcome) => console.error('[analytics] ingest failed:', String(outcome.reason)));
    },
  };
}

/**
 * Start delivery and hand it to the platform's background queue. Without
 * waitUntil the Worker may be torn down the moment the Response is returned and
 * the batch never leaves; with it the visitor already has the Response while the
 * batch is still in flight.
 */
export function handOff(context, telemetry) {
  const delivery = telemetry.deliver();
  try {
    context.waitUntil?.(delivery);
  } catch {
    /* no usable waitUntil (local dev, a test) - the delivery promise still settles */
  }
}
