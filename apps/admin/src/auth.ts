/**
 * The operator's Supabase session: the one owner of the panel's Supabase
 * client ([admin.operator-session]). It signs the operator in with Google,
 * finishes the redirect back by exchanging its code, signs out, and hands
 * api.ts the access token every request carries. No page imports
 * @supabase/supabase-js; architecture.test.ts holds the panel to that.
 *
 * The project and its publishable key come from the agent that served the
 * page (runtime-env.ts). Without them nothing here talks to Supabase and the
 * panel shows that sign-in is not configured.
 *
 * The session is kept in localStorage under OPERATOR_SESSION_KEY by the SDK.
 * The panel reads the redirect itself (sign-in.ts), so the SDK never looks at
 * the address bar.
 */
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';

import { runtimeEnv } from './runtime-env';
import { SIGN_IN_CALLBACK_PATH, SIGN_IN_NOT_CONFIGURED } from './sign-in';

/** localStorage key the SDK keeps the session under (and its PKCE verifier beside it). */
export const OPERATOR_SESSION_KEY = 'sleekdrops_operator_session';

/** Who is signed in, as far as the panel needs to know. */
export interface OperatorIdentity {
  email: string;
}

type IdentityListener = (identity: OperatorIdentity | null) => void;

const env = runtimeEnv();

let client: SupabaseClient | null = null;

function supabase(): SupabaseClient | null {
  if (!env.supabaseUrl || !env.supabasePublishableKey) return null;
  client ??= createClient(env.supabaseUrl, env.supabasePublishableKey, {
    auth: {
      flowType: 'pkce',
      detectSessionInUrl: false,
      persistSession: true,
      autoRefreshToken: true,
      storageKey: OPERATOR_SESSION_KEY,
    },
  });
  return client;
}

function identityOf(session: Session | null): OperatorIdentity | null {
  return session ? { email: session.user.email ?? '' } : null;
}

/** Codes already sent for a session, so a remounted callback never spends one twice. */
const exchanges = new Map<string, Promise<OperatorIdentity>>();

export const operatorSession = {
  /** Whether the agent gave this page a Supabase project to sign in through. */
  configured(): boolean {
    return supabase() !== null;
  },

  /** The session kept from an earlier visit, or null. */
  async current(): Promise<OperatorIdentity | null> {
    const auth = supabase()?.auth;
    if (!auth) return null;
    const { data } = await auth.getSession();
    return identityOf(data.session);
  },

  /** The access token for the next request, refreshed first when it is about to expire; null when signed out. */
  async accessToken(): Promise<string | null> {
    const auth = supabase()?.auth;
    if (!auth) return null;
    const { data } = await auth.getSession();
    return data.session?.access_token ?? null;
  },

  /** Leave for Google; Supabase sends the operator back to SIGN_IN_CALLBACK_PATH with a code. */
  async signIn(): Promise<void> {
    const auth = supabase()?.auth;
    if (!auth) throw new Error(SIGN_IN_NOT_CONFIGURED);
    const { error } = await auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}${SIGN_IN_CALLBACK_PATH}` },
    });
    if (error) throw error;
  },

  /** Trade the callback's code for a session, once per code however often it is asked. */
  exchange(code: string): Promise<OperatorIdentity> {
    const known = exchanges.get(code);
    if (known) return known;
    const exchange = (async () => {
      const auth = supabase()?.auth;
      if (!auth) throw new Error(SIGN_IN_NOT_CONFIGURED);
      const { data, error } = await auth.exchangeCodeForSession(code);
      if (error) throw error;
      return identityOf(data.session) ?? { email: '' };
    })();
    exchanges.set(code, exchange);
    return exchange;
  },

  /**
   * End the session: it leaves this browser at once, and Supabase is asked to
   * revoke it. Used for Sign out and when the agent refuses the token.
   */
  async signOut(): Promise<void> {
    const auth = supabase()?.auth;
    if (!auth) return;
    await auth.signOut({ scope: 'local' });
  },

  /**
   * Called whenever the session starts, refreshes or ends, in this tab or
   * another. Not for the session restored on load: current() and exchange()
   * answer that, and a code still being exchanged would otherwise read as none.
   */
  subscribe(listener: IdentityListener): () => void {
    const auth = supabase()?.auth;
    if (!auth) return () => {};
    const { data } = auth.onAuthStateChange((event, session) => {
      if (event !== 'INITIAL_SESSION') listener(identityOf(session));
    });
    return () => data.subscription.unsubscribe();
  },
};
