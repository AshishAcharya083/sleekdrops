// Test support: the spans withJobSpan (and anything else using the
// OpenTelemetry API inside it) records, captured in memory. Tests outside
// lib/telemetry*.ts may not import @opentelemetry packages, so this is the one
// recorder every agent test uses. In-process only: it does not load the http,
// undici or pg instrumentations - telemetry.db.test.ts proves those against
// the real bootstrap.
import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
  type ReadableSpan,
} from '@opentelemetry/sdk-trace';

export interface RecordedSpan {
  name: string;
  attributes: Record<string, string | number | boolean>;
  status: 'unset' | 'ok' | 'error';
  statusMessage: string | undefined;
  traceId: string;
  spanId: string;
  parentSpanId: string | undefined;
}

export interface SpanRecording {
  /** Ended spans recorded so far, in end order. */
  spans(): RecordedSpan[];
  /** Uninstalls the recorder and restores the previous global provider/context manager. */
  stop(): Promise<void>;
}

const STATUS: Record<SpanStatusCode, RecordedSpan['status']> = {
  [SpanStatusCode.UNSET]: 'unset',
  [SpanStatusCode.OK]: 'ok',
  [SpanStatusCode.ERROR]: 'error',
};

/**
 * Start recording. One recording at a time, and never alongside started
 * telemetry: the global provider can be registered once, so a second one
 * throws rather than recording nothing.
 */
export function recordSpans(): SpanRecording {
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
  return {
    spans: () => exporter.getFinishedSpans().map(recorded),
    stop: async () => {
      await provider.shutdown();
      trace.disable();
      context.disable();
    },
  };
}

function recorded(span: ReadableSpan): RecordedSpan {
  const attributes: RecordedSpan['attributes'] = {};
  for (const [key, value] of Object.entries(span.attributes)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') attributes[key] = value;
  }
  return {
    name: span.name,
    attributes,
    status: STATUS[span.status.code],
    statusMessage: span.status.message,
    traceId: span.spanContext().traceId,
    spanId: span.spanContext().spanId,
    parentSpanId: span.parentSpanContext?.spanId,
  };
}
