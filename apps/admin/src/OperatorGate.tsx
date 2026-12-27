import type { ReactNode } from 'react';
import { PLATFORM_NAME } from './api';
import { BusyButton } from './components';
import { SIGN_IN_NOT_CONFIGURED, type OperatorScreen } from './sign-in';

/** Every screen before the panel: one card, nothing behind it. */
function GateCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="gate">
      <main className="gate-card">
        <div className="gate-brand">
          <span className="brand-mark" aria-hidden="true">
            {PLATFORM_NAME.charAt(0)}
          </span>
          {PLATFORM_NAME}
        </div>
        <h1 className="gate-title">{title}</h1>
        {children}
      </main>
    </div>
  );
}

function GoogleLogo() {
  return (
    <svg className="g-logo" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

function SignedInAs({ email }: { email: string }) {
  return (
    <div>
      <div className="gate-label">Signed in as</div>
      <span className="gate-email">{email}</span>
    </div>
  );
}

const SIGN_IN_TITLE = `Sign in to ${PLATFORM_NAME} admin`;

/**
 * What the panel shows until the agent has let the operator in: the sign-in
 * card, a refused account, a check that could not finish, or the wait for one.
 */
export function OperatorGate({
  screen,
  leaving,
  onSignIn,
  onSignOut,
  onRetry,
}: {
  screen: Exclude<OperatorScreen, { kind: 'panel' }>;
  /** The sign-in is on its way to Google. */
  leaving: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onRetry: () => void;
}) {
  switch (screen.kind) {
    case 'not_configured':
    case 'sign_in': {
      const configured = screen.kind === 'sign_in';
      const error = configured ? screen.error : SIGN_IN_NOT_CONFIGURED;
      return (
        <GateCard title={SIGN_IN_TITLE}>
          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}
          <BusyButton
            className="btn secondary"
            busy={leaving}
            busyLabel="Opening Google…"
            disabled={!configured}
            onClick={onSignIn}
          >
            <GoogleLogo />
            Continue with Google
          </BusyButton>
        </GateCard>
      );
    }
    case 'not_allowed':
      return (
        <GateCard title={`This account is not allowed into ${PLATFORM_NAME} admin`}>
          <SignedInAs email={screen.email} />
          <p className="gate-text">An admin adds this email in Supabase. Once it is added, sign in again.</p>
          <button type="button" className="btn secondary" onClick={onSignOut}>
            Sign out
          </button>
        </GateCard>
      );
    case 'check_failed':
      return (
        <GateCard title="Your sign-in could not be checked">
          <SignedInAs email={screen.email} />
          <div className="error-banner" role="alert">
            {screen.message}
          </div>
          <button type="button" className="btn" onClick={onRetry}>
            Try again
          </button>
          <button type="button" className="btn secondary" onClick={onSignOut}>
            Sign out
          </button>
        </GateCard>
      );
    case 'loading':
      return (
        <GateCard title={SIGN_IN_TITLE}>
          <p className="loading-line" role="status">
            Checking your sign-in…
          </p>
        </GateCard>
      );
  }
}
