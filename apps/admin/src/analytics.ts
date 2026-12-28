/**
 * Analytics — the single entry point for the admin panel's product tracking,
 * logs and error reports. No component imports the DevTeam SDK directly, the
 * same way apps/sleekdrops/src/lib/analytics.ts is the website's sole entry point.
 *
 * This is a deliberate simplification of the website's wrapper: same chokepoint
 * and same allowlist discipline, minus GA4 and minus the consent banner. The
 * panel is an internal staff tool behind a Google sign-in rather than a public
 * visitor surface, so there is nothing to prompt for. The operator's Google
 * email, Supabase user id and access token never reach analytics: the operator
 * is identified by a pseudonymous, device-bound UUID kept in localStorage,
 * signed by the agent (operator-identity.ts).
 *
 * The key, host, release and feedback host come from the agent that served the
 * page, through runtime-env.ts, never from the build.
 *
 * Every outgoing payload - event property, log attribute or error attribute -
 * passes through scrubProps() first, and every error message and stack through
 * sanitizeError(), so secrets and operator prose cannot leave the browser.
 *
 * All console lines are prefixed `[analytics]` so they can be filtered in
 * devtools to watch init / event / log / error activity.
 */

import { createAnalytics, type AnalyticsClient } from '@getdevteam/analytics-web';

import { feedbackControlOption, releaseOption } from './analytics-options';
import { labelWithSource, resetKeepingSource } from './app-source';
import { ErrorDeduper, errorSignature } from './error-report';
import { identifySigned, type OperatorSigner } from './operator-identity';
import { runtimeEnv } from './runtime-env';
import { redactText, sanitizeError, scrubProps, type EventProps } from './scrub';

export type { EventProps };

/**
 * The panel's event taxonomy. Names are Title Case to match the website's
 * EVENTS map - both apps report into the same DevTeam project, so a second
 * naming convention would make the Analytics tab unusable. Detail lives in
 * properties: one name per interaction, never one per entity or per outcome.
 * apps/admin/docs/analytics-events.md is the canonical reference.
 */
export const EVENTS = {
  pageView: 'Page Viewed',
  topicApproved: 'Topic Approved',
  topicRejected: 'Topic Rejected',
  scoutRunQueued: 'Scout Run Queued',
  manualTopicSaved: 'Manual Topic Saved',
  articleActioned: 'Article Actioned',
  stuckRunOpened: 'Stuck Run Opened',
  articleFeedbackSubmitted: 'Article Feedback Submitted',
  offerSaved: 'Offer Saved',
  publishedPostDeleted: 'Published Post Deleted',
  publishedHeroUpdated: 'Published Post Hero Updated',
  settingsSaved: 'Settings Saved',
  advertisingSaved: 'Advertising Saved',
  socialPostingSaved: 'Social Posting Saved',
  channelActioned: 'Channel Actioned',
  distributionItemActioned: 'Distribution Item Actioned',
  platformSwitched: 'Platform Switched',
  platformProfileSaved: 'Platform Profile Saved',
  bettingLinkAdded: 'Betting Link Added',
  bettingLinkEdited: 'Betting Link Edited',
  bettingLinkRemoved: 'Betting Link Removed',
  dealTakenDown: 'Deal Taken Down',
  dealsSettingsSaved: 'Deals Settings Saved',
  liveLinkOpened: 'Live Link Opened',
  claudeUsageChecked: 'Claude Usage Checked',
  claudePoolTokenActioned: 'Claude Pool Token Actioned',
  claudePoolRotationSwitched: 'Claude Pool Rotation Switched',
  metaSignInStarted: 'Meta Sign-In Started',
  metaSignInCompleted: 'Meta Sign-In Completed',
  metaAccountsConnected: 'Meta Accounts Connected',
  operatorSignInStarted: 'Operator Sign-In Started',
  operatorSignInCompleted: 'Operator Sign-In Completed',
  operatorSignedOut: 'Operator Signed Out',
} as const;

export type EventName = (typeof EVENTS)[keyof typeof EVENTS];

/**
 * The panel surface an event or failure report came from, as its `surface` prop.
 * apps/admin/docs/analytics-events.md lists each one.
 */
export const SURFACES = {
  bettingLinks: 'betting-links',
  channels: 'channels',
  deals: 'deals',
  draftRow: 'draft-row',
  manualDrawer: 'manual-drawer',
  offers: 'offers',
  overviewSiteCard: 'overview-site-card',
  overviewStuck: 'overview-stuck',
  pipeline: 'pipeline',
  published: 'published',
  settings: 'settings',
  signIn: 'sign-in',
  topBar: 'top-bar',
  topics: 'topics',
} as const;

export type Surface = (typeof SURFACES)[keyof typeof SURFACES];

/**
 * The operator action a failure report names, as snake_case <object>_<verb>.
 * apps/admin/docs/analytics-events.md lists each one beside the events.
 */
export const ACTIONS = {
  platformsLoad: 'platforms_load',
  dataPoll: 'data_poll',
  scoutRunQueue: 'scout_run_queue',
  topicApprove: 'topic_approve',
  topicReject: 'topic_reject',
  manualTopicDraft: 'manual_topic_draft',
  manualTopicApprove: 'manual_topic_approve',
  articleLoad: 'article_load',
  articleCancel: 'article_cancel',
  articlePublishApprove: 'article_publish_approve',
  articleRepublish: 'article_republish',
  articleRerun: 'article_rerun',
  articleReassemble: 'article_reassemble',
  stageRetry: 'stage_retry',
  stageTest: 'stage_test',
  articleFeedbackSend: 'article_feedback_send',
  heroImageAttach: 'hero_image_attach',
  heroAltSave: 'hero_alt_save',
  heroImageRemove: 'hero_image_remove',
  offerSave: 'offer_save',
  offerDetach: 'offer_detach',
  publishedPostDelete: 'published_post_delete',
  settingsLoad: 'settings_load',
  settingsSave: 'settings_save',
  advertisingSave: 'advertising_save',
  socialPostingSave: 'social_posting_save',
  claudeUsageCheck: 'claude_usage_check',
  claudePoolTokenAdd: 'claude_pool_token_add',
  claudePoolTokenReplace: 'claude_pool_token_replace',
  claudePoolTokenRemove: 'claude_pool_token_remove',
  claudePoolTokenSwitch: 'claude_pool_token_switch',
  claudePoolTokenCheck: 'claude_pool_token_check',
  claudePoolRotationSwitch: 'claude_pool_rotation_switch',
  platformProfileLoad: 'platform_profile_load',
  platformProfileHistoryLoad: 'platform_profile_history_load',
  platformProfileSave: 'platform_profile_save',
  placementDefaultSave: 'placement_default_save',
  distributionItemLoad: 'distribution_item_load',
  distributionItemRetry: 'distribution_item_retry',
  distributionItemRelease: 'distribution_item_release',
  distributionPlacementSave: 'distribution_placement_save',
  channelConnect: 'channel_connect',
  channelTokenReplace: 'channel_token_replace',
  channelDisconnect: 'channel_disconnect',
  bettingLinkAdd: 'betting_link_add',
  bettingLinkEdit: 'betting_link_edit',
  bettingLinkRemove: 'betting_link_remove',
  dealTakeDown: 'deal_take_down',
  dealsSettingsSave: 'deals_settings_save',
  operatorIdentify: 'operator_identify',
  metaSignInStart: 'meta_sign_in_start',
  metaSignInExchange: 'meta_sign_in_exchange',
  metaAccountsConnect: 'meta_accounts_connect',
  operatorSignInStart: 'operator_sign_in_start',
  operatorSignInExchange: 'operator_sign_in_exchange',
  operatorCheck: 'operator_check',
  operatorSignOut: 'operator_sign_out',
} as const;

export type ErrorAction = (typeof ACTIONS)[keyof typeof ACTIONS];

/** The `outcome` of a Meta Sign-In Completed event: how the operator came back from Meta. */
export const META_SIGN_IN_OUTCOMES = {
  listed: 'listed',
  cancelled: 'cancelled',
  refused: 'refused',
} as const;

/** The `status` of an event whose write asked for a site rebuild: whether the request went out. */
export const REBUILD_STATUSES = {
  dispatched: 'rebuild_dispatched',
  failed: 'rebuild_failed',
} as const;

/** The `action` of a Claude Pool Token Actioned event: what the operator did to one pool token. */
export const CLAUDE_POOL_TOKEN_ACTIONS = {
  add: 'add',
  replace: 'replace',
  remove: 'remove',
  enable: 'enable',
  disable: 'disable',
  check: 'check',
} as const;

/** The `outcome` of an Operator Sign-In Completed event: how the operator came back from Google. */
export const OPERATOR_SIGN_IN_OUTCOMES = {
  allowed: 'allowed',
  notAllowed: 'not_allowed',
  cancelled: 'cancelled',
  failed: 'failed',
} as const;

export type OperatorSignInOutcome = (typeof OPERATOR_SIGN_IN_OUTCOMES)[keyof typeof OPERATOR_SIGN_IN_OUTCOMES];

/**
 * The `target` of a Live Link Opened event: what the operator opened outside
 * the panel. apps/admin/docs/analytics-events.md lists each one on its event.
 */
export const LIVE_LINK_TARGETS = {
  siteArticle: 'site_article',
  socialPost: 'social_post',
  siteProduction: 'site_production',
  siteDevelopment: 'site_development',
  siteAdvertise: 'site_advertise',
  siteDeal: 'site_deal',
  retailerPage: 'retailer_page',
} as const;

export type LiveLinkTarget = (typeof LIVE_LINK_TARGETS)[keyof typeof LIVE_LINK_TARGETS];

/** What a failure report may carry: structural props, with its action named from ACTIONS. */
export type ErrorAttributes = EventProps & { action?: ErrorAction };

/** Request header carrying the client trace id to the agent API. */
export const TRACE_HEADER = 'X-Devteam-Trace-Id';

/**
 * The app_source every event and log line from the panel carries, so its
 * reports can be told apart from SleekDrops' and PunterGang's in one Hera
 * environment ([repo.analytics-app-source]). platform_id names the product the
 * operator selected, not the app that reported. Set as a global property as the
 * client is created and again after every identity reset; never written at a
 * call site.
 */
export const APP_SOURCE = 'admin';

/** Response header the agent echoes the trace id of the request back in. */
export const SERVER_TRACE_HEADER = 'X-Trace-Id';

/** localStorage key holding the pseudonymous, device-bound operator id. */
const OPERATOR_ID_KEY = 'sleekdrops_operator_id';

// The DevTeam Analytics ingest key (dtp_...) and host, the release the agent
// runs and where the environment's feedback audience is read, as the agent
// that served this page was given them. There is deliberately no fallback in
// source: an empty key or host disables the sink after one warning, an empty
// release value is left out, and an empty flags host keeps feedback off.
const env = runtimeEnv();
const release = releaseOption({ version: env.releaseVersion, commit: env.commitSha });
const feedbackControl = feedbackControlOption(env.flagsHost);

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

let client: AnalyticsClient | null = null;
/** Set once the sink has been created or declined, so we decide exactly once. */
let resolved = false;
let booted = false;
/** The tab the operator is on, attached to every payload as context. */
let currentTab = '';
/** Asks the agent to sign the operator id; set by boot(). */
let signOperator: OperatorSigner | null = null;
/** Whether the operator's current identity carries the agent's signature. */
let identitySigned = false;
/** Bumped by resetIdentity(), so a signature that lands after a reset identifies no one. */
let identityGeneration = 0;
/** The identification in flight, if any. */
let pendingIdentity: Promise<void> | null = null;

function ensureClient(): AnalyticsClient | null {
  if (resolved) return client;
  resolved = true;
  if (!env.analyticsIngestKey || !env.analyticsHost) {
    console.warn(
      '[analytics] DevTeam analytics disabled - the agent serving this page has no DEVTEAM_ANALYTICS_INGEST_KEY / DEVTEAM_ANALYTICS_HOST',
    );
    return null;
  }
  try {
    client = createAnalytics({
      key: env.analyticsIngestKey,
      host: env.analyticsHost,
      // Page views are emitted explicitly on boot and on every tab change: the
      // panel is a tabbed SPA with no router, so the SDK's URL-driven auto
      // pageview would only ever see the one URL.
      trackPageviews: false,
      // Uncaught errors route through captureError() below so they share the
      // dedupe window and the scrub chokepoint with every other report.
      autoCaptureErrors: false,
      // The version and commit every event and log line is attributed to, so a
      // release check can compare this deploy with the one before it.
      ...(release === undefined ? {} : { release }),
      // The in-app feedback widget, shown to whoever the environment's feedback
      // audience includes. allowUserFeedback is deliberately not passed: the
      // audience alone decides.
      ...(feedbackControl === undefined ? {} : { feedbackControl }),
      onError: (error) => console.error('[analytics] DevTeam SDK error:', error),
    });
    // Before anything is tracked, so $session_start and every later event,
    // log line and caught error carry it.
    labelWithSource(client, APP_SOURCE);
  } catch (error) {
    // Telemetry must never be able to break the panel it observes.
    console.warn('[analytics] DevTeam analytics disabled — SDK failed to initialise:', error);
  }
  return client;
}

/**
 * A random id that also works outside a secure context. `crypto.randomUUID` is
 * unavailable when the panel is served over plain http from something other
 * than localhost, which is a normal way to reach a self-hosted agent platform.
 */
function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `op-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

/** Merge the ambient panel context into a payload without letting it win. */
function withContext(props?: EventProps): EventProps {
  return scrubProps({ tab: currentTab || undefined, ...props });
}

/**
 * Read (or mint) the pseudonymous operator id: a random UUID bound to this
 * browser. The operator's Google email, Supabase user id and access token are
 * never used, hashed or prefixed into an identity.
 */
function operatorId(): string {
  try {
    const stored = localStorage.getItem(OPERATOR_ID_KEY);
    if (stored) return stored;
    const minted = randomId();
    localStorage.setItem(OPERATOR_ID_KEY, minted);
    return minted;
  } catch {
    // Storage unavailable (private mode, quota): identity holds for the session.
    return randomId();
  }
}

/**
 * Identify the operator by their device-bound pseudonymous id, with the
 * signature the agent makes for it - or, when the agent gives none, without.
 * Called once the agent lets the signed-in operator in, and again when the
 * connection to the agent is restored.
 */
export function identifyOperator(): Promise<void> {
  const analytics = ensureClient();
  const sign = signOperator;
  if (!analytics || !sign) return Promise.resolve();
  const generation = identityGeneration;
  const identification = identifySigned(operatorId(), {
    sign,
    identify: (id, traits, options) => {
      if (generation === identityGeneration) analytics.identify(id, traits, options);
    },
    warn: (message, attributes) => log('warn', message, attributes),
    report: (error) => captureError(error, { action: ACTIONS.operatorIdentify }),
  }).then((signed) => {
    if (generation === identityGeneration) identitySigned = signed;
    if (pendingIdentity === identification) pendingIdentity = null;
  });
  pendingIdentity = identification;
  return identification;
}

/**
 * Once the agent answers again after failing, identify the operator again if
 * their identity carries no signature and none is on its way.
 */
export function restoreOperatorIdentity(): void {
  if (identitySigned || pendingIdentity) return;
  void identifyOperator();
}

/**
 * Forget this operator: clears the SDK's distinct id and the stored device id,
 * so the next session starts a fresh pseudonym. Called when the operator's
 * sign-in ends.
 */
export function resetIdentity(): void {
  identityGeneration += 1;
  identitySigned = false;
  try {
    localStorage.removeItem(OPERATOR_ID_KEY);
  } catch {
    /* storage unavailable - the SDK reset below is what matters */
  }
  const analytics = ensureClient();
  if (analytics) resetKeepingSource(analytics, APP_SOURCE);
}

/** Record a product event. Safe to call when analytics is disabled. */
export function track(event: EventName, props?: EventProps): void {
  const properties = withContext(props);
  console.info('[analytics] event:', event, properties);
  ensureClient()?.track(event, properties);
}

/**
 * Emit a log line to the console and to the analytics platform's Logs view.
 * Each line carries the session's trace id, so the logs around an error are
 * findable by the same id the panel sends to the agent API.
 */
export function log(level: LogLevel, message: string, attributes?: EventProps): void {
  const attrs = withContext(attributes);
  // The body is authored here, but it interpolates request paths, so it goes
  // through the same redaction as everything else rather than being trusted.
  const body = redactText(message);
  (level === 'debug' ? console.debug : console[level])('[analytics] ' + body, attrs);
  ensureClient()?.log[level](body, attrs);
}

const deduper = new ErrorDeduper();
/** Errors already reported, so a call site re-capturing one api() shipped is a no-op. */
const reported = new WeakSet<object>();

/**
 * Report a failure with its stack trace. This is the one place errors leave the
 * panel: catch blocks, the api() failure path, the React error boundary and the
 * window listeners all land here.
 *
 * Two guards keep the sink clean. An error object is only ever reported once,
 * so a call site that re-captures the error api() already shipped adds no
 * duplicate; and identical signatures are dropped inside the dedupe window, so
 * the 4s poll loop against an unreachable API reports once, not fifteen times a
 * minute. Reporting is best-effort and never surfaces to the operator.
 */
export function captureError(error: unknown, attributes?: ErrorAttributes): void {
  try {
    if (typeof error === 'object' && error !== null) {
      if (reported.has(error)) return;
      reported.add(error);
    }
    const safe = sanitizeError(error);
    if (!deduper.shouldReport(errorSignature(safe.message, attributes), Date.now())) return;
    const attrs = withContext(attributes);
    console.error('[analytics] error captured:', safe.message, attrs);
    ensureClient()?.captureError(safe, attrs);
  } catch {
    /* error reporting is best-effort - never let it surface to the operator */
  }
}

/**
 * The session trace id to send to the agent API as X-Devteam-Trace-Id, so a client
 * error found in the Analytics tab leads straight to the server-side log lines
 * of the same request. Empty when analytics is disabled, and api() then omits
 * the header entirely.
 */
export function getTraceId(): string {
  return ensureClient()?.getTraceId() ?? '';
}

/** Record the tab the operator moved to and emit its page view. */
export function viewTab(tab: string): void {
  currentTab = tab;
  track(EVENTS.pageView, { tab, path: location.pathname });
}

function installGlobalErrorCapture(): void {
  window.addEventListener('error', (event: ErrorEvent) => {
    captureError(event.error ?? event.message, { source: 'window_error', handled: false });
  });
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    captureError(event.reason, { source: 'unhandled_rejection', handled: false });
  });
}

/**
 * Start analytics for the panel: create the client, arm global error capture
 * and emit the first page view; the operator is identified with `sign`'s
 * signature once the agent lets them in (identifyOperator). main.tsx calls this
 * before render, so the trace id exists by the time the first page issues its
 * first request. Idempotent, so a second call is a no-op.
 */
export function boot(tab: string, sign: OperatorSigner): void {
  if (booted) return;
  booted = true;
  currentTab = tab;
  signOperator = sign;
  try {
    ensureClient();
    installGlobalErrorCapture();
    log('info', 'admin panel booted');
    viewTab(tab);
  } catch (error) {
    // main.tsx boots before render, so a throw here would leave a blank panel.
    console.warn('[analytics] boot failed — the panel continues untracked:', error);
  }
}
