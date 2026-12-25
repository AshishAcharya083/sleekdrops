export interface WebAccessCall {
  method: string | undefined;
  path: string;
  authorization: string | null;
  contentType: string | null;
  body: Record<string, unknown>;
}

export type WebAccessReply = { status?: number; body: unknown } | { status?: number; text: string } | { fails: Error };

export interface FakeWebAccess {
  fetch: typeof fetch;
  readonly calls: WebAccessCall[];
}

export function fakeWebAccess(answer: (call: WebAccessCall) => WebAccessReply | Promise<WebAccessReply>): FakeWebAccess {
  const calls: WebAccessCall[] = [];
  const fakeFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const headers = new Headers(init?.headers);
    const call = {
      method: init?.method,
      path: url.pathname,
      authorization: headers.get('authorization'),
      contentType: headers.get('content-type'),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    };
    calls.push(call);
    const reply = await answer(call);
    if ('fails' in reply) throw reply.fails;
    if ('text' in reply) return new Response(reply.text, { status: reply.status ?? 200 });
    return Response.json(reply.body, { status: reply.status ?? 200 });
  };
  return { fetch: fakeFetch, calls };
}

export function found(results: unknown[]): WebAccessReply {
  return { body: { results, providers: ['searxng'], attempts: [], warnings: [], cached: false } };
}

export function failed(status: number, kind: string, message: string): WebAccessReply {
  return { status, body: { error: { kind, message, attempts: [], cached: false } } };
}

export function paceReached(wait: string): WebAccessReply {
  const message = `The search limit is reached. Try again in ${wait}. searxng: pace limit reached: 20/minute; tinyfish: not configured`;
  return failed(503, 'rate_limited', message);
}

export function unreachable(): WebAccessReply {
  return { fails: new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }) };
}
