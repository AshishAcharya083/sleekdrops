/**
 * The boot telemetry check: proof, from inside the running container, that
 * Hera Analytics accepts what this process exports. The agent sends one
 * request to its own admin API tagged with a fresh session id, and waits for
 * the ingest to answer 2xx to the trace export that carries that request's
 * server span.
 *
 * Acceptance by the ingest is the strongest proof the container can give by
 * itself: reading the span back needs a query-capable analytics key, which
 * would let the container read the whole project's analytics.
 */
import { ExportResultCode, type ExportResult } from '@opentelemetry/core';
import { SpanKind } from '@opentelemetry/api';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { SESSION_ATTRIBUTE, SESSION_HEADER } from './telemetrySession.js';

/** How long the whole check may take before the agent gives up and exits; inside app.yml's startupSeconds. */
export const TELEMETRY_CHECK_TIMEOUT_MS = 120_000;
/** The request the agent sends to its own admin API. */
const SELF_REQUEST_TIMEOUT_MS = 10_000;
/** The wait between flushes while the tagged span has not been exported, and before re-sending a refused export. */
const RETRY_INTERVAL_MS = 2_000;
/** Answers from the admin API with no X-Platform header, so the request needs nothing but the token. */
const SELF_REQUEST_PATH = '/api/platforms';

type ExportListener = (spans: readonly ReadableSpan[], result: ExportResult) => void;

/**
 * The trace exporter, with every export's result reported to whoever watches
 * it. Exports pass through unchanged.
 */
export class WatchedSpanExporter implements SpanExporter {
  private readonly listeners = new Set<ExportListener>();

  constructor(private readonly inner: SpanExporter) {}

  export(spans: ReadableSpan[], resultCallback: (result: ExportResult) => void): void {
    this.inner.export(spans, (result) => {
      for (const listener of this.listeners) listener(spans, result);
      resultCallback(result);
    });
  }

  /** Calls `listener` with each export's spans and result until the returned function is called. */
  watch(listener: ExportListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Exports `spans` once more, straight to the ingest, without telling the watchers. */
  resend(spans: readonly ReadableSpan[]): Promise<ExportResult> {
    return new Promise((resolve) => this.inner.export([...spans], resolve));
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush?.() ?? Promise.resolve();
  }
}

/** The trace pipeline the check reads: the watched exporter and a flush of the spans buffered ahead of it. */
export interface TracePipeline {
  exporter: WatchedSpanExporter;
  flush(): Promise<void>;
}

/** Where the agent's own admin API answers, and the token it asks for (empty when it asks for none). */
export interface SelfRequestTarget {
  baseUrl: string;
  adminToken: string;
}

export type TelemetryCheckResult =
  | { ok: true; sessionId: string; elapsedMs: number }
  | { ok: false; sessionId: string; reason: string; statusCode?: number };

export interface TelemetryCheckDeps {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  newSessionId?: () => string;
}

/**
 * Send the tagged request and wait, within TELEMETRY_CHECK_TIMEOUT_MS, for the
 * ingest to accept the export holding its server span. A refused export is
 * sent again until it is accepted or the bound runs out.
 */
export async function checkTelemetryDelivery(
  target: SelfRequestTarget,
  pipeline: TracePipeline,
  deps: TelemetryCheckDeps = {},
): Promise<TelemetryCheckResult> {
  const { fetch: fetchFn = fetch, now = Date.now, sleep: wait = sleep, newSessionId = randomSessionId } = deps;
  const startedAt = now();
  const deadline = startedAt + TELEMETRY_CHECK_TIMEOUT_MS;
  const sessionId = newSessionId();

  let delivery: { spans: readonly ReadableSpan[]; result: ExportResult } | undefined;
  const stopWatching = pipeline.exporter.watch((spans, result) => {
    if (spans.some((span) => isTaggedServerSpan(span, sessionId))) delivery = { spans, result };
  });
  try {
    const requestFailure = await sendSelfRequest(target, sessionId, fetchFn);
    if (requestFailure) return { ok: false, sessionId, reason: requestFailure };

    for (;;) {
      if (!delivery) {
        // A flush rejects when its export was refused or timed out; the watcher
        // has already recorded a refusal, and anything else is tried again.
        await pipeline.flush().catch(() => {});
      } else if (delivery.result.code !== ExportResultCode.SUCCESS) {
        delivery = { spans: delivery.spans, result: await pipeline.exporter.resend(delivery.spans) };
      }
      if (delivery?.result.code === ExportResultCode.SUCCESS) {
        return { ok: true, sessionId, elapsedMs: now() - startedAt };
      }
      const remainingMs = deadline - now();
      if (remainingMs <= 0) return timedOut(sessionId, delivery?.result);
      await wait(Math.min(RETRY_INTERVAL_MS, remainingMs));
    }
  } finally {
    stopWatching();
  }
}

/** A 32-hex id in the shape the admin panel's analytics session uses, so the span records it as session_id. */
function randomSessionId(): string {
  return randomBytes(16).toString('hex');
}

function isTaggedServerSpan(span: ReadableSpan, sessionId: string): boolean {
  return span.kind === SpanKind.SERVER && span.attributes[SESSION_ATTRIBUTE] === sessionId;
}

/** Null once the request has been answered, whatever its status; else why it was not. Never reads the body into a log. */
async function sendSelfRequest(
  target: SelfRequestTarget,
  sessionId: string,
  fetchFn: typeof fetch,
): Promise<string | null> {
  const headers: Record<string, string> = { [SESSION_HEADER]: sessionId };
  if (target.adminToken) headers.Authorization = `Bearer ${target.adminToken}`;
  try {
    const response = await fetchFn(`${target.baseUrl}${SELF_REQUEST_PATH}`, {
      headers,
      signal: AbortSignal.timeout(SELF_REQUEST_TIMEOUT_MS),
    });
    // Read to the end, so the server has finished the request and ended its span.
    await response.arrayBuffer();
    return null;
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      return `the agent's own GET ${SELF_REQUEST_PATH} did not answer within ${SELF_REQUEST_TIMEOUT_MS}ms`;
    }
    return `the agent's own GET ${SELF_REQUEST_PATH} failed (${err instanceof Error ? err.name : 'unknown error'})`;
  }
}

function timedOut(sessionId: string, lastResult: ExportResult | undefined): TelemetryCheckResult {
  const limit = `within ${TELEMETRY_CHECK_TIMEOUT_MS}ms`;
  if (!lastResult) {
    return { ok: false, sessionId, reason: `no trace export carried the tagged request's span ${limit}` };
  }
  const statusCode = httpStatusOf(lastResult.error);
  return {
    ok: false,
    sessionId,
    reason: `Hera Analytics did not accept the trace export ${limit}`,
    ...(statusCode === undefined ? {} : { statusCode }),
  };
}

/** The ingest's HTTP status on a refused export; the error's message can carry the response body, so only the code is read. */
function httpStatusOf(error: Error | undefined): number | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'number' ? code : undefined;
}
