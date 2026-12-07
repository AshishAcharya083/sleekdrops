// Test support: the spans withJobSpan (and anything else using the
// OpenTelemetry API inside it) records, captured in memory. Tests outside
// lib/telemetry*.ts may not import @opentelemetry packages, so this is the one
// recorder every agent test uses. In-process only: it does not load the http,
// undici or pg instrumentations - telemetry.db.test.ts proves those against
// the real bootstrap.
import { context, SpanStatusCode, trace, type Tracer } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BatchSpanProcessor,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
  type ReadableSpan,
  type SpanExporter,
} from '@opentelemetry/sdk-trace';
import { HOUR_MS } from './timeUnits.js';

export type RecordedSpanStatus = { code: 'unset' | 'ok' | 'error'; message?: string };

export interface RecordedSpan {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId: string | undefined;
  attributes: Record<string, unknown>;
  status: RecordedSpanStatus;
}

export interface SpanRecording {
  /** Every span that has ended since recordSpans() or the last reset(), in the order they ended. */
  spans(): RecordedSpan[];
  /** Forgets what has been recorded so far. */
  reset(): void;
  /** Unregisters the recorder. Call it in after(). */
  stop(): Promise<void>;
}

const STATUS_CODE: Record<SpanStatusCode, RecordedSpanStatus['code']> = {
  [SpanStatusCode.UNSET]: 'unset',
  [SpanStatusCode.OK]: 'ok',
  [SpanStatusCode.ERROR]: 'error',
};

interface Recorder {
  exporter: InMemorySpanExporter;
  provider: TracerProvider;
  recordings: number;
}

/** The global provider can be registered once, so every recording in a process shares one recorder. */
let recorder: Recorder | null = null;

/**
 * Start recording. Recordings made while another is running share its
 * recorder and see only the spans that end after they start; the recorder is
 * unregistered when the last of them stops. Throws when a provider other than
 * the recorder - started telemetry - is already registered, rather than
 * recording nothing.
 */
export function recordSpans(): SpanRecording {
  const active = (recorder ??= installRecorder());
  active.recordings += 1;
  const finished = () => active.exporter.getFinishedSpans();
  let recordedBefore = finished().length;
  /** Set by stop(): a stopped recording keeps what it saw and sees nothing more. */
  let stoppedWith: RecordedSpan[] | undefined;
  const spans = () => stoppedWith ?? finished().slice(recordedBefore).map(recorded);
  return {
    spans,
    reset: () => {
      if (stoppedWith) stoppedWith = [];
      else recordedBefore = finished().length;
    },
    stop: async () => {
      if (stoppedWith) return;
      stoppedWith = spans();
      active.recordings -= 1;
      if (active.recordings > 0) return;
      recorder = null;
      await active.provider.shutdown();
      trace.disable();
      context.disable();
    },
  };
}

function installRecorder(): Recorder {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  const contextManager = new AsyncLocalStorageContextManager().enable();
  if (!context.setGlobalContextManager(contextManager)) {
    contextManager.disable();
    throw new Error('recordSpans: a context manager is already registered');
  }
  if (!trace.setGlobalTracerProvider(provider)) {
    context.disable();
    throw new Error('recordSpans: a tracer provider is already registered');
  }
  return { exporter, provider, recordings: 0 };
}

function recorded(span: ReadableSpan): RecordedSpan {
  const status: RecordedSpanStatus = { code: STATUS_CODE[span.status.code] };
  if (span.status.message !== undefined) status.message = span.status.message;
  return {
    name: span.name,
    traceId: span.spanContext().traceId,
    spanId: span.spanContext().spanId,
    parentSpanId: span.parentSpanContext?.spanId,
    attributes: { ...span.attributes },
    status,
  };
}

/** Longer than any test runs, so a batch is exported only when it is flushed. */
const SCHEDULED_EXPORT_DELAY_MS = HOUR_MS;

export interface BatchedTracer {
  tracer: Tracer;
  /** Exports every span ended so far through the batch processor. */
  flush(): Promise<void>;
  /** Shuts the pipeline down. Call it in afterEach(). */
  shutdown(): Promise<void>;
}

/**
 * A tracer whose spans reach `exporter` through a batch processor, as the
 * telemetry bootstrap sends them to the ingest. Not registered globally, so it
 * works beside recordSpans().
 */
export function batchedTracer(exporter: SpanExporter): BatchedTracer {
  const processor = new BatchSpanProcessor({ exporter, scheduledDelayMillis: SCHEDULED_EXPORT_DELAY_MS });
  const provider = new TracerProvider({ spanProcessors: [processor] });
  return {
    tracer: provider.getTracer('test'),
    flush: () => processor.forceFlush(),
    shutdown: () => provider.shutdown(),
  };
}
