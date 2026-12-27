// Supabase Auth, as the admin API checks an operator's session with it: the
// project's GET /auth/v1/user answers for an access token only while its
// session is live, so a signed-out or revoked session is refused here even
// though its token has not expired yet.
import { z } from 'zod';
import { config } from '../config.js';
import { httpStatusError } from '../lib/httpStatusError.js';
import { isTimeout } from '../lib/isTimeout.js';
import { SECOND_MS } from '../lib/timeUnits.js';
import { unreachableError } from '../lib/unreachableError.js';

const SERVICE = 'Supabase Auth';
const USER_TIMEOUT_MS = 10 * SECOND_MS;

/** The statuses Supabase Auth answers a token it does not accept with: missing, malformed, expired or revoked. */
const REFUSED_TOKEN_STATUSES: ReadonlySet<number> = new Set([401, 403]);

/** The Supabase project operators sign in to. */
export interface SupabaseAuthSettings {
  url: string;
  publishableKey: string;
}

/** The project from config, or null when the URL or the publishable key is not set. */
export function supabaseAuthSettings(): SupabaseAuthSettings | null {
  const { url, publishableKey } = config.supabase;
  return url && publishableKey ? { url, publishableKey } : null;
}

/** The fields of a Supabase user the admin API decides on. */
export interface SupabaseUser {
  id: string;
  /** '' when the account has none. */
  email: string;
  emailConfirmed: boolean;
  /** How the account signs in, such as google or email; '' when Supabase names none. */
  provider: string;
}

const userReply = z.object({
  id: z.string().min(1),
  email: z.string().nullish(),
  email_confirmed_at: z.string().nullish(),
  app_metadata: z.object({ provider: z.string().optional() }).passthrough().optional(),
});

export interface SupabaseAuthDeps {
  fetch?: typeof fetch;
}

/**
 * The user an access token belongs to, or null when Supabase does not accept
 * the token. Throws when Supabase cannot answer, so a caller fails closed
 * instead of guessing.
 */
export async function fetchSupabaseUser(
  settings: SupabaseAuthSettings,
  accessToken: string,
  deps: SupabaseAuthDeps = {},
): Promise<SupabaseUser | null> {
  const operation = 'user lookup';
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${settings.url}/auth/v1/user`, {
      headers: { apikey: settings.publishableKey, Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(USER_TIMEOUT_MS),
    });
  } catch (err) {
    if (isTimeout(err)) throw new Error(`${SERVICE} ${operation} did not answer within ${USER_TIMEOUT_MS / SECOND_MS}s`);
    throw unreachableError(SERVICE, err);
  }
  if (REFUSED_TOKEN_STATUSES.has(res.status)) {
    await res.body?.cancel();
    return null;
  }
  if (!res.ok) throw await httpStatusError(SERVICE, operation, res);
  const parsed = userReply.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new Error(`${SERVICE} ${operation} answered without a user`);
  const user = parsed.data;
  return {
    id: user.id,
    email: user.email ?? '',
    emailConfirmed: Boolean(user.email_confirmed_at),
    provider: user.app_metadata?.provider ?? '',
  };
}
