// Test support: a local stand-in for the Hera Analytics ingest that the
// telemetry exporters send OTLP/HTTP to. Every agent test that needs the
// ingest takes it from here.
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface IngestRequest {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface IngestFakeOptions {
  /** The status every request is answered with. */
  status?: number;
  /** Trace exports are answered only once this settles; any other request at once. */
  gate?: Promise<unknown>;
}

export interface IngestFake {
  url: string;
  /** Every request the ingest was sent, in the order they arrived. */
  received: IngestRequest[];
  /** The bodies of the trace exports received so far. */
  traceBodies(): string[];
  /** Every distinct X-DevTeam-Key the ingest was sent, in the order first seen; an empty string for a request without one. */
  keysSent(): string[];
  /** Resolves once `count` trace exports have arrived. */
  traceExports(count: number): Promise<void>;
  close(): Promise<void>;
}

const TRACE_EXPORT_PATH_SUFFIX = '/v1/traces';
/** Node lower-cases incoming header names. */
const KEY_HEADER = 'x-devteam-key';

export async function startIngestFake({ status = 200, gate }: IngestFakeOptions = {}): Promise<IngestFake> {
  const received: IngestRequest[] = [];
  const isTraceExport = (request: IngestRequest) => request.path.endsWith(TRACE_EXPORT_PATH_SUFFIX);
  const traceBodies = () => received.filter(isTraceExport).map(({ body }) => body);
  const waiters: Array<() => void> = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (body += chunk));
    request.on('end', () => {
      const arrived = { path: request.url ?? '', headers: request.headers, body };
      received.push(arrived);
      for (const notify of waiters.splice(0)) notify();
      const answer = () => response.writeHead(status, { 'content-type': 'application/json' }).end('{}');
      if (gate && isTraceExport(arrived)) void gate.then(answer);
      else answer();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    traceBodies,
    keysSent: () => [...new Set(received.map(({ headers }) => String(headers[KEY_HEADER] ?? '')))],
    traceExports: (count) =>
      new Promise((resolve) => {
        const check = (): void => (traceBodies().length >= count ? resolve() : void waiters.push(check));
        check();
      }),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
