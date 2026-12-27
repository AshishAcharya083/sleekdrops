// Who may use the admin API: a live Supabase session, signed in with Google,
// whose confirmed email is on the admin_operators allow-list. Every refusal is
// an OperatorAccessError carrying the status it is answered with and a reason
// the refusal is logged under; api/operatorAuth.ts is the one place that asks.
import type { SupabaseUser } from '../tools/supabaseAuth.js';

/** Why a request was refused, as its log line names it. */
export const OPERATOR_REFUSAL_REASONS = [
  'missing_token',
  'invalid_token',
  'not_google',
  'email_unconfirmed',
  'not_allowed',
  'not_configured',
  'check_failed',
] as const;
export type OperatorRefusalReason = (typeof OPERATOR_REFUSAL_REASONS)[number];

export function isOperatorRefusalReason(value: unknown): value is OperatorRefusalReason {
  return typeof value === 'string' && (OPERATOR_REFUSAL_REASONS as readonly string[]).includes(value);
}

export const SIGN_IN_REQUIRED_ERROR = 'sign in with Google to use the admin';
export const SESSION_ENDED_ERROR = 'your sign-in has expired or was signed out - sign in again';
export const GOOGLE_SIGN_IN_REQUIRED_ERROR = 'this account did not sign in with Google - sign out and continue with Google';
export const EMAIL_UNCONFIRMED_ERROR = 'Google has not confirmed this account\'s email, so it cannot use the admin';
export const OPERATOR_NOT_ALLOWED_ERROR = 'this Google account is not allowed to use the admin';
export const SIGN_IN_NOT_CONFIGURED_ERROR =
  'admin sign-in is not configured on this server: set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY';
export const SIGN_IN_CHECK_FAILED_ERROR = 'Supabase could not check this sign-in just now - try again shortly';

const REFUSALS: Record<OperatorRefusalReason, { status: 401 | 403 | 503; message: string }> = {
  missing_token: { status: 401, message: SIGN_IN_REQUIRED_ERROR },
  invalid_token: { status: 401, message: SESSION_ENDED_ERROR },
  not_google: { status: 403, message: GOOGLE_SIGN_IN_REQUIRED_ERROR },
  email_unconfirmed: { status: 403, message: EMAIL_UNCONFIRMED_ERROR },
  not_allowed: { status: 403, message: OPERATOR_NOT_ALLOWED_ERROR },
  not_configured: { status: 503, message: SIGN_IN_NOT_CONFIGURED_ERROR },
  check_failed: { status: 503, message: SIGN_IN_CHECK_FAILED_ERROR },
};

/** A request the admin API will not serve: 401 signed out, 403 signed in but not allowed, 503 unable to check. */
export class OperatorAccessError extends Error {
  override readonly name = 'OperatorAccessError';
  readonly status: 401 | 403 | 503;

  constructor(
    readonly reason: OperatorRefusalReason,
    /** The Supabase user the session belongs to, when the refusal got that far. */
    readonly userId: string | null = null,
    options?: ErrorOptions,
  ) {
    super(REFUSALS[reason].message, options);
    this.status = REFUSALS[reason].status;
  }
}

/** An operator the admin API serves. The email is personal data: it is never logged or sent to analytics. */
export interface Operator {
  userId: string;
  email: string;
}

/** The session's user as an operator, or the refusal that keeps them out. */
export async function operatorFromUser(
  user: SupabaseUser,
  isOperator: (email: string) => Promise<boolean>,
): Promise<Operator> {
  if (user.provider !== 'google') throw new OperatorAccessError('not_google', user.id);
  const email = user.email.toLowerCase();
  if (!user.emailConfirmed || email === '') throw new OperatorAccessError('email_unconfirmed', user.id);
  if (!(await isOperator(email))) throw new OperatorAccessError('not_allowed', user.id);
  return { userId: user.id, email };
}
