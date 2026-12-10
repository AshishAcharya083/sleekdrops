/**
 * Test support: fakes of the services the site's client code calls, handed to a
 * module through its fetch dependency (or installed as the global `fetch`).
 */

/** One event as the analytics ingest received it. */
export interface IngestedEvent {
  event_id: string;
  name: string;
  distinct_id?: string;
  session_id: string;
  properties?: Record<string, unknown>;
  /** Where the SDK names the platform, the SDK and the release (`app_version`, `commit_sha`). */
  context?: Record<string, unknown>;
}

/** One log line as the analytics ingest received it; `body` is the message. */
export interface IngestedLog {
  severity: string;
  body: string;
  trace_id?: string;
  attributes?: Record<string, unknown>;
}

/** One logs batch: its lines and the `resource` that names their release. */
export interface IngestedLogBatch {
  resource: Record<string, unknown>;
  logs: IngestedLog[];
}

/** The environment's feedback audience, as the flags host answers it. */
export type FeedbackAudience = 'everyone' | 'nobody';

export interface IngestFakeOptions {
  /** Where received events go; pass an array to share it with other fakes. */
  events?: IngestedEvent[];
  logs?: IngestedLog[];
  logBatches?: IngestedLogBatch[];
  feedbackAudience?: FeedbackAudience;
  /**
   * How the ingest answers a batch it has recorded, for a host that refuses,
   * is unreachable or never answers. Accepts with a 200 unless given.
   */
  respond?: () => Promise<FakeResponse>;
}

/** What a caller handed to fetch, as the ingest saw it. */
export interface IngestRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/** One request the ingest received. */
export interface IngestRequest {
  url: string;
  init?: IngestRequestInit;
}

/** The parts of a fetch response the SDK reads. */
export interface FakeResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface IngestFake {
  fetch: (url: string, init?: IngestRequestInit) => Promise<FakeResponse>;
  requests: IngestRequest[];
  events: IngestedEvent[];
  logs: IngestedLog[];
  logBatches: IngestedLogBatch[];
}

const FEEDBACK_CONFIG_PATH = '/api/analytics/feedback/config';

const answer = (body: unknown): Promise<FakeResponse> =>
  Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });

/** An ingest answer with this HTTP status and an empty body. */
export const ingestAnswer = (status: number): Promise<FakeResponse> =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve({}) });

/**
 * The analytics ingest and the feedback-audience endpoint of the flags host:
 * accepts every batch, records what it carried, and answers the feedback config
 * with the audience it was given (nobody unless told otherwise).
 */
export function analyticsIngestFake(options: IngestFakeOptions = {}): IngestFake {
  const events = options.events ?? [];
  const logs = options.logs ?? [];
  const logBatches = options.logBatches ?? [];
  const requests: IngestRequest[] = [];
  const fetch = (url: string, init?: IngestRequestInit): Promise<FakeResponse> => {
    if (url.endsWith(FEEDBACK_CONFIG_PATH)) return answer({ mode: options.feedbackAudience ?? 'nobody' });
    requests.push({ url, init });
    const payload = JSON.parse(init?.body ?? '{}') as {
      events?: IngestedEvent[];
      logs?: IngestedLog[];
      resource?: Record<string, unknown>;
    };
    events.push(...(payload.events ?? []));
    if (payload.logs) {
      logs.push(...payload.logs);
      logBatches.push({ resource: payload.resource ?? {}, logs: payload.logs });
    }
    return options.respond ? options.respond() : answer({});
  };
  return { fetch, requests, events, logs, logBatches };
}
