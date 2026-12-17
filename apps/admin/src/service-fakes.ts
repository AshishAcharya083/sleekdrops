/**
 * Test support: fakes of the services the panel's client code calls, handed to
 * a module through its fetch dependency.
 */
import { createAnalytics, type AnalyticsClient } from '@getdevteam/analytics-web';

/** One event as the analytics ingest received it. */
export interface IngestedEvent {
  event_id: string;
  name: string;
  distinct_id?: string;
  session_id: string;
  properties?: Record<string, unknown>;
}

/** One log line as the analytics ingest received it; `body` is the message. */
export interface IngestedLog {
  severity: string;
  body: string;
  attributes?: Record<string, unknown>;
}

/** What a caller handed to fetch, as the ingest saw it. */
export interface IngestRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/** The parts of a fetch response the SDK reads. */
export interface FakeResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface IngestFake {
  fetch: (url: string, init?: IngestRequestInit) => Promise<FakeResponse>;
  events: IngestedEvent[];
  logs: IngestedLog[];
}

/** The analytics ingest: accepts every batch and records the events and log lines it carried. */
export function analyticsIngestFake(): IngestFake {
  const events: IngestedEvent[] = [];
  const logs: IngestedLog[] = [];
  const fetch = (_url: string, init?: IngestRequestInit): Promise<FakeResponse> => {
    const payload = JSON.parse(init?.body ?? '{}') as { events?: IngestedEvent[]; logs?: IngestedLog[] };
    events.push(...(payload.events ?? []));
    logs.push(...(payload.logs ?? []));
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
  };
  return { fetch, events, logs };
}

/**
 * A real SDK client that sends to `ingest`, for tests that pin how the SDK
 * itself behaves (what reset() keeps, what a log line carries). Automatic page
 * views and error capture are off, so only what the test sends is recorded.
 */
export function ingestClient(ingest: IngestFake): AnalyticsClient {
  return createAnalytics({
    key: 'dtp_test',
    host: 'https://ingest.test',
    trackPageviews: false,
    autoCaptureErrors: false,
    fetch: ingest.fetch,
  });
}
