// Test support: a stand-in for the SearXNG service, passed to tools/webSearch.ts
// through its fetch dependency. Each query answers as its entry says; a query
// with no entry answers with no results. Every requested URL is recorded.

export type FakeSearchAnswer =
  | { results: unknown[]; unresponsive_engines?: Array<[string, string]> }
  | { status: number; body: string }
  | { rawBody: string }
  | { timeout: true };

export interface FakeSearchService {
  fetch: typeof fetch;
  readonly requested: URL[];
}

export function fakeSearchService(answers: Record<string, FakeSearchAnswer> = {}): FakeSearchService {
  const requested: URL[] = [];
  const fakeFetch = async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    requested.push(url);
    const answer = answers[url.searchParams.get('q') ?? ''] ?? { results: [] };
    if ('timeout' in answer) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    if ('status' in answer) return new Response(answer.body, { status: answer.status });
    if ('rawBody' in answer) return new Response(answer.rawBody, { headers: { 'Content-Type': 'text/html' } });
    return Response.json({ query: url.searchParams.get('q'), ...answer });
  };
  return { fetch: fakeFetch, requested };
}
