// Test support: a stand-in for Meta's Graph API, answering the Facebook
// adapter's and the Meta sign-in's requests in place of fetch. Each request is
// recorded as the adapter built it - edge, form body, bearer header - so a test
// asserts on what was sent, and a request no route answers gets Graph's own
// error envelope.
export interface RecordedCall {
  path: string;
  method: string;
  params: Record<string, string>;
  /** The whole request URL, so a test can prove the token is not in it. */
  url: string;
  authorization: string | null;
}

export interface Reply {
  status?: number;
  body: unknown;
}

export type Route = [RegExp, (call: RecordedCall) => Reply];

/** A Graph error in the envelope the real API uses. */
export function graphError(message: string, code: number, status = 400): Reply {
  return { status, body: { error: { message, type: 'OAuthException', code } } };
}

/** A token Meta is happy with. `expiresAt` 0 is its "this one never expires". */
export function debugToken(expiresAt = 0, isValid = true): Route {
  return [/^GET debug_token$/, () => ({ body: { data: { is_valid: isValid, expires_at: expiresAt } } })];
}

export function mockGraph(routes: Route[]): { fetch: typeof globalThis.fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    // The version segment, whichever FACEBOOK_GRAPH_VERSION names.
    const path = url.pathname.replace(/^\/v\d+\.\d+\//, '');
    const params =
      method === 'POST'
        ? Object.fromEntries(new URLSearchParams(String(init?.body ?? '')))
        : Object.fromEntries(url.searchParams);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: RecordedCall = {
      path,
      method,
      params,
      url: url.toString(),
      authorization: headers.Authorization ?? null,
    };
    calls.push(call);
    const route = routes.find(([match]) => match.test(`${method} ${path}`));
    const reply: Reply = route
      ? route[1](call)
      : graphError(`no stub for ${method} ${path}`, 803, 404);
    return new Response(JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}
