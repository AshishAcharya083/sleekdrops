import type { Page } from '@playwright/test';

// A signed-in operator for specs that mock the agent: the page gets a Supabase
// project of its own (whatever the serving agent injected) and a kept Google
// session that will not expire during the run, so the panel's auth.ts restores
// it without a network call. The spec's own /api route answers GET /api/me
// with OPERATOR_REPLY, which is what lets the operator in.

export const OPERATOR_EMAIL = 'operator@example.test';

/** The reply to GET /api/me for the signed-in operator. */
export const OPERATOR_REPLY = { operator: { email: OPERATOR_EMAIL } };

/** apps/admin/src/auth.ts (OPERATOR_SESSION_KEY). */
const OPERATOR_SESSION_KEY = 'sleekdrops_operator_session';
const SUPABASE_URL = 'https://regression-project.supabase.example';

export async function signInOperator(page: Page): Promise<void> {
  // Nothing in the run may reach a real Supabase project.
  await page.route(`${SUPABASE_URL}/**`, (route) =>
    route.fulfill({ status: 401, contentType: 'application/json', body: '{"msg":"not mocked"}' }),
  );
  await page.addInitScript(
    ({ sessionKey, supabaseUrl, email }) => {
      const supabase = { SUPABASE_URL: supabaseUrl, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_regression' };
      let injected: Record<string, unknown> = { ...supabase };
      Object.defineProperty(window, '__DEVTEAM_ENV__', {
        configurable: true,
        get: () => injected,
        set: (value: Record<string, unknown>) => {
          injected = { ...value, ...supabase };
        },
      });
      const expiresAt = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
      localStorage.setItem(
        sessionKey,
        JSON.stringify({
          access_token: 'regression-access-token',
          refresh_token: 'regression-refresh-token',
          token_type: 'bearer',
          expires_in: 24 * 60 * 60,
          expires_at: expiresAt,
          user: {
            id: '00000000-0000-4000-8000-000000000001',
            aud: 'authenticated',
            role: 'authenticated',
            email,
            email_confirmed_at: new Date().toISOString(),
            app_metadata: { provider: 'google', providers: ['google'] },
            user_metadata: {},
            created_at: new Date().toISOString(),
          },
        }),
      );
    },
    { sessionKey: OPERATOR_SESSION_KEY, supabaseUrl: SUPABASE_URL, email: OPERATOR_EMAIL },
  );
}
