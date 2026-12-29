/**
 * The operator's Google sign-in, as rules and wording: where Supabase sends the
 * operator back to, which screen each sign-in state shows and what the agent's
 * refusals mean. channels.ts (readOAuthCallback) reads the redirect itself.
 *
 * Pure, the same way channels.ts is, so every rule here is pinned by
 * sign-in.test.ts. auth.ts owns the Supabase client and the session; App.tsx
 * wires the two together.
 */

import type { ApiError } from './api-error';
import type { OAuthCallback } from './channels';

/** Where Supabase sends the operator back to after Google, on the panel's own origin. */
export const SIGN_IN_CALLBACK_PATH = '/auth/callback';

/** Shown when Google sends the operator back to SIGN_IN_CALLBACK_PATH with no code. */
export const SIGN_IN_NO_CODE_MESSAGE = 'Google sent you back without a sign-in code. Try again.';

/** What the agent made of the operator's sign-in, from GET /api/me and every later reply. */
export type OperatorCheck =
  | { kind: 'pending' }
  | { kind: 'allowed'; email: string }
  | { kind: 'not_allowed' }
  | { kind: 'failed'; error: ApiError };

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
  | { kind: 'check_failed'; email: string; error: ApiError }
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
      return { kind: 'check_failed', email, error: state.check.error };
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

/** Shown when the admin sign-up hook refused the Google account before Supabase created a user for it. */
export const NOT_ON_ALLOW_LIST_MESSAGE = 'This Google account is not on the admin allow-list.';

/**
 * The sign-in screen's sentence for a return from Google that brought no code:
 * none for a sign-in the operator cancelled, the allow-list refusal, or the
 * provider's own words.
 */
export function signInCallbackError(callback: Exclude<OAuthCallback, { kind: 'code' }>): string | null {
  switch (callback.kind) {
    case 'cancelled':
      return null;
    case 'not_allowed':
      return NOT_ON_ALLOW_LIST_MESSAGE;
    case 'failed':
      return signInFailureText(callback.message);
  }
}

export const SIGN_IN_NOT_CONFIGURED = 'Admin sign-in is not configured on this server.';
export const SESSION_ENDED_MESSAGE = 'Your sign-in ended. Sign in again.';
