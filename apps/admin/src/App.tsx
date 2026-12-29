import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  ACTIONS,
  EVENTS,
  OPERATOR_SIGN_IN_OUTCOMES,
  SURFACES,
  captureError,
  identifyOperator,
  resetIdentity,
  restoreOperatorIdentity,
  track,
  viewTab,
  type OperatorSignInOutcome,
  type Surface,
} from './analytics';
import {
  api,
  getPlatform,
  onAuthRefused,
  OPERATOR_PATH,
  PLATFORM_NAME,
  PLATFORMS_PATH,
  resolveSelection,
  setPlatform,
  visibleTabs,
  type OperatorReply,
  type PlatformInfo,
  type PlatformList,
} from './api';
import { toApiError, type ApiError } from './api-error';
import { operatorSession, type OperatorIdentity } from './auth';
import { readMetaCallback, readOAuthCallback, type MetaCallback, type OAuthCallback } from './channels';
import { ApiErrorBanner, EmptyState } from './components';
import { PlatformContext } from './hooks';
import { OperatorGate } from './OperatorGate';
import {
  authRefusalForStatus,
  operatorScreen,
  SESSION_ENDED_MESSAGE,
  SIGN_IN_CALLBACK_PATH,
  SIGN_IN_NO_CODE_MESSAGE,
  signInCallbackError,
  signInFailureText,
  type OperatorCheck,
} from './sign-in';
import { siteAccent } from './site-accent';
import { Overview } from './pages/Overview';
import { Topics } from './pages/Topics';
import { Pipeline } from './pages/Pipeline';
import { Published } from './pages/Published';
import { BettingLinks } from './pages/BettingLinks';
import { Deals } from './pages/Deals';
import { Channels } from './pages/Channels';
import { Sessions } from './pages/Sessions';
import { SettingsPage } from './pages/Settings';

const TABS = [
  'Overview',
  'Topics',
  'Pipeline',
  'Published',
  'Deals',
  'Betting links',
  'Channels',
  'Sessions',
  'Settings',
] as const;
type Tab = (typeof TABS)[number];

/** The tab the panel opens on. main.tsx boots analytics with it before render. */
export const INITIAL_TAB: Tab = 'Overview';

/** How a return from Google that brought no code is reported. */
const CALLBACK_OUTCOMES: Record<Exclude<OAuthCallback, { kind: 'code' }>['kind'], OperatorSignInOutcome> = {
  cancelled: OPERATOR_SIGN_IN_OUTCOMES.cancelled,
  not_allowed: OPERATOR_SIGN_IN_OUTCOMES.notAllowed,
  failed: OPERATOR_SIGN_IN_OUTCOMES.failed,
};

export function App() {
  // Both sign-in redirects are read once, before the address bar is cleared.
  const [signInCallback] = useState<OAuthCallback | null>(() =>
    readOAuthCallback(window.location, SIGN_IN_CALLBACK_PATH, SIGN_IN_NO_CODE_MESSAGE),
  );
  const [metaCallback, setMetaCallback] = useState<MetaCallback | null>(() => readMetaCallback(window.location));
  const configured = operatorSession.configured();
  const [session, setSession] = useState<OperatorIdentity | null | undefined>(configured ? undefined : null);
  const [check, setCheck] = useState<OperatorCheck>({ kind: 'pending' });
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  /** Whether this page load came back from Google, with the sign-in's outcome still to be reported. */
  const signInOutcomePending = useRef(signInCallback !== null);

  // A sign-in's code and state leave the address bar before anything else, so a
  // reload or a copied link cannot replay them.
  const callbackArrived = signInCallback !== null || metaCallback !== null;
  useEffect(() => {
    if (callbackArrived) window.history.replaceState(null, '', '/');
  }, [callbackArrived]);

  const reportSignIn = useCallback((outcome: OperatorSignInOutcome) => {
    if (!signInOutcomePending.current) return;
    signInOutcomePending.current = false;
    track(EVENTS.operatorSignInCompleted, { outcome });
  }, []);

  // The session kept from an earlier visit, or the one this redirect's code is
  // exchanged for - auth.ts spends each code once, however often this runs.
  useEffect(() => {
    if (!configured) return;
    let live = true;
    const settle = (identity: OperatorIdentity | null) => {
      if (live) setSession(identity);
    };
    const fail = (message: string) => {
      if (!live) return;
      setSignInError(message);
      setSession(null);
    };
    if (signInCallback?.kind === 'code') {
      operatorSession.exchange(signInCallback.code).then(settle, (e: unknown) => {
        captureError(e, { action: ACTIONS.operatorSignInExchange, surface: SURFACES.signIn });
        reportSignIn(OPERATOR_SIGN_IN_OUTCOMES.failed);
        fail(signInFailureText(e));
      });
    } else {
      if (signInCallback) {
        reportSignIn(CALLBACK_OUTCOMES[signInCallback.kind]);
        setSignInError(signInCallbackError(signInCallback));
      }
      operatorSession.current().then(settle, (e: unknown) => {
        captureError(e, { action: ACTIONS.operatorCheck, surface: SURFACES.signIn });
        settle(null);
      });
    }
    return () => {
      live = false;
    };
  }, [configured, signInCallback, reportSignIn]);

  /** The session is over: nothing the agent said about it still counts. */
  const endSession = useCallback((message: string | null) => {
    resetIdentity();
    setSession(null);
    setCheck({ kind: 'pending' });
    setSignInError(message);
  }, []);

  // A sign-in that starts, refreshes or ends later - in this tab or another.
  useEffect(
    () =>
      operatorSession.subscribe((identity) => {
        if (identity) setSession(identity);
        else endSession(null);
      }),
    [endSession],
  );

  // The agent's word on the sign-in: asked once per signed-in account, and
  // again on Try again. A later refusal arrives through onAuthRefused below.
  const email = session?.email;
  useEffect(() => {
    if (email === undefined) return;
    let live = true;
    setCheck({ kind: 'pending' });
    api<OperatorReply>(OPERATOR_PATH)
      .then((operator) => {
        if (!live) return;
        setCheck({ kind: 'allowed', email: operator.email });
        reportSignIn(OPERATOR_SIGN_IN_OUTCOMES.allowed);
        void identifyOperator();
      })
      .catch((e: unknown) => {
        captureError(e, { route: OPERATOR_PATH, action: ACTIONS.operatorCheck });
        if (!live) return;
        const error = toApiError(e);
        const refusal = authRefusalForStatus(error.status ?? 0);
        // A 401 has already signed the panel out (onAuthRefused below).
        if (refusal === 'signed_out') return;
        if (refusal === 'not_allowed') {
          reportSignIn(OPERATOR_SIGN_IN_OUTCOMES.notAllowed);
          setCheck({ kind: 'not_allowed' });
          return;
        }
        setCheck({ kind: 'failed', error });
      });
    return () => {
      live = false;
    };
  }, [email, checkAttempt, reportSignIn]);

  useEffect(
    () =>
      onAuthRefused((refusal) => {
        if (refusal === 'not_allowed') {
          setCheck({ kind: 'not_allowed' });
          return;
        }
        endSession(SESSION_ENDED_MESSAGE);
      }),
    [endSession],
  );

  // Back from Google without signing in, the browser may restore this page as
  // it was left: with the button still busy.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) setLeaving(false);
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

  // Not useAction: the button stays busy until the browser has left for
  // Google, which a resolved promise does not mean.
  const signIn = () => {
    if (leaving) return;
    track(EVENTS.operatorSignInStarted);
    setSignInError(null);
    setLeaving(true);
    operatorSession.signIn().catch((e: unknown) => {
      captureError(e, { action: ACTIONS.operatorSignInStart, surface: SURFACES.signIn });
      setLeaving(false);
      setSignInError(signInFailureText(e));
    });
  };

  const signOut = (surface: Surface) => {
    track(EVENTS.operatorSignedOut, { surface });
    operatorSession
      .signOut()
      .catch((e: unknown) => captureError(e, { action: ACTIONS.operatorSignOut, surface }))
      .finally(() => endSession(null));
  };

  const screen = operatorScreen({ configured, session, check, signInError });
  if (screen.kind !== 'panel') {
    return (
      <OperatorGate
        screen={screen}
        leaving={leaving}
        onSignIn={signIn}
        onSignOut={() => signOut(SURFACES.signIn)}
        onRetry={() => setCheckAttempt((n) => n + 1)}
      />
    );
  }
  return (
    <Panel
      email={screen.email}
      metaCallback={metaCallback}
      onMetaCallbackTaken={() => setMetaCallback(null)}
      onSignOut={() => signOut(SURFACES.topBar)}
    />
  );
}

/** The signed-in panel: tabs, polling and everything else live only in here. */
function Panel({
  email,
  metaCallback,
  onMetaCallbackTaken,
  onSignOut,
}: {
  email: string;
  /** A Meta sign-in this page load came back from, until the Channels tab takes it. */
  metaCallback: MetaCallback | null;
  onMetaCallbackTaken: () => void;
  onSignOut: () => void;
}) {
  const [tab, setTab] = useState<Tab>(metaCallback ? 'Channels' : INITIAL_TAB);
  /** A run the Overview's stuck surface asked the Pipeline tab to open. */
  const [runToOpen, setRunToOpen] = useState<string | null>(null);
  const [platforms, setPlatforms] = useState<PlatformInfo[] | null>(null);
  const [platformsError, setPlatformsError] = useState<ApiError | null>(null);
  const [platformId, setPlatformId] = useState<string | null>(getPlatform());
  const platform = platforms?.find((p) => p.id === platformId) ?? null;
  const tabs = platform ? visibleTabs(TABS, platform) : TABS;
  const shownTab = tabs.includes(tab) ? tab : INITIAL_TAB;

  // Only the newest answer counts: Settings re-reads the list after a save,
  // and an older reply could land after a newer one.
  const platformsRequest = useRef(0);
  const platformsFailed = useRef(false);
  const loadPlatforms = useCallback(() => {
    const request = ++platformsRequest.current;
    api<PlatformList>(PLATFORMS_PATH)
      .then(({ platforms: listed }) => {
        if (request !== platformsRequest.current) return;
        // The agent answers again: an identity it could not sign before can be now.
        if (platformsFailed.current) restoreOperatorIdentity();
        platformsFailed.current = false;
        setPlatforms(listed);
        setPlatformsError(null);
        const chosen = resolveSelection(listed, getPlatform());
        if (chosen) {
          setPlatform(chosen.id);
          setPlatformId(chosen.id);
        }
      })
      .catch((e: unknown) => {
        captureError(e, { route: PLATFORMS_PATH, action: ACTIONS.platformsLoad });
        if (request !== platformsRequest.current) return;
        platformsFailed.current = true;
        setPlatformsError(toApiError(e));
      });
  }, []);

  useEffect(loadPlatforms, [loadPlatforms]);

  // The Channels tab finishes a Meta sign-in this page load came back from.
  const metaCallbackArrived = metaCallback !== null;
  useEffect(() => {
    if (metaCallbackArrived) viewTab('Channels');
  }, [metaCallbackArrived]);

  const openTab = (next: Tab) => {
    setTab(next);
    viewTab(next);
  };

  /**
   * Every page below is keyed by the platform, so a switch remounts it with
   * nothing of the previous platform's data, drawers or selections left over;
   * setPlatform() also tells any poll still holding a payload to drop it.
   */
  const switchPlatform = (next: PlatformInfo) => {
    if (!setPlatform(next.id)) return;
    setPlatformId(next.id);
    setRunToOpen(null);
    track(EVENTS.platformSwitched, { platform_id: next.id });
    if (!visibleTabs(TABS, next).includes(shownTab)) openTab(INITIAL_TAB);
  };

  /** The stuck surface links straight at the run: one click, no hunting. */
  const openRun = (articleId: string) => {
    setRunToOpen(articleId);
    openTab('Pipeline');
  };

  return (
    <div className="shell" data-site-accent={siteAccent(platform?.id)}>
      <header className="topbar">
        <div className="wrap">
          <div className="topbar-row">
            <h1 className="brand">
              <span className="brand-mark" aria-hidden="true">
                {PLATFORM_NAME.charAt(0)}
              </span>
              {PLATFORM_NAME}
              {platform && <span className="site-pill">{platform.name}</span>}
            </h1>
            {platforms && platforms.length > 1 && (
              <div className="site-switch" role="group" aria-label="Site">
                {platforms.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={p.id === platformId}
                    onClick={() => switchPlatform(p)}
                  >
                    <span className="swatch" data-site-accent={siteAccent(p.id)} aria-hidden="true" />
                    {p.name}
                  </button>
                ))}
              </div>
            )}
            <div className="account">
              <span className="account-email">{email}</span>
              <button type="button" className="btn small secondary" onClick={onSignOut}>
                Sign out
              </button>
            </div>
          </div>
          <nav className="tab-bar" aria-label="Sections">
            {tabs.map((t) => (
              <button
                key={t}
                type="button"
                aria-current={t === shownTab ? 'page' : undefined}
                onClick={() => openTab(t)}
              >
                {t}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="wrap main">
        {platform ? (
          <PlatformContext.Provider value={platform}>
            <Fragment key={platform.id}>
              {shownTab === 'Overview' && (
                <Overview onOpenRun={openRun} onOpenSessions={() => openTab('Sessions')} />
              )}
              {shownTab === 'Topics' && <Topics />}
              {shownTab === 'Pipeline' && (
                <Pipeline openArticleId={runToOpen} onOpened={() => setRunToOpen(null)} />
              )}
              {shownTab === 'Published' && <Published />}
              {shownTab === 'Deals' && <Deals />}
              {shownTab === 'Betting links' && <BettingLinks />}
              {shownTab === 'Channels' && (
                <Channels metaCallback={metaCallback} onMetaCallbackTaken={onMetaCallbackTaken} />
              )}
              {shownTab === 'Sessions' && <Sessions />}
              {shownTab === 'Settings' && <SettingsPage onSaved={loadPlatforms} />}
            </Fragment>
          </PlatformContext.Provider>
        ) : platformsError ? (
          <ApiErrorBanner error={platformsError} onRetry={loadPlatforms} />
        ) : platforms ? (
          <EmptyState status="empty">
            <p>
              The agent lists no sites yet. Sites are seeded when the agent boots - restart it once
              its database migrations have run, then reload this page.
            </p>
          </EmptyState>
        ) : (
          <p className="loading-line" role="status">
            Loading sites…
          </p>
        )}
      </main>
    </div>
  );
}
