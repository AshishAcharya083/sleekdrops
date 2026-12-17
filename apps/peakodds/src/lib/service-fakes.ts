// Test support: fakes of the services PeakOdds talks to, passed to a module
// through its fetch dependency.

type Row = Readonly<Record<string, unknown>>;

export interface DataApiRequest {
  readonly url: URL;
  readonly init: RequestInit | undefined;
}

/**
 * A fetch that answers like the Supabase Data API over the shared `tables`, by
 * name: it keeps the rows every `column=eq.value` filter matches, orders them
 * by `order=<column>.asc`, pages them by `limit` and `offset`, and records what
 * it was asked.
 */
export function fakeDataApi(tables: Readonly<Record<string, readonly Row[]>>) {
  const requests: DataApiRequest[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    requests.push({ url, init });
    const table = url.pathname.replace(/^\/rest\/v1\//, '');
    const rows = Object.hasOwn(tables, table) ? tables[table] : undefined;
    if (!rows) return new Response('{"message":"no such table"}', { status: 404 });
    return Response.json(selectRows(rows, url.searchParams));
  };
  return { fetch, requests };
}

function selectRows(rows: readonly Row[], params: URLSearchParams): Row[] {
  const filters = [...params].filter(([, value]) => value.startsWith('eq.'));
  const matching = rows.filter((row) => filters.every(([column, value]) => String(row[column]) === value.slice(3)));
  const orderColumn = params.get('order')?.replace(/\.asc$/, '');
  const ordered = orderColumn
    ? [...matching].sort((a, b) => String(a[orderColumn]).localeCompare(String(b[orderColumn])))
    : matching;
  const offset = Number(params.get('offset') ?? 0);
  const limit = Number(params.get('limit') ?? ordered.length);
  return ordered.slice(offset, offset + limit);
}

/** One batch the analytics ingest received. */
export interface IngestRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly signal: AbortSignal | null | undefined;
}

/**
 * A fetch that answers like the Hera Analytics ingest: it records every batch
 * and accepts it with a 202, or answers with `respond` for a host that refuses
 * a batch or never answers.
 */
export function fakeIngest(respond: () => Promise<Response> = async () => new Response(null, { status: 202 })) {
  const requests: IngestRequest[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    requests.push({
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: JSON.parse(String(init?.body)),
      signal: init?.signal,
    });
    return respond();
  };
  return { fetch, requests };
}
