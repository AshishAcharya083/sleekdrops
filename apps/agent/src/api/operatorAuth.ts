// The one gate in front of the admin API ([agent.operator-auth]). Every /api
// route except GET /api/health needs `Authorization: Bearer <Supabase access
// token>` for a live session of an allowed operator (lib/operatorAccess.ts),
// and no route handler reads that header itself. Without a Supabase project to
// check against, every route stays shut - there is no open fallback.
//
// An accepted check is remembered for at most OPERATOR_CHECK_TTL_MS per token,
// so the panel's polling does not ask Supabase on every request, while a
// deleted allow-list row or a signed-out session stops working within about a
// minute. Refusals are never remembered. Each fresh acceptance is logged once
// by Supabase user id, never by email, so who got in and when can be traced.
import { createHash } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { isAdminOperator } from '../db/adminOperators.js';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger, type Logger } from '../lib/log.js';
import { OperatorAccessError, operatorFromUser, type Operator } from '../lib/operatorAccess.js';
import { MINUTE_MS } from '../lib/timeUnits.js';
import {
  fetchSupabaseUser,
  supabaseAuthSettings,
  type SupabaseAuthSettings,
  type SupabaseUser,
} from '../tools/supabaseAuth.js';
import type { ApiEnv } from './platform.js';

export const HEALTH_PATH = '/api/health';
export const OPERATOR_CHECK_TTL_MS = MINUTE_MS;

const BEARER = /^Bearer\s+(\S+)\s*$/i;

export interface OperatorAuthDeps {
  /** The project sessions are checked against; config's unless a test supplies one, null when not configured. */
  settings?: SupabaseAuthSettings | null;
  /** The user a token belongs to, or null when Supabase does not accept it. */
  fetchUser?: (settings: SupabaseAuthSettings, accessToken: string) => Promise<SupabaseUser | null>;
  /** Whether a lower-cased email is on the allow-list. */
  isOperator?: (email: string) => Promise<boolean>;
  now?: () => number;
  log?: Logger;
}

export function operatorAuth(deps: OperatorAuthDeps = {}): MiddlewareHandler<ApiEnv> {
  const settings = deps.settings === undefined ? supabaseAuthSettings() : deps.settings;
  const fetchUser = deps.fetchUser ?? ((project, token) => fetchSupabaseUser(project, token));
  const isOperator = deps.isOperator ?? isAdminOperator;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? createLogger('operator-auth');
  const accepted = new Map<string, { operator: Operator; expiresAtMs: number }>();

  async function check(header: string | undefined): Promise<Operator> {
    if (!settings) throw new OperatorAccessError('not_configured');
    const token = BEARER.exec(header ?? '')?.[1];
    if (!token) throw new OperatorAccessError('missing_token');
    const key = createHash('sha256').update(token).digest('hex');
    const cached = accepted.get(key);
    if (cached && cached.expiresAtMs > now()) return cached.operator;
    accepted.delete(key);

    let user: SupabaseUser | null;
    try {
      user = await fetchUser(settings, token);
    } catch (err) {
      throw new OperatorAccessError('check_failed', null, { cause: err });
    }
    if (!user) throw new OperatorAccessError('invalid_token');
    const signedIn = user;
    const operator = await operatorFromUser(signedIn, async (email) => {
      try {
        return await isOperator(email);
      } catch (err) {
        throw new OperatorAccessError('check_failed', signedIn.id, { cause: err });
      }
    });
    forgetExpired();
    accepted.set(key, { operator, expiresAtMs: now() + OPERATOR_CHECK_TTL_MS });
    log.info('admin sign-in accepted', { supabase_user_id: operator.userId });
    return operator;
  }

  function forgetExpired(): void {
    const at = now();
    for (const [key, entry] of accepted) if (entry.expiresAtMs <= at) accepted.delete(key);
  }

  return async (c, next) => {
    if (c.req.path === HEALTH_PATH) return next();
    let operator: Operator;
    try {
      operator = await check(c.req.header('Authorization'));
    } catch (err) {
      if (!(err instanceof OperatorAccessError)) throw err;
      log.warn('admin request refused', {
        reason: err.reason,
        supabase_user_id: err.userId,
        method: c.req.method,
        path: c.req.path,
        ...(err.cause === undefined ? {} : errorLogFields(err.cause)),
      });
      return c.json({ error: err.message }, err.status);
    }
    c.set('operator', operator);
    return next();
  };
}
