// Admin API requests as the panel sends them, for agent tests: the bearer
// token and the X-Platform header of the site the call is made for. A test
// sets process.env.ADMIN_TOKEN = TEST_ADMIN_TOKEN before it imports the server.

export const TEST_ADMIN_TOKEN = 'test-admin-token';

/** The app createApp() builds, as far as a request needs it. */
interface AdminApp {
  fetch(request: Request): Response | Promise<Response>;
}

export interface ApiRequest {
  method?: string;
  /** Sent as JSON. */
  body?: unknown;
}

/** A reply whose JSON the test types as the route's contract says it is; null for an empty body. */
export interface ApiReply<T> {
  status: number;
  body: T;
}

/** One request to `path` for `platform`, or with no X-Platform header when it is null. */
export async function call<T = unknown>(
  app: AdminApp,
  platform: string | null,
  path: string,
  { method = 'GET', body }: ApiRequest = {},
): Promise<ApiReply<T>> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(platform === null ? {} : { 'X-Platform': platform }),
  };
  const res = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  // A 204 carries no body to parse.
  const text = await res.text();
  return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as T };
}
