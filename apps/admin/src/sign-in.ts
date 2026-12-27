/**
 * The operator's Google sign-in, as rules and wording: where Supabase sends the
 * operator back to, what that redirect carried, which screen each sign-in state
 * shows and what the agent's refusals mean.
 *
 * Pure and dependency-free, the same way channels.ts is, so every rule here is
 * pinned by sign-in.test.ts. auth.ts owns the Supabase client and the session;
 * App.tsx wires the two together.
 */

/** Where Supabase sends the operator back to after Google, on the panel's own origin. */
export const SIGN_IN_CALLBACK_PATH = '/auth/callback';

/** What Supabase sent the operator back with. */
export type SignInCallback =
  | { kind: 'code'; code: string }
  | { kind: 'cancelled' }
  | { kind: 'failed'; message: string };

/** Google's (and so Supabase's) answer when the operator closed the dialog or said no. */
const CANCELLED_ERROR = 'access_denied';

export const SIGN_IN_NO_CODE_MESSAGE = 'Google sent you back without a sign-in code. Try again.';

/** The sign-in this page load came back from, or null when this page is not its callback. */
export function readSignInCallback(location: Pick<Location, 'pathname' | 'search'>): SignInCallback | null {
  if (location.pathname !== SIGN_IN_CALLBACK_PATH) return null;
  const params = new URLSearchParams(location.search);
  const error = params.get('error');
  if (error === CANCELLED_ERROR) return { kind: 'cancelled' };
  if (error) return { kind: 'failed', message: params.get('error_description') || error };
  const code = params.get('code');
  if (code) return { kind: 'code', code };
  return { kind: 'failed', message: SIGN_IN_NO_CODE_MESSAGE };
}

/** What the agent made of the operator's sign-in, from GET /api/me and every later reply. */
export type OperatorCheck =
  | { kind: 'pending' }
  | { kind: 'allowed'; email: string }
  | { kind: 'not_allowed' }
  | { kind: 'failed'; message: string };

/** Everything the panel knows about who is signed in. */
export interface OperatorAuthState {
  /** Whether the agent gave the page its Supabase project and publishable key. */
  configured: boolean;
  /** The Google session: undefined while it is restored or a code exchanged, null when there is none. */
  session: { email: string } | null | undefined;
  check: OperatorCheck;
  /** Why the last sign-in did not finish, shown on the sign-in screen. */
  signInError: string | null;
}

/** The one screen the panel shows. Only `panel` has tabs, and only it polls. */
export type OperatorScreen =
  | { kind: 'not_configured' }
  | { kind: 'loading' }
  | { kind: 'sign_in'; error: string | null }
  | { kind: 'not_allowed'; email: string }
  | { kind: 'check_failed'; email: string; message: string }
  | { kind: 'panel'; email: string };

export function operatorScreen(state: OperatorAuthState): OperatorScreen {
  if (!state.configured) return { kind: 'not_configured' };
  if (state.session === undefined) return { kind: 'loading' };
  if (state.session === null) return { kind: 'sign_in', error: state.signInError };
  const { email } = state.session;
  switch (state.check.kind) {
    case 'pending':
      return { kind: 'loading' };
    case 'not_allowed':
      return { kind: 'not_allowed', email };
    case 'failed':
      return { kind: 'check_failed', email, message: state.check.message };
    case 'allowed':
      return { kind: 'panel', email: state.check.email };
  }
}

/** What an agent refusal means for the sign-in: the session is over, or the account is not on the list. */
export type AuthRefusal = 'signed_out' | 'not_allowed';

/** The agent answers 401 for a missing, invalid or expired sign-in and 403 for an account it will not let in. */
export function authRefusalForStatus(status: number): AuthRefusal | null {
  if (status === 401) return 'signed_out';
  if (status === 403) return 'not_allowed';
  return null;
}

/**
 * The sign-in screen's sentence for a sign-in Google or Supabase did not
 * finish: the provider's own words when it gave any. These are not agent
 * replies, so they never go through describeApiError.
 */
export function signInFailureText(failure: unknown): string {
  const detail = (typeof failure === 'string' ? failure : failure instanceof Error ? failure.message : '').trim();
  return detail ? `Sign-in did not finish: ${detail}` : 'Sign-in did not finish. Try again.';
}

export const SIGN_IN_NOT_CONFIGURED = 'Sign-in is not configured on this server.';
export const SESSION_ENDED_MESSAGE = 'Your sign-in ended. Sign in again.';
