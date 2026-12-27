import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  ACTIONS,
  EVENTS,
  captureError,
  identifyOperator,
  resetIdentity,
  restoreOperatorIdentity,
  track,
  viewTab,
} from './analytics';
import {
  api,
  getPlatform,
  getToken,
  PLATFORM_NAME,
  PLATFORMS_PATH,
  resolveSelection,
  setPlatform,
  setToken,
  visibleTabs,
  type PlatformInfo,
  type PlatformList,
} from './api';
import { toApiError, type ApiError } from './api-error';
import { readMetaCallback, type MetaCallback } from './channels';
import { ApiErrorBanner, EmptyState } from './components';
import { PlatformContext } from './hooks';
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

/** How long the admin token field sits still before the platform list is re-read. */
const CONNECTION_SETTLE_MS = 500;

export function App() {
  /** A Meta sign-in this page load came back from, until the Channels tab takes it. */
  const [metaCallback, setMetaCallback] = useState<MetaCallback | null>(() => readMetaCallback(window.location));
  const [tab, setTab] = useState<Tab>(metaCallback ? 'Channels' : INITIAL_TAB);
  const [token, setTokenState] = useState(getToken());
  /** A run the Overview's stuck surface asked the Pipeline tab to open. */
  const [runToOpen, setRunToOpen] = useState<string | null>(null);
  const [platforms, setPlatforms] = useState<PlatformInfo[] | null>(null);
  const [platformsError, setPlatformsError] = useState<ApiError | null>(null);
  const [platformId, setPlatformId] = useState<string | null>(getPlatform());
  const platform = platforms?.find((p) => p.id === platformId) ?? null;
  const tabs = platform ? visibleTabs(TABS, platform) : TABS;
  const shownTab = tabs.includes(tab) ? tab : INITIAL_TAB;

  // Only the newest answer counts: the list is re-read as the admin token
  // changes, and an older reply could have been sent with the token before.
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

  // At once on boot, then again once a changed token settles - when the
  // operator is also identified again, signed under the token they entered.
  const booted = useRef(false);
  useEffect(() => {
    const settling = booted.current;
    booted.current = true;
    const timer = setTimeout(
      () => {
        loadPlatforms();
        if (settling && token.trim() !== '') void identifyOperator();
      },
      settling ? CONNECTION_SETTLE_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [loadPlatforms, token]);

  // The sign-in's code and state leave the address bar at once, so a reload or
  // a copied link cannot replay them, and the Channels tab finishes the sign-in.
  const metaCallbackArrived = metaCallback !== null;
  useEffect(() => {
    if (!metaCallbackArrived) return;
    window.history.replaceState(null, '', '/');
    viewTab('Channels');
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

  // The panel is token-gated but has no accounts: gaining a token is the closest
  // thing to a login and clearing it to a logout. The token value itself is a
  // secret and never reaches analytics - only whether one is present.
  const onTokenChange = (next: string) => {
    const had = token.trim() !== '';
    const has = next.trim() !== '';
    setTokenState(next);
    setToken(next);
    if (had === has) return;
    if (!has) resetIdentity();
    track(EVENTS.connectionSettingChanged, { field: 'admin_token', value_present: has });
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
            {/* The panel always calls the agent that serves it, so the token is the
                only connection setting. */}
            <label className="token-field">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="8" cy="15" r="4.5" />
                <path d="M11.5 12 20 3.5M16.5 7l3 3M14 9.5l2 2" />
              </svg>
              <input
                type="password"
                aria-label="Admin token"
                placeholder="admin token (if set)"
                autoComplete="off"
                value={token}
                onChange={(e) => onTokenChange(e.target.value)}
              />
            </label>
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
                <Channels metaCallback={metaCallback} onMetaCallbackTaken={() => setMetaCallback(null)} />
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
