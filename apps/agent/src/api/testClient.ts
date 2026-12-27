// Admin API requests as the panel sends them, for agent tests: a signed-in
// operator's access token and the X-Platform header of the site the call is
// made for. A test builds its app with createApp({ operatorAuth: TEST_OPERATOR_AUTH }),
// which accepts TEST_ACCESS_TOKEN as an allowed Google operator without asking
// Supabase or the allow-list.
import type { OperatorAuthDeps } from './operatorAuth.js';

export const TEST_ACCESS_TOKEN = 'test-operator-access-token';
export const TEST_OPERATOR_EMAIL = 'operator@example.test';

/** The Supabase project and allow-list the test operator is checked against: both answer from memory. */
export const TEST_OPERATOR_AUTH: OperatorAuthDeps = {
  settings: { url: 'https://supabase.example.test', publishableKey: 'sb_publishable_test' },
  fetchUser: async (_settings, accessToken) =>
    accessToken === TEST_ACCESS_TOKEN
      ? { id: 'test-operator-user-id', email: TEST_OPERATOR_EMAIL, emailConfirmed: true, provider: 'google' }
      : null,
  isOperator: async (email) => email === TEST_OPERATOR_EMAIL,
};

/** The Authorization header of a request the test operator sends. */
export const TEST_AUTH_HEADER = { Authorization: `Bearer ${TEST_ACCESS_TOKEN}` } as const;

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
    ...TEST_AUTH_HEADER,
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
