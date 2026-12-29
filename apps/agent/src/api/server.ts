// Admin API — everything the admin panel (apps/admin) needs to observe and
// steer the pipeline. Also serves the built admin SPA in production.
import { readFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import type { z } from 'zod';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { config } from '../config.js';
import { slugify, todayInSydney } from '../content/contract.js';
import { offerCoverage, validateOfferInput } from '../content/offers.js';
import {
  BettingLinkError,
  createBettingLink,
  listBettingLinks,
  parseBettingLinkCreate,
  parseBettingLinkUpdate,
  removeBettingLink,
  requireBettingLinks,
  updateBettingLink,
} from '../db/bettingLinks.js';
import { listAdSlots } from '../db/adSlots.js';
import { AdvertisingError, getAdvertising, parseAdvertisingUpdate, saveAdvertising } from '../db/advertising.js';
import { deleteOffer, offerRevisionsForArticle, offersForArticle, saveOffer } from '../db/offers.js';
import { dealsSettings, listDeals, takeDownDeal } from '../db/deals.js';
import {
  DealAdminError,
  dealsListQuerySchema,
  dealsSettingsReply,
  dealsSettingsUpdateSchema,
  requireDeals,
  saveDealsSettings,
} from '../content/dealAdmin.js';
import { getSetting, q, setSetting } from '../db/pool.js';
import { listSessions, sessionAgents, sessionsQuerySchema } from '../db/sessions.js';
import {
  ChannelAdminError,
  channelQueue,
  channelViews,
  connectChannel,
  disconnectChannel,
  isQueueFilter,
  overridePlacement,
  queueItemDetail,
  releaseHeldItems,
  replaceCredential,
  retryFailedItems,
  type RecoveryOutcome,
} from '../distribution/admin.js';
import { listConnections } from '../distribution/channels.js';
import {
  connectSignIn,
  connectSignInSchema,
  exchangeSignIn,
  exchangeSignInSchema,
  metaSignInQuerySchema,
  metaSignInStatus,
  startSignIn,
  startSignInSchema,
  type MetaSignInDeps,
} from '../distribution/metaSignIn.js';
import { placementPerformance } from '../distribution/insights.js';
import { getProvider, registeredProviders } from '../distribution/providers.js';
import {
  DEFAULT_PLACEMENT_SETTING,
  DISTRIBUTION_GATE_SETTING,
  distributionGateSchema,
  getItem,
  itemsForArticle,
  placementSettingKey,
  queueCounts,
  recentItems,
} from '../distribution/queue.js';
import {
  parseSocialPostingUpdate,
  saveSocialPosting,
  SocialPostingError,
  socialPostingChoices,
  socialPostingFor,
} from '../distribution/socialPosting.js';
import { isLinkPlacement } from '../distribution/types.js';
import { describeIssue } from '../lib/inputIssue.js';
import { createLogger, runWithTrace } from '../lib/log.js';
import { OperatorSignatureError, operatorSignatureRequestSchema, signOperator } from '../lib/operatorSignature.js';
import { trackAgentEvent, type AgentEvent } from '../lib/productEvents.js';
import { telemetryCheckPending } from '../lib/telemetry.js';
import { SESSION_HEADER } from '../lib/telemetrySession.js';
import { clearSettingsCaches } from '../lib/settingsCache.js';
import { isThisMachine } from '../lib/thisMachine.js';
import {
  addPoolToken,
  addPoolTokenSchema,
  checkPoolToken,
  poolPanelView,
  poolRotationSchema,
  poolTokenEnabledSchema,
  PoolTokenError,
  removePoolToken,
  replacePoolToken,
  replacePoolTokenSchema,
  setPoolTokenEnabled,
  setRotation,
  type ClaudePoolDeps,
} from '../llm/claudePool.js';
import {
  checkClaudeUsageNow,
  claudeUsageForPanel,
  engineStatus,
  LLM_SETTING,
  llmSettingsForPanel,
  llmSettingsSchema,
  saveLlmSettings,
  type LlmSettings,
} from '../llm/index.js';
import {
  assemblySendBackReasonSql,
  MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING,
  maxAssemblyRewriteRounds,
  maxAssemblyRewriteRoundsSchema,
} from '../pipeline/assemblyRewrite.js';
import { MAX_STAGE_TIMEOUT_SECONDS, stageBudgetSeconds } from '../pipeline/budgets.js';
import {
  EXPLAINER_ROTATION_SETTING,
  explainerRotationOn,
  explainerRotationSchema,
} from '../pipeline/explainerRotation.js';
import {
  AUTO_ARTICLES_PER_DAY_SETTING,
  autoArticlesPerDay,
  autoArticlesPerDaySchema,
  currentDailyPlan,
  dailyPublishingOn,
} from '../pipeline/dailyArticles.js';
import { isPublishMode, PUBLISH_MODES, PUBLISH_MODE_SETTING, publishModeOf } from '../pipeline/publishMode.js';
import { WORKER_ENABLED_SETTING, workerEnabledSchema } from '../pipeline/platforms.js';
import { MAX_REVISION_ROUNDS_SETTING, maxRevisionRounds, maxRevisionRoundsSchema } from '../pipeline/revisionRounds.js';
import { MODELS_SETTING, modelsSchema } from '../pipeline/runner.js';
import {
  dailyAutoTopicEnabledEvent,
  SCOUT_INTERVAL_HOURS_SETTING,
  scoutIntervalHoursSchema,
} from '../pipeline/scheduler.js';
import {
  currentProfileVersion,
  listProfileVersions,
  parseProfileUpdate,
  saveProfileVersion,
  StaleProfileError,
} from '../platform/profileStore.js';
import { listPlatforms } from '../platform/registry.js';
import { blockedTopicReason } from '../platform/topicRules.js';
import { offersDeals, type Platform } from '../platform/types.js';
import {
  cancelArticle,
  groupAttempts,
  isReviewStale,
  outOfDateStages,
  parseStageParam,
  requeueInPlace,
  rerunAll,
  retryFromStage,
  reviewStaleSql,
  REVIEW_STALE_PUBLISH_ERROR,
  REVIEW_STALE_REASON,
  type SessionAttemptRow,
} from '../pipeline/retry.js';
import {
  enqueueScoutRun,
  scoutQueueStatus,
} from '../pipeline/scout.js';
import { scrubSecrets } from '../pipeline/stageTimeout.js';
import { parseTestStageParam, runTestStage } from '../pipeline/testStage.js';
import { createArticleFromTopic, topicApprovedEvent } from '../pipeline/topicArticle.js';
import {
  ASSEMBLED_STAGES,
  STAGE_ORDER,
  type AffiliateLinkRow,
  type ArticleRow,
  type ProductOfferRevision,
  type ReferenceMaterial,
  type ResearchDossier,
  type Stage,
} from '../pipeline/types.js';
import { deletePost, getPostHero, listPosts, setPostHero } from '../tools/contentStore.js';
import { storageConfigured } from '../tools/storage.js';
import { dispatchContentUpdated } from '../tools/github.js';
import {
  MAX_HERO_IMAGE_BYTES,
  readHeroImageUpload,
  storeHeroImage,
  type HeroImageUpload,
} from '../tools/heroImages.js';
import {
  OPERATOR_PATH,
  OPERATOR_SIGNATURE_PATH,
  PLATFORM_HEADER,
  platformMiddleware,
  type ApiEnv,
  type PlatformLoader,
} from './platform.js';
import { operatorAuth, type OperatorAuthDeps } from './operatorAuth.js';
import { injectPanelEnv, panelEnv } from './panelHtml.js';
import {
  articleBelongs,
  channelBelongs,
  dealBelongs,
  notFound,
  platformQueueItemIds,
  queueItemBelongs,
  topicBelongs,
} from './scope.js';
import { KIB_BYTES, MIB_BYTES } from '../lib/byteUnits.js';
import { routeSpanMiddleware, TRACE_HEADER, traceMiddleware } from './trace.js';
import { configuredSiteUrl, publishTargetFor, siteLinks } from '../platform/publishTarget.js';

const log = createLogger('api');

/** Reference-material limits - mirror the admin upload guard (multiple .md,
 *  up to 5 files, 2 MB each) so the API is safe even without the UI. */
const MAX_REFERENCES = 5;
const MAX_REFERENCE_BYTES = 2 * MIB_BYTES;

type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

/** The card as the offer routes read it - enough to say what a reader gets. */
interface OfferArticle {
  id: string;
  title: string;
  slug: string | null;
  stage: string;
  status: string;
  draft_md: string | null;
  research: ResearchDossier | null;
  affiliate_links: AffiliateLinkRow[] | null;
  frontmatter: Record<string, unknown> | null;
}

/**
 * Today in the publication's own terms - the day an "as at" stamp means, in
 * the audience's timezone rather than the server's.
 *
 * The drawer takes the date input's `max` and its pre-filled "Price seen on"
 * from this, and both validators compare against it, so a UTC day would spend
 * the ten hours between Sydney midnight and 10:00 AEST refusing the day an
 * editor is actually standing in as "the future".
 */
function today(): string {
  return todayInSydney();
}

/**
 * Everything the offer screens render: the coverage of one card, and every
 * version of every offer on it grouped by slug, so the editor drawer can show
 * a record's history without a second round trip.
 */
async function offerCoverageResponse(article: OfferArticle): Promise<{
  article: Pick<OfferArticle, 'id' | 'title' | 'slug' | 'stage' | 'status'>;
  coverage: ReturnType<typeof offerCoverage>;
  history: Record<string, ProductOfferRevision[]>;
  today: string;
}> {
  const [offers, revisions] = await Promise.all([
    offersForArticle(article.id),
    offerRevisionsForArticle(article.id),
  ]);
  const history: Record<string, ProductOfferRevision[]> = {};
  for (const revision of revisions) {
    (history[revision.go_slug] ??= []).push(revision);
  }
  return {
    article: {
      id: article.id,
      title: article.title,
      slug: article.slug,
      stage: article.stage,
      status: article.status,
    },
    coverage: offerCoverage(article, offers, today()),
    history,
    today: today(),
  };
}

/**
 * Settings rows that hold a credential rather than a preference, and are
 * therefore never returned by /api/settings - which the panel polls, so
 * everything in it reaches a browser. `channel_credentials` maps a secret
 * reference to a secret value; the panel gets the references it needs from
 * /api/distribution, which reports names only. Nothing writes this row through
 * the API either: it is absent from the PUT allowlist below.
 */
const CREDENTIAL_SETTINGS = new Set(['channel_credentials']);

/** The settings map the panel sees. */
function settingsPayload(rows: Array<{ key: string; value: unknown }>): Record<string, unknown> {
  return Object.fromEntries(
    rows.filter((row) => !CREDENTIAL_SETTINGS.has(row.key)).map((row) => [row.key, row.value]),
  );
}

/**
 * The placement settings a PUT may write: the network-agnostic default, and
 * one per network the platform can post to or is connected to. Derived rather
 * than listed so a second network's setting is writable the moment its adapter
 * is registered, without this file learning its name.
 */
async function placementSettingKeys(platformId: string): Promise<Set<string>> {
  const providers = new Set(registeredProviders());
  for (const connection of await listConnections(platformId)) providers.add(connection.provider);
  return new Set([DEFAULT_PLACEMENT_SETTING, ...[...providers].map(placementSettingKey)]);
}

/** A platform as the panel's switcher lists it. */
function platformSummary(platform: Platform, distributionEnabled: Set<string>) {
  return {
    id: platform.id,
    name: platform.name,
    monetisation: platform.monetisation,
    site_url: configuredSiteUrl(platform),
    links: siteLinks(platform),
    // A platform with no setting row has never had distribution switched on.
    distribution_enabled: distributionEnabled.has(platform.id),
    deals_enabled: offersDeals(platform.monetisation),
    categories: [...platform.categories],
    post_types: [...platform.postTypes],
    editions: platform.editions.map((edition) => ({
      id: edition.id,
      name: edition.name,
      time_zone: edition.timeZone,
      locale: edition.locale,
      currency: edition.currency,
    })),
  };
}

/** The settings rows of one platform, as /api/settings reads them. */
function platformSettings(platformId: string): Promise<Array<{ key: string; value: unknown }>> {
  return q<{ key: string; value: unknown }>('SELECT key, value FROM settings WHERE platform_id = $1', [
    platformId,
  ]);
}

/** The plain settings keys PUT /api/settings saves, each with the check its value must pass first. */
const CHECKED_SETTINGS: ReadonlyArray<readonly [string, z.ZodType]> = [
  [AUTO_ARTICLES_PER_DAY_SETTING, autoArticlesPerDaySchema],
  [EXPLAINER_ROTATION_SETTING, explainerRotationSchema],
  [MODELS_SETTING, modelsSchema],
  [MAX_REVISION_ROUNDS_SETTING, maxRevisionRoundsSchema],
  [MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING, maxAssemblyRewriteRoundsSchema],
  [WORKER_ENABLED_SETTING, workerEnabledSchema],
  [SCOUT_INTERVAL_HOURS_SETTING, scoutIntervalHoursSchema],
  [DISTRIBUTION_GATE_SETTING, distributionGateSchema],
];

/**
 * What GET and PUT /api/settings answer: the platform's settings, its own
 * `llm` choices, which engines can run, and for each engine credential every
 * platform shares only whether it is set and where from. A credential is
 * write-only: no value, nor any part of one, is ever in this reply.
 *
 * `claude_usage` is the Claude subscription token's last usage reading and
 * its hold (llm/claudeUsage.ts), or null when this platform's Claude runs do
 * not sign in with the token.
 */
async function settingsReply(platformId: string): Promise<Record<string, unknown>> {
  const [rows, panel, engines, claudeUsage, articlesPerDay, revisionRounds, assemblyRewriteRounds, explainerRotation] =
    await Promise.all([
      platformSettings(platformId),
      llmSettingsForPanel(platformId),
      engineStatus(platformId),
      claudeUsageForPanel(platformId),
      autoArticlesPerDay(platformId),
      maxRevisionRounds(platformId),
      maxAssemblyRewriteRounds(platformId),
      explainerRotationOn(platformId),
    ]);
  return {
    ...settingsPayload(rows),
    // The values the pipeline runs with, default included, for a platform
    // that has never saved its own.
    [AUTO_ARTICLES_PER_DAY_SETTING]: articlesPerDay,
    [MAX_REVISION_ROUNDS_SETTING]: revisionRounds,
    [MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING]: assemblyRewriteRounds,
    [EXPLAINER_ROTATION_SETTING]: explainerRotation,
    [LLM_SETTING]: panel.llm,
    llm_credentials: panel.llm_credentials,
    engines,
    claude_usage: claudeUsage,
  };
}

/** Map an operator-correctable refusal to its status; anything else is a 500. */
function domainRefusal(c: Context<ApiEnv>, err: unknown): Response {
  if (
    err instanceof ChannelAdminError ||
    err instanceof BettingLinkError ||
    err instanceof AdvertisingError ||
    err instanceof DealAdminError ||
    err instanceof OperatorSignatureError ||
    err instanceof PoolTokenError ||
    err instanceof SocialPostingError
  ) {
    return c.json({ error: err.message }, err.status);
  }
  throw err;
}

/**
 * A manual retry/release answered for one item: 404, 409 or the refreshed row.
 * The item is checked against the platform before anything is requeued.
 */
async function singleRecovery(
  c: Context<ApiEnv>,
  id: string,
  recover: (ids: string[]) => Promise<RecoveryOutcome>,
  wanted: 'failed' | 'held',
): Promise<Response> {
  if (!(await queueItemBelongs(c.get('platform').id, id))) {
    return c.json({ error: 'no queue item with that id' }, 404);
  }
  const outcome = await recover([id]);
  const item = await getItem(id);
  if (!item) return c.json({ error: 'no queue item with that id' }, 404);
  if (outcome.updated.length === 0) {
    return c.json(
      {
        error:
          wanted === 'failed'
            ? `only a failed item can be retried - this one is ${item.status}`
            : `only a held item can be released - this one is ${item.status}`,
      },
      409,
    );
  }
  return c.json({ ok: true, item });
}

/** ISO 8601 with an explicit offset: an event time without one is a guess. */
const EVENT_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

function validateEventStartsAt(input: unknown): Validated<string | null> {
  if (input === undefined || input === null || input === '') return { ok: true, value: null };
  if (typeof input !== 'string' || !EVENT_TIME_RE.test(input) || Number.isNaN(Date.parse(input))) {
    return {
      ok: false,
      error: 'event_starts_at must be an ISO 8601 date-time with an offset, e.g. 2026-10-03T19:30:00+10:00',
    };
  }
  return { ok: true, value: input };
}

function validateReferences(input: unknown): Validated<ReferenceMaterial[]> {
  if (input === undefined || input === null) return { ok: true, value: [] };
  if (!Array.isArray(input)) return { ok: false, error: 'references must be an array' };
  if (input.length > MAX_REFERENCES) {
    return { ok: false, error: `at most ${MAX_REFERENCES} reference materials allowed` };
  }
  const value: ReferenceMaterial[] = [];
  for (const raw of input) {
    if (typeof raw !== 'object' || raw === null) {
      return { ok: false, error: 'each reference must be an object' };
    }
    const { name, content } = raw as { name?: unknown; content?: unknown };
    if (typeof content !== 'string' || content.trim() === '') {
      return { ok: false, error: 'each reference needs non-empty markdown content' };
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_REFERENCE_BYTES) {
      return { ok: false, error: 'each reference must be 2 MB or smaller' };
    }
    const safeName =
      typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : `reference-${value.length + 1}.md`;
    value.push({ name: safeName, content });
  }
  return { ok: true, value };
}

/** Alt text is a caption, not prose - the site falls back to the title anyway. */
const MAX_ALT_CHARS = 300;

/** Room for the multipart envelope on top of the image itself. */
const MULTIPART_OVERHEAD = 64 * KIB_BYTES;

const NO_IMAGE_STORAGE =
  'hero-image storage is not configured - set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY on the agent platform';

interface HeroImageBody {
  /** Absent when the request is an alt-text-only edit. */
  upload: HeroImageUpload | null;
  alt: string | null;
}

type HeroImageParse =
  | { ok: true; value: HeroImageBody }
  | { ok: false; error: string; status: 400 | 413 };

/**
 * Read a hero-image drop off a multipart request: the `file` part (vetted for
 * format, magic bytes and size) plus an optional `alt` part. The file is
 * optional so the same route also carries an alt-text-only edit.
 */
async function readHeroImageBody(c: Context<ApiEnv>): Promise<HeroImageParse> {
  const limitMb = MAX_HERO_IMAGE_BYTES / 1024 / 1024;
  // Bound the read before it happens - parseBody() buffers the whole body.
  if (Number(c.req.header('Content-Length') ?? 0) > MAX_HERO_IMAGE_BYTES + MULTIPART_OVERHEAD) {
    return { ok: false, status: 413, error: `image too large - the limit is ${limitMb} MB` };
  }

  let body: Awaited<ReturnType<typeof c.req.parseBody>>;
  try {
    body = await c.req.parseBody();
  } catch {
    return { ok: false, status: 400, error: 'expected a multipart/form-data body' };
  }

  const alt = typeof body.alt === 'string' ? body.alt.trim().slice(0, MAX_ALT_CHARS) : '';
  const file = body.file;
  if (file === undefined || file === null || file === '') {
    return { ok: true, value: { upload: null, alt: alt || null } };
  }
  if (typeof file === 'string' || Array.isArray(file)) {
    return { ok: false, status: 400, error: 'the "file" part must be a single uploaded file' };
  }

  const checked = readHeroImageUpload(file.type, Buffer.from(await file.arrayBuffer()));
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  return { ok: true, value: { upload: checked.value, alt: alt || null } };
}

/**
 * Mirror a live post's new hero onto the pipeline article that wrote it, when
 * there is one. Without this, re-publishing that article (or one more editor
 * pass) would quietly restore the image the operator just replaced.
 *
 * The provenance moves with it: an image swapped in on a live post is the
 * operator's, and a row still saying 'generated' would offer someone else's
 * file to a social network for native upload.
 */
async function syncArticleHero(
  platformId: string,
  slug: string,
  heroImage: string | null,
  heroAlt: string | null,
): Promise<void> {
  const patch = heroImage
    ? JSON.stringify({ heroImage, ...(heroAlt ? { heroAlt } : {}) })
    : null;
  await q(
    `UPDATE articles
        SET hero_image_url    = $2,
            hero_alt          = $3,
            hero_image_source = CASE WHEN $2::text IS NULL THEN NULL ELSE 'operator' END,
            frontmatter       = CASE
                                  WHEN frontmatter IS NULL THEN NULL
                                  WHEN $4::jsonb IS NULL THEN frontmatter - 'heroImage' - 'heroAlt'
                                  ELSE (frontmatter - 'heroAlt') || $4::jsonb
                                END,
            updated_at        = now()
      WHERE slug = $1 AND platform_id = $5`,
    [slug, heroImage, heroAlt, patch, platformId],
  );
}

/**
 * Ask GitHub to rebuild the site. The content write has already happened by the time
 * this runs, so a failed dispatch is reported rather than thrown - the operator
 * needs to know the change is saved but not yet live.
 */
async function requestRebuild(platformId: string): Promise<{
  body: { dispatched: boolean; dispatchError: string | null };
  logged: { dispatched: boolean };
}> {
  try {
    await dispatchContentUpdated(await publishTargetFor(platformId));
    return { body: { dispatched: true, dispatchError: null }, logged: { dispatched: true } };
  } catch (err) {
    return {
      body: { dispatched: false, dispatchError: err instanceof Error ? err.message : String(err) },
      logged: { dispatched: false },
    };
  }
}

/** The site rebuild a write asked for, as its reply reports it. */
async function rebuildReply(platformId: string): Promise<{ dispatched: boolean; dispatch_error: string | null }> {
  const { body } = await requestRebuild(platformId);
  return { dispatched: body.dispatched, dispatch_error: body.dispatchError };
}

/**
 * Every stage's wall-clock budget, for the panel that turns "running for 52
 * minutes" into slow or stuck. Resolved per request rather than at module load
 * so a redeployed AGENT_RUN_TIMEOUT_SECONDS shows up on the next poll, and
 * resolved here rather than in the panel so one number governs the runner, the
 * reaper and the surface an operator reads it off.
 */
function stageBudgets(): Record<Stage, number> {
  return Object.fromEntries(
    STAGE_ORDER.map((stage) => [stage, stageBudgetSeconds(stage)]),
  ) as Record<Stage, number>;
}

/**
 * The same numbers in the shape the panel reads them in - a default plus the
 * per-stage values - so a client that asks "what is this stage allowed?" gets
 * the answer whichever of the two field names it was written against. Both are
 * served because both were pinned: the flat map is what this card's contract
 * names, `budgets` is what apps/admin reads, and a panel that finds neither
 * falls back to a hardcoded hour and prints a limit no stage is running under.
 */
function budgets(): { default_seconds: number; per_stage: Record<Stage, number> } {
  return {
    default_seconds: Math.min(config.agentRunTimeoutSeconds, MAX_STAGE_TIMEOUT_SECONDS),
    per_stage: stageBudgets(),
  };
}

const ADMIN_DIST = resolve(dirname(fileURLToPath(import.meta.url)), '../../../admin/dist');

/** Whether a request's Origin is a page on this machine: http(s) on localhost, 127.0.0.1 or [::1]. */
export function isLoopbackOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return isThisMachine(url);
}

export const UNKNOWN_API_ROUTE_ERROR = 'no admin API route at that path';

export interface AppOptions {
  /** How an X-Platform id is resolved - the registry unless a test supplies one. */
  loadPlatform?: PlatformLoader;
  /** Where the built admin panel is - apps/admin/dist unless a test supplies one. */
  adminDist?: string;
  /** Where product events go - Hera Analytics unless a test supplies a recorder. */
  trackEvent?: (event: AgentEvent) => void;
  /** The Meta app and Graph calls a sign-in uses - the real ones unless a test supplies its own. */
  metaSignIn?: MetaSignInDeps;
  /** How an operator's session is checked - Supabase and the allow-list unless a test supplies its own. */
  operatorAuth?: OperatorAuthDeps;
  /** The Vault and usage probe the Claude token pool uses - the real ones unless a test supplies its own. */
  claudePool?: ClaudePoolDeps;
}

export function createApp(options: AppOptions = {}): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  const trackEvent = options.trackEvent ?? ((event: AgentEvent) => void trackAgentEvent(event));
  app.use('*', routeSpanMiddleware());
  // The one admin portal is the panel this server serves, which calls its own
  // origin and needs no CORS. Only a panel run by Vite on this machine, built
  // with VITE_API_BASE, calls from another origin, so only loopback origins
  // are allowed: a copy of the panel served anywhere else cannot drive this API.
  // X-Devteam-Trace-Id (X-Trace-Id from an older panel) and X-Platform have to
  // survive that preflight, and the browser has to be allowed to read the
  // echoed trace id back.
  app.use(
    '*',
    cors({
      origin: (origin) => (isLoopbackOrigin(origin) ? origin : null),
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', SESSION_HEADER, TRACE_HEADER, PLATFORM_HEADER],
      exposeHeaders: [TRACE_HEADER, SESSION_HEADER],
      maxAge: 86_400,
    }),
  );

  // Trace correlation: adopt (or mint) the panel's X-Trace-Id before anything
  // else on /api/*, so even a 401 is logged under the caller's id.
  app.use('/api/*', traceMiddleware());

  app.onError((err, c) => {
    const traceId = c.get('traceId') ?? '';
    runWithTrace(traceId, () =>
      log.error('unhandled route error', {
        method: c.req.method,
        path: c.req.path,
        error: err,
        stack: err.stack,
      }),
    );
    // Same { error } shape apps/admin/src/api.ts already reads, plus the trace
    // id so the panel can point its own error report at these log lines. The
    // message stays generic - the detail is in the log line, not the response.
    return c.json({ error: 'internal server error', traceId }, 500, { [TRACE_HEADER]: traceId });
  });

  // Every route but health needs an allowed operator's Supabase session.
  app.use('/api/*', operatorAuth(options.operatorAuth));

  // After auth, so a bad token is still a 401 whatever platform it names.
  app.use('/api/*', platformMiddleware(options.loadPlatform));

  // Who is signed in, so the panel can show it. Only the email: the rest of the
  // Supabase user stays with Supabase.
  app.get(OPERATOR_PATH, (c) => c.json({ email: c.get('operator').email }));

  // The liveness check: no database or Supabase call, so a slow dependency
  // cannot get every replica restarted.
  app.get('/api/health', (c) => {
    if (telemetryCheckPending()) return c.json({ ok: false, error: 'telemetry check pending' }, 503);
    return c.json({ ok: true });
  });

  // The panel's landing screen, polled every 4s. Each section settles on its
  // own: one failing query degrades that figure and names itself in
  // failedSections instead of collapsing the whole dashboard to a 500, and the
  // failure is logged under the request's trace id with the section that
  // produced it, so a recurring overview error can be attributed to a cause.
  app.get('/api/overview', async (c) => {
    const platformId = c.get('platform').id;
    const failedSections: string[] = [];
    const section = async <T>(name: string, load: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await load();
      } catch (err) {
        failedSections.push(name);
        log.error('overview section failed', {
          section: name,
          error: err instanceof Error ? err : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
        return fallback;
      }
    };

    const [topics, articles, runningSessions, usage30d, recentSessions, settings] = await Promise.all([
      section(
        'topics',
        () =>
          q<{ status: string; n: string }>(
            'SELECT status, count(*) n FROM topics WHERE platform_id = $1 GROUP BY status',
            [platformId],
          ),
        [] as Array<{ status: string; n: string }>,
      ),
      section(
        'articles',
        () =>
          q<{ stage: string; status: string; n: string }>(
            'SELECT stage, status, count(*) n FROM articles WHERE platform_id = $1 GROUP BY stage, status',
            [platformId],
          ),
        [] as Array<{ stage: string; status: string; n: string }>,
      ),
      section(
        'runningSessions',
        async () => {
          const rows = await q<{ n: string }>(
            "SELECT count(*) n FROM agent_sessions WHERE platform_id = $1 AND status = 'running'",
            [platformId],
          );
          return Number(rows[0]?.n ?? 0);
        },
        0,
      ),
      section(
        'usage30d',
        async () => {
          const rows = await q<{ cost: string; tin: string; tout: string; runs: string }>(
            `SELECT COALESCE(sum(cost_usd), 0) cost, COALESCE(sum(tokens_input), 0) tin,
                    COALESCE(sum(tokens_output), 0) tout, count(*) runs
             FROM agent_sessions
             WHERE platform_id = $1 AND started_at > now() - interval '30 days'`,
            [platformId],
          );
          return {
            costUsd: Number(rows[0]?.cost ?? 0),
            tokensInput: Number(rows[0]?.tin ?? 0),
            tokensOutput: Number(rows[0]?.tout ?? 0),
            runs: Number(rows[0]?.runs ?? 0),
          };
        },
        { costUsd: 0, tokensInput: 0, tokensOutput: 0, runs: 0 },
      ),
      section(
        'recentSessions',
        () =>
          q(
            `SELECT s.id, s.agent, s.model, s.status, s.summary, s.error, s.cost_usd,
                    s.tokens_input, s.tokens_output, s.started_at, s.ended_at,
                    s.article_id, s.scout_run_id, s.attempt, s.kind, a.title article_title
             FROM agent_sessions s LEFT JOIN articles a ON a.id = s.article_id
             WHERE s.platform_id = $1
             ORDER BY s.started_at DESC LIMIT 12`,
            [platformId],
          ),
        [] as unknown[],
      ),
      section(
        'settings',
        async () => {
          const [publishMode, workerEnabled] = await Promise.all([
            publishModeOf(platformId),
            getSetting(platformId, WORKER_ENABLED_SETTING, true),
          ]);
          return { publishMode, workerEnabled };
        },
        { publishMode: 'approval', workerEnabled: true },
      ),
    ]);

    return c.json({
      topics,
      articles,
      runningSessions,
      usage30d,
      recentSessions,
      publishMode: settings.publishMode,
      workerEnabled: settings.workerEnabled,
      // Sorted, so a poll every 4s cannot reorder the panel's banner just
      // because the queries failed in a different order.
      failedSections: failedSections.sort(),
    });
  });

  // ── Topics ────────────────────────────────────────────────────────────────
  app.get('/api/topics', async (c) => {
    const platformId = c.get('platform').id;
    const status = c.req.query('status');
    const rows = status
      ? await q(
          'SELECT * FROM topics WHERE platform_id = $1 AND status = $2 ORDER BY created_at DESC LIMIT 200',
          [platformId, status],
        )
      : await q('SELECT * FROM topics WHERE platform_id = $1 ORDER BY created_at DESC LIMIT 200', [
          platformId,
        ]);
    return c.json({ topics: rows });
  });

  // Approve one or many topics → each becomes an article queued at research.
  app.post('/api/topics/approve', async (c) => {
    const { ids } = (await c.req.json()) as { ids: string[] };
    if (!Array.isArray(ids) || ids.length === 0) return c.json({ error: 'ids required' }, 400);
    const platformId = c.get('platform').id;
    const created: unknown[] = [];
    for (const id of ids) {
      const approval = { platformId, topicId: id, from: 'suggested' } as const;
      const article = await createArticleFromTopic(approval);
      if (!article) continue;
      // Pipeline work is picked up later by the worker's database poll, so the
      // entity ids logged here are what join those [pipeline] lines back to
      // this request's trace id.
      log.info('article queued from topic approval', { topic_id: id, article_id: article.id });
      trackEvent(topicApprovedEvent(approval, article, 'person'));
      created.push(article);
    }
    return c.json({ created });
  });

  // Manual operator topic: hand-written topic + instructions + markdown
  // references, stored as a draft with NO article row (the staged-review guard -
  // approval is a separate, explicit step). Passing an `id` edits an existing
  // draft in place instead of creating a new one.
  app.post('/api/topics/manual', async (c) => {
    const platform = c.get('platform');
    const body = (await c.req.json().catch(() => null)) as {
      id?: string;
      title?: string;
      instructions?: string;
      category?: string;
      post_type?: string;
      hero_alt?: string;
      references?: unknown;
      edition_id?: unknown;
      event_starts_at?: unknown;
    } | null;
    if (!body) return c.json({ error: 'invalid JSON body' }, 400);

    const title = body.title?.trim();
    if (!title) return c.json({ error: 'title is required' }, 400);
    const normTitle = slugify(title);
    if (!normTitle) return c.json({ error: 'title must contain letters or numbers' }, 400);

    const editionId = typeof body.edition_id === 'string' ? body.edition_id.trim() : '';
    if (!platform.editions.some((edition) => edition.id === editionId)) {
      return c.json(
        { error: `edition_id must be one of: ${platform.editions.map((edition) => edition.id).join(', ')}` },
        400,
      );
    }
    const eventStartsAt = validateEventStartsAt(body.event_starts_at);
    if (!eventStartsAt.ok) return c.json({ error: eventStartsAt.error }, 400);

    const category = body.category?.trim() || platform.categories[0];
    if (!platform.categories.includes(category)) {
      return c.json({ error: `category must be one of: ${platform.categories.join(', ')}` }, 400);
    }
    const postType = body.post_type?.trim() || platform.postTypes[0];
    if (!platform.postTypes.includes(postType)) {
      return c.json({ error: `post_type must be one of: ${platform.postTypes.join(', ')}` }, 400);
    }

    const instructions = body.instructions?.trim() || null;
    // The brief is checked as well as the title: "the Cup on Tuesday" says
    // nothing about horses until the instructions name the race.
    const blocked = blockedTopicReason(platform, [title, instructions ?? ''].join('\n'));
    if (blocked) return c.json({ error: blocked }, 400);

    const refs = validateReferences(body.references);
    if (!refs.ok) return c.json({ error: refs.error }, 400);

    const notes = JSON.stringify(refs.value);
    // The hero image itself is uploaded separately (it needs a row to hang
    // off); its alt text rides along with the rest of the brief so editing it
    // never means re-uploading the file.
    const heroAlt = body.hero_alt?.trim().slice(0, MAX_ALT_CHARS) || null;

    try {
      if (body.id) {
        const [updated] = await q(
          `UPDATE topics
             SET title = $2, norm_title = $3, category = $4, post_type = $5,
                 instructions = $6, research_notes = $7::jsonb, hero_alt = $8,
                 edition_id = $10, event_starts_at = $11, updated_at = now()
           WHERE id = $1 AND platform_id = $9 AND source = 'manual' AND status = 'draft'
           RETURNING *`,
          [
            body.id,
            title,
            normTitle,
            category,
            postType,
            instructions,
            notes,
            heroAlt,
            platform.id,
            editionId,
            eventStartsAt.value,
          ],
        );
        if (!updated) return c.json({ error: 'draft topic not found' }, 404);
        return c.json({ topic: updated });
      }
      const [topic] = await q(
        `INSERT INTO topics
           (platform_id, edition_id, title, norm_title, category, post_type, source, status,
            instructions, research_notes, hero_alt, event_starts_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'manual', 'draft', $7, $8::jsonb, $9, $10)
         RETURNING *`,
        [
          platform.id,
          editionId,
          title,
          normTitle,
          category,
          postType,
          instructions,
          notes,
          heroAlt,
          eventStartsAt.value,
        ],
      );
      return c.json({ topic }, 201);
    } catch (err) {
      if (err instanceof Error && /duplicate key|unique/i.test(err.message)) {
        return c.json({ error: 'a topic with a similar title already exists' }, 409);
      }
      throw err;
    }
  });

  // Approve a single draft manual topic → create its article at stage=research.
  // The costly generation run only ever fires here, never on topic capture.
  app.post('/api/topics/:id/approve', async (c) => {
    const platformId = c.get('platform').id;
    const id = c.req.param('id');
    if (!(await topicBelongs(platformId, id))) return c.json({ error: 'topic not found' }, 404);
    const approval = { platformId, topicId: id, from: 'draft' } as const;
    const article = await createArticleFromTopic(approval);
    if (!article) return c.json({ error: 'draft topic not found or already approved' }, 409);
    log.info('article queued from manual topic approval', { topic_id: id, article_id: article.id });
    trackEvent(topicApprovedEvent(approval, article, 'person'));
    return c.json({ article });
  });

  // Hero image for a draft manual topic - the operator drops the photo while
  // briefing the piece, and approval copies it onto the article. Alt text is
  // part of the brief payload above, not of this upload.
  app.post('/api/topics/:id/hero-image', async (c) => {
    const parsed = await readHeroImageBody(c);
    if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
    if (!parsed.value.upload) return c.json({ error: 'expected an image in the "file" part' }, 400);
    if (!storageConfigured()) return c.json({ error: NO_IMAGE_STORAGE }, 503);

    const id = c.req.param('id');
    const platformId = c.get('platform').id;
    const [topic] = await q<{ id: string }>(
      "SELECT id FROM topics WHERE id = $1 AND platform_id = $2 AND source = 'manual' AND status = 'draft'",
      [id, platformId],
    );
    if (!topic) return c.json({ error: 'draft topic not found' }, 404);

    const url = await storeHeroImage(platformId, 'topic', id, parsed.value.upload);
    const [updated] = await q(
      'UPDATE topics SET hero_image_url = $2, updated_at = now() WHERE id = $1 RETURNING *',
      [id, url],
    );
    log.info('hero image attached to topic', { topic_id: id });
    return c.json({ topic: updated });
  });

  app.delete('/api/topics/:id/hero-image', async (c) => {
    const id = c.req.param('id');
    const platformId = c.get('platform').id;
    const [updated] = await q<{ id: string }>(
      `UPDATE topics SET hero_image_url = NULL, hero_alt = NULL, updated_at = now()
       WHERE id = $1 AND platform_id = $2 AND source = 'manual' AND status = 'draft'
       RETURNING id`,
      [id, platformId],
    );
    if (!updated) return c.json({ error: 'draft topic not found' }, 404);
    return c.json({ ok: true });
  });

  app.post('/api/topics/reject', async (c) => {
    const { ids } = (await c.req.json()) as { ids: string[] };
    if (!Array.isArray(ids) || ids.length === 0) return c.json({ error: 'ids required' }, 400);
    await q(
      `UPDATE topics SET status = 'rejected', updated_at = now()
       WHERE id = ANY($1) AND platform_id = $2 AND status = 'suggested'`,
      [ids, c.get('platform').id],
    );
    return c.json({ ok: true });
  });

  // ── Topic scout ───────────────────────────────────────────────────────────
  // One search per edition, as the scheduler queues them. `queued` stays the
  // first run's id so callers of the single-run shape keep working.
  app.post('/api/scout', async (c) => {
    const platform = c.get('platform');
    if (platform.editions.length === 0) {
      return c.json({ error: `platform ${platform.id} has no editions to scout` }, 400);
    }
    const runs: { id: string; edition_id: string }[] = [];
    for (const edition of platform.editions) {
      const id = await enqueueScoutRun(platform.id, edition.id);
      log.info('scout run queued', { scout_run_id: id, edition_id: edition.id });
      runs.push({ id, edition_id: edition.id });
    }
    return c.json({ queued: runs[0].id, runs }, 202);
  });

  app.get('/api/scout/queue', async (c) => {
    return c.json(await scoutQueueStatus(c.get('platform').id));
  });

  app.get('/api/scout-runs', async (c) => {
    const rows = await q(
      'SELECT * FROM scout_runs WHERE platform_id = $1 ORDER BY started_at DESC LIMIT 20',
      [c.get('platform').id],
    );
    return c.json({ runs: rows });
  });

  // ── Articles (the pipeline board) ────────────────────────────────────────
  // attempt / stale_from_stage / review_stale ride along on the list because
  // the panel renders "attempt 2", "out of date" and a disabled publish
  // control straight off a row - none of that is re-derived client-side. The
  // lease columns and `stageBudgets` are there for the same reason: how long a
  // claim has left, and how long its stage was allowed, are what decide
  // whether a running article is slow or stuck. What waits for a person comes
  // first, so a busy site's newer articles cannot push it off the list.
  app.get('/api/articles', async (c) => {
    const platform = c.get('platform');
    const rows = await q(
      `SELECT a.id, a.topic_id, a.title, a.slug, a.category, a.post_type, a.stage, a.status,
              a.revision_round, a.error, a.failure_class, a.stage_attempts,
              a.published_at, a.created_at, a.updated_at,
              a.hero_image_url, (a.seo_review ->> 'score') seo_score,
              a.attempt, a.stale_from_stage, a.claimed_at, a.heartbeat_at, a.lease_expires_at,
              a.edition_id, a.event_starts_at, a.odds_as_at,
              a.assembly_rewrite_round, ${assemblySendBackReasonSql('a')} AS assembly_send_back_reason,
              CASE WHEN a.approval ->> 'decision' = 'held' THEN a.approval ->> 'summary' END AS approval_reason,
              ${reviewStaleSql('a')} AS review_stale
       FROM articles a WHERE a.platform_id = $1
       ORDER BY (a.status = 'waiting_approval') DESC, a.updated_at DESC LIMIT 200`,
      [platform.id],
    );
    return c.json({
      articles: rows,
      stageBudgets: stageBudgets(),
      budgets: budgets(),
      [MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING]: await maxAssemblyRewriteRounds(platform.id),
      daily_plan: await currentDailyPlan(platform),
    });
  });

  app.get('/api/articles/:id', async (c) => {
    const [article] = await q<ArticleRow & { review_stale: boolean }>(
      `SELECT a.*, ${reviewStaleSql('a')} AS review_stale FROM articles a
        WHERE a.id = $1 AND a.platform_id = $2`,
      [c.req.param('id'), c.get('platform').id],
    );
    if (!article) return c.json({ error: 'not found' }, 404);
    const sessions = await q<SessionAttemptRow>(
      'SELECT * FROM agent_sessions WHERE article_id = $1 ORDER BY started_at ASC',
      [article.id],
    );
    const reviewStale = article.review_stale === true;
    return c.json({
      article,
      sessions,
      // One article, one history: every attempt at every stage, grouped the
      // way the pipeline ran them rather than as a flat session log.
      attempts: groupAttempts(sessions),
      outOfDateStages: outOfDateStages(article.stale_from_stage, article.stage),
      stageBudgets: stageBudgets(),
      budgets: budgets(),
      reviewStale,
      reviewStaleReason: reviewStale ? REVIEW_STALE_REASON : null,
      // What publishing this piece queued for social, and what became of it.
      distribution: await itemsForArticle(article.id),
    });
  });

  // Re-queue where it stands. The retry-forward action below is the one that
  // picks a stage; this stays the cheap "run that again" lever, and goes
  // through the same engine so it carries the same bookkeeping - the claim of
  // the run that stopped is released, and the re-run is its own attempt.
  app.post('/api/articles/:id/retry', async (c) => {
    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) return c.json({ error: 'not found' }, 404);
    const result = await requeueInPlace(id);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    log.info('article re-queued for retry', { article_id: id, attempt: result.article.attempt });
    return c.json({ ok: true });
  });

  // Retry forward: re-run one stage against the article's stored upstream
  // columns and carry on through the rest of the run. Everything after the
  // retried stage is marked out of date and regenerated as the run passes
  // through it again.
  app.post('/api/articles/:id/retry-stage', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { stage?: unknown } | null;
    const parsed = parseStageParam(body?.stage);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) return c.json({ error: 'not found' }, 404);
    const result = await retryFromStage(id, parsed.stage);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    log.info('article retried from a stage', {
      article_id: id,
      stage: parsed.stage,
      attempt: result.article.attempt,
    });
    return c.json({ ok: true, article: result.article });
  });

  // Run one stage in isolation: same agent, same stored input, no writes to
  // the article and never the publisher. The session is recorded as a test so
  // the tokens it spends still show up in /api/usage.
  app.post('/api/articles/:id/test-stage', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { stage?: unknown } | null;
    const parsed = parseTestStageParam(body?.stage);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const id = c.req.param('id');
    const [article] = await q<ArticleRow>(
      'SELECT * FROM articles WHERE id = $1 AND platform_id = $2',
      [id, c.get('platform').id],
    );
    if (!article) return c.json({ error: 'not found' }, 404);
    if (article.status === 'running') {
      return c.json({ error: 'the article is mid-stage - try again when it finishes' }, 409);
    }

    try {
      const result = await runTestStage(article, parsed.stage);
      log.info('stage tested in isolation', {
        article_id: id,
        stage: parsed.stage,
        session_id: result.sessionId,
        cost_usd: result.costUsd,
      });
      return c.json(result);
    } catch (err) {
      // Scrubbed again at the boundary that serves it: the panel renders this
      // sentence verbatim, and redaction is this side's job.
      const message = scrubSecrets(err instanceof Error ? err.message : String(err));
      log.error('stage test failed', { article_id: id, stage: parsed.stage, error: message });
      return c.json({ error: message }, 500);
    }
  });

  // Back to research — for when the source inputs themselves were wrong and
  // even the stored research has to be paid for again.
  app.post('/api/articles/:id/rerun-all', async (c) => {
    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) return c.json({ error: 'not found' }, 404);
    const result = await rerunAll(id);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    log.info('article re-queued from research', { article_id: id, attempt: result.article.attempt });
    return c.json({ ok: true });
  });

  app.post('/api/articles/:id/approve-publish', async (c) => {
    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) return c.json({ error: 'not found' }, 404);
    // The staleness guard is part of the same statement: a draft regenerated
    // after the review that approved it must not become a published,
    // review-branded piece, and the panel's disabled button is only the first
    // line of that.
    const rows = await q<{ id: string }>(
      `UPDATE articles a SET status = 'queued', updated_at = now()
       WHERE a.id = $1 AND a.stage = 'publish' AND a.status = 'waiting_approval'
         AND NOT ${reviewStaleSql('a')}
       RETURNING a.id`,
      [id],
    );
    if (rows.length === 0) {
      const [article] = await q<{ review_stale: boolean }>(
        `SELECT ${reviewStaleSql('a')} AS review_stale FROM articles a WHERE a.id = $1`,
        [id],
      );
      if (article?.review_stale) return c.json({ error: REVIEW_STALE_PUBLISH_ERROR }, 409);
      return c.json({ error: 'not awaiting approval' }, 409);
    }
    log.info('article publish approved', { article_id: rows[0].id });
    return c.json({ ok: true });
  });

  // Cancel, including a running article: the lease is expired in the same
  // statement, so the worker running the stage unwinds at its next heartbeat
  // instead of the row staying wedged in 'running' with no operator lever.
  app.post('/api/articles/:id/cancel', async (c) => {
    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) return c.json({ error: 'not found' }, 404);
    const result = await cancelArticle(id);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    log.info('article cancelled', { article_id: id, pending: result.pending });
    return c.json({ ok: true, pending: result.pending });
  });

  // Admin feedback → one editor pass. Requires a draft to edit; works on done
  // (published) articles too — the piece re-runs edit → seo_review → assemble
  // → image → approve (on a site that publishes on its own) → publish,
  // upserting the same post slug.
  app.post('/api/articles/:id/feedback', async (c) => {
    const { feedback } = (await c.req.json()) as { feedback?: string };
    if (!feedback?.trim()) return c.json({ error: 'feedback required' }, 400);
    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) return c.json({ error: 'not found' }, 404);
    const rows = await q(
      `UPDATE articles
       SET feedback = $2, stage = 'edit', status = 'queued', error = NULL, updated_at = now()
       WHERE id = $1 AND status <> 'running' AND draft_md IS NOT NULL
       RETURNING id`,
      [id, feedback.trim()],
    );
    if (rows.length === 0) {
      return c.json({ error: 'article has no draft yet or is currently running' }, 409);
    }
    log.info('article re-queued for an editor pass', { article_id: rows[0].id });
    return c.json({ ok: true });
  });

  // ── Hero image (operator drop) ───────────────────────────────────────────
  // The image agent can't always find a photo worth publishing, so the panel
  // lets an operator attach one by hand at any point before (or after) the
  // publish. It lands in its own column as well as in frontmatter, so a
  // re-assembly can't lose it and the image stage knows to stand down.
  //
  // The file part is optional: posting alt text alone re-labels the image
  // that is already attached.
  app.post('/api/articles/:id/hero-image', async (c) => {
    const parsed = await readHeroImageBody(c);
    if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
    if (parsed.value.upload && !storageConfigured()) {
      return c.json({ error: NO_IMAGE_STORAGE }, 503);
    }

    const id = c.req.param('id');
    const [article] = await q<{ id: string; status: string; hero_image_url: string | null }>(
      'SELECT id, status, hero_image_url FROM articles WHERE id = $1 AND platform_id = $2',
      [id, c.get('platform').id],
    );
    if (!article) return c.json({ error: 'article not found' }, 404);
    if (article.status === 'running') {
      return c.json({ error: 'the article is mid-stage - try again when it finishes' }, 409);
    }

    const url = parsed.value.upload
      ? await storeHeroImage(c.get('platform').id, 'article', id, parsed.value.upload)
      : article.hero_image_url;
    if (!url) return c.json({ error: 'attach an image file first' }, 400);

    const { alt } = parsed.value;
    // One statement, so a stage that starts mid-request can't have its own
    // frontmatter write clobbered by a stale read-modify-write here. heroAlt is
    // dropped before the merge because a JSON null would fail the site's
    // frontmatter schema, where the key is optional-but-string.
    //
    // `hero_image_source` moves with the image. The image stage may already
    // have recorded a hero it generated, and leaving that behind would leave
    // the row claiming an operator's file as ours - which is the one thing
    // that column is read for, since only an image we made may be uploaded
    // natively to a social network.
    const [updated] = await q(
      `UPDATE articles
          SET hero_image_url    = $2,
              hero_alt          = $3,
              hero_image_source = 'operator',
              frontmatter       = CASE WHEN frontmatter IS NULL THEN NULL
                                       ELSE (frontmatter - 'heroAlt') || $4::jsonb END,
              updated_at        = now()
        WHERE id = $1 AND status <> 'running'
        RETURNING id, hero_image_url, hero_alt, stage, status, published_at`,
      [id, url, alt, JSON.stringify({ heroImage: url, ...(alt ? { heroAlt: alt } : {}) })],
    );
    if (!updated) {
      return c.json({ error: 'the article just started running - try again when it finishes' }, 409);
    }
    log.info('hero image set on article', {
      article_id: id,
      action: parsed.value.upload ? 'upload' : 'alt_only',
    });
    return c.json({ article: updated });
  });

  // Detach: the piece falls back to whatever the image agent finds on its next
  // pass, or to the generated cover fill.
  app.delete('/api/articles/:id/hero-image', async (c) => {
    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) {
      return c.json({ error: 'article not found' }, 404);
    }
    const [updated] = await q<{ id: string }>(
      `UPDATE articles
          SET hero_image_url    = NULL,
              hero_alt          = NULL,
              hero_image_source = NULL,
              frontmatter       = CASE WHEN frontmatter IS NULL THEN NULL
                                       ELSE frontmatter - 'heroImage' - 'heroAlt' END,
              updated_at        = now()
        WHERE id = $1 AND status <> 'running'
        RETURNING id`,
      [id],
    );
    if (!updated) return c.json({ error: 'article not found, or mid-stage' }, 409);
    log.info('hero image removed from article', { article_id: id });
    return c.json({ ok: true });
  });

  // Re-run the publish stage for an already-published article. It is
  // deterministic and LLM-free, so this is the cheap way to push a hero image
  // dropped after publication out to the live site (unlike the feedback loop,
  // which pays for an editor pass).
  app.post('/api/articles/:id/republish', async (c) => {
    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) return c.json({ error: 'not found' }, 404);
    // The staleness guard rides in the statement the same way it does on the
    // approval path: this queues a publish, and a draft the reviewer has never
    // seen must not reach the live site through the cheap door either. The
    // publisher refuses it too, but a 409 here tells the operator at the click
    // rather than through a failed run.
    const rows = await q<{ id: string }>(
      `UPDATE articles a SET stage = 'publish', status = 'queued', error = NULL, updated_at = now()
       WHERE a.id = $1 AND a.stage = 'done' AND a.status = 'done'
         AND a.slug IS NOT NULL AND a.draft_md IS NOT NULL AND a.frontmatter IS NOT NULL
         AND NOT ${reviewStaleSql('a')}
       RETURNING a.id`,
      [id],
    );
    if (rows.length === 0) {
      if (await isReviewStale(id)) return c.json({ error: REVIEW_STALE_PUBLISH_ERROR }, 409);
      return c.json({ error: 'only a finished, published article can be republished' }, 409);
    }
    log.info('article re-queued for publish', { article_id: rows[0].id });
    return c.json({ ok: true });
  });

  // ── Per-offer records (launch-window links and dated prices) ─────────────
  // A launch-window SKU is in no feed and cannot be polled through the Product
  // Advertising API, so these are the only routes by which a real destination
  // and a real price reach a page on announcement day.
  app.get('/api/articles/:id/offers', async (c) => {
    const [article] = await q<OfferArticle>(
      `SELECT id, title, slug, stage, status, draft_md, research, affiliate_links, frontmatter
         FROM articles WHERE id = $1 AND platform_id = $2`,
      [c.req.param('id'), c.get('platform').id],
    );
    if (!article) return c.json({ error: 'not found' }, 404);
    return c.json(await offerCoverageResponse(article));
  });

  // Attach (or replace) one product's offer. PUT because the record is keyed
  // by (article, /go/ slug): saving the same slug twice is one record with two
  // versions, not two records.
  app.put('/api/articles/:id/offers/:slug', async (c) => {
    const id = c.req.param('id');
    const [article] = await q<OfferArticle>(
      `SELECT id, title, slug, stage, status, draft_md, research, affiliate_links, frontmatter
         FROM articles WHERE id = $1 AND platform_id = $2`,
      [id, c.get('platform').id],
    );
    if (!article) return c.json({ error: 'not found' }, 404);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'expected a JSON body' }, 400);
    }
    // `source` is fixed rather than read off the body: this route is the
    // editor surface, and a record that claims to have come from a feed is a
    // claim about how much the price can be trusted. A feed sync writes its
    // own records through saveOffer().
    const parsed = validateOfferInput(
      { ...(body as Record<string, unknown>), goSlug: c.req.param('slug'), source: 'editor' },
      today(),
    );
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    await saveOffer(id, parsed.value);
    log.info('offer attached to article', {
      article_id: id,
      go_slug: parsed.value.goSlug,
      source: parsed.value.source,
      preorder: parsed.value.preorder,
    });
    return c.json(await offerCoverageResponse(article));
  });

  // Detach. The revisions stay: what a reader was shown, and on whose
  // authority, outlives the record.
  app.delete('/api/articles/:id/offers/:slug', async (c) => {
    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) return c.json({ error: 'not found' }, 404);
    const removed = await deleteOffer(id, c.req.param('slug'));
    if (!removed) return c.json({ error: 'no offer attached to that slug' }, 404);
    const [article] = await q<OfferArticle>(
      `SELECT id, title, slug, stage, status, draft_md, research, affiliate_links, frontmatter
         FROM articles WHERE id = $1 AND platform_id = $2`,
      [id, c.get('platform').id],
    );
    if (!article) return c.json({ error: 'not found' }, 404);
    log.info('offer detached from article', { article_id: id, go_slug: c.req.param('slug') });
    return c.json(await offerCoverageResponse(article));
  });

  // Rebuild the page from the offers now attached. It is the only way an offer
  // attached after the card was assembled reaches the reader, which is why the
  // panel asks for it explicitly rather than re-queueing a card behind the
  // operator's back.
  //
  // Only a card that has already been assembled once: sending a piece still in
  // review forward to assemble would skip the stages it has not had yet, and a
  // card that has never been assembled will pick the offers up on its first
  // pass anyway. In approval mode the rebuilt card comes back to the gate; on a
  // site that publishes on its own the approver reads it again.
  app.post('/api/articles/:id/reassemble', async (c) => {
    const id = c.req.param('id');
    if (!(await articleBelongs(c.get('platform').id, id))) return c.json({ error: 'not found' }, 404);
    const rows = await q<{ id: string }>(
      `UPDATE articles SET stage = 'assemble', status = 'queued', error = NULL, updated_at = now()
       WHERE id = $1 AND status <> 'running'
         AND stage = ANY($2::text[])
         AND draft_md IS NOT NULL AND outline IS NOT NULL AND frontmatter IS NOT NULL
       RETURNING id`,
      [id, ASSEMBLED_STAGES],
    );
    if (rows.length === 0) {
      return c.json(
        { error: 'only a card that has already been assembled can be rebuilt, and not mid-stage' },
        409,
      );
    }
    log.info('article re-queued for assembly', { article_id: rows[0].id });
    return c.json({ ok: true });
  });

  // ── Published site content (the content store — what the website builds from) ─
  // Each live post carries the edition and event time stored on its own row, so a
  // post with no pipeline article behind it (most of the site predates the
  // pipeline) still has both.
  app.get('/api/published', async (c) => {
    const posts = await listPosts(c.get('platform').id);
    return c.json({ posts });
  });

  // Hero image on a post that is already live. The pipeline only knows about
  // articles it wrote itself; most of what is on the site predates it and has
  // no articles row at all, so this route edits the published post row directly -
  // it is the only way to re-image an older post. When a pipeline article does
  // exist for the slug, its copy is updated too, so a later re-publish can't
  // push the old image back over this one.
  //
  // As with the article route, the file part is optional: alt text on its own
  // re-labels the hero already there.
  app.post('/api/published/:slug/hero-image', async (c) => {
    const parsed = await readHeroImageBody(c);
    if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
    if (parsed.value.upload && !storageConfigured()) return c.json({ error: NO_IMAGE_STORAGE }, 503);

    const platformId = c.get('platform').id;
    const slug = c.req.param('slug');
    const current = await getPostHero(platformId, slug);
    if (!current) return c.json({ error: 'no live post with that slug' }, 404);

    const heroImage = parsed.value.upload
      ? await storeHeroImage(c.get('platform').id, 'post', slug, parsed.value.upload)
      : current.heroImage;
    if (!heroImage) return c.json({ error: 'attach an image file first' }, 400);
    const heroAlt = parsed.value.alt;

    await setPostHero(platformId, slug, { heroImage, heroAlt });
    await syncArticleHero(platformId, slug, heroImage, heroAlt);
    const rebuild = await requestRebuild(platformId);
    log.info('hero image set on a live post', {
      slug,
      action: parsed.value.upload ? 'upload' : 'alt_only',
      ...rebuild.logged,
    });
    return c.json({ post: { slug, hero_image: heroImage, hero_alt: heroAlt }, ...rebuild.body });
  });

  app.delete('/api/published/:slug/hero-image', async (c) => {
    const platformId = c.get('platform').id;
    const slug = c.req.param('slug');
    const removed = await setPostHero(platformId, slug, { heroImage: null, heroAlt: null });
    if (!removed) return c.json({ error: 'no live post with that slug' }, 404);
    await syncArticleHero(platformId, slug, null, null);
    const rebuild = await requestRebuild(platformId);
    log.info('hero image removed from a live post', { slug, ...rebuild.logged });
    return c.json({ ok: true, ...rebuild.body });
  });

  app.delete('/api/published/:slug', async (c) => {
    const slug = c.req.param('slug');
    const platformId = c.get('platform').id;
    const result = await deletePost(platformId, slug);
    if (!result) return c.json({ error: 'not found' }, 404);
    // The publisher skips the site rebuild when what it is about to push
    // matches `published_digest`, the receipt of the last version pushed live.
    // The post it describes has just been removed from the site, so the receipt has
    // to go with it: leaving it would make the operator's usual
    // delete-then-republish recovery compute the same digest, skip the
    // dispatch, and leave the page missing from the live site. `pub_date`
    // stays - restoring a post is not re-publishing it on a new date.
    await q(
      'UPDATE articles SET published_digest = NULL, updated_at = now() WHERE slug = $1 AND platform_id = $2',
      [slug, c.get('platform').id],
    );
    // Rebuild so the site actually drops the page; deletion already succeeded,
    // so a dispatch failure is reported, not thrown.
    let dispatched = false;
    let dispatchError: string | null = null;
    try {
      await dispatchContentUpdated(await publishTargetFor(c.get('platform').id));
      dispatched = true;
    } catch (err) {
      dispatchError = err instanceof Error ? err.message : String(err);
    }
    return c.json({ ok: true, removedLinks: result.removedLinks, dispatched, dispatchError });
  });

  // ── Betting links (a betting site's hand-managed /go/ destinations) ──────
  app.get('/api/betting-links', async (c) => {
    const platform = c.get('platform');
    try {
      requireBettingLinks(platform);
      return c.json({ betting_links: await listBettingLinks(platform.id) });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.get('/api/betting-links/ad-slots', async (c) => {
    const platform = c.get('platform');
    try {
      requireBettingLinks(platform);
      return c.json({ ad_slots: await listAdSlots(platform) });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.post('/api/betting-links', async (c) => {
    const platform = c.get('platform');
    const body = await c.req.json().catch(() => null);
    try {
      requireBettingLinks(platform);
      const input = parseBettingLinkCreate(body, platform);
      const link = await createBettingLink(platform, input);
      const rebuild = await rebuildReply(platform.id);
      log.info('betting link added', {
        platform_id: platform.id,
        slug: link.slug,
        edition_id: link.edition_id,
        dispatched: rebuild.dispatched,
      });
      return c.json({ betting_link: link, rebuild }, 201);
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.put('/api/betting-links/:slug', async (c) => {
    const platform = c.get('platform');
    const slug = c.req.param('slug');
    const body = await c.req.json().catch(() => null);
    try {
      requireBettingLinks(platform);
      const fields = parseBettingLinkUpdate(body, platform);
      const link = await updateBettingLink(platform, slug, fields);
      if (!link) return notFound(c, 'betting link', 'slug');
      const rebuild = await rebuildReply(platform.id);
      log.info('betting link updated', {
        platform_id: platform.id,
        slug,
        edition_id: link.edition_id,
        dispatched: rebuild.dispatched,
      });
      return c.json({ betting_link: link, rebuild });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.delete('/api/betting-links/:slug', async (c) => {
    const platform = c.get('platform');
    const slug = c.req.param('slug');
    try {
      requireBettingLinks(platform);
      const removed = await removeBettingLink(platform.id, slug);
      if (!removed) return notFound(c, 'betting link', 'slug');
      const rebuild = await rebuildReply(platform.id);
      log.info('betting link removed', { platform_id: platform.id, slug, dispatched: rebuild.dispatched });
      return c.json({ betting_link: removed, rebuild });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  // ── Advertising (each site's contact email and open offer spaces) ────────
  app.get('/api/advertising', async (c) => {
    return c.json({ advertising: await getAdvertising(c.get('platform').id) });
  });

  app.put('/api/advertising', async (c) => {
    const platformId = c.get('platform').id;
    const body = await c.req.json().catch(() => null);
    try {
      const advertising = await saveAdvertising(platformId, parseAdvertisingUpdate(body));
      const rebuild = await rebuildReply(platformId);
      log.info('advertising settings saved', {
        platform_id: platformId,
        open_spaces: advertising.open_spaces,
        dispatched: rebuild.dispatched,
      });
      return c.json({ advertising, rebuild });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  // ── Deals (the deals a site finds and checks on its own) ─────────────────
  app.get('/api/deals', async (c) => {
    const platform = c.get('platform');
    try {
      requireDeals(platform);
      const parsed = dealsListQuerySchema.safeParse(c.req.query());
      if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
      const list = await listDeals(platform.id, { limit: parsed.data.limit });
      return c.json({ deals: list.deals, has_more: list.has_more });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.get('/api/deals/settings', async (c) => {
    const platform = c.get('platform');
    try {
      requireDeals(platform);
      return c.json({ deals_settings: dealsSettingsReply(await dealsSettings(platform)) });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.put('/api/deals/settings', async (c) => {
    const platform = c.get('platform');
    const body = await c.req.json().catch(() => null);
    try {
      requireDeals(platform);
      const parsed = dealsSettingsUpdateSchema.safeParse(body);
      if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
      const settings = dealsSettingsReply(await saveDealsSettings(platform, parsed.data));
      log.info('deals settings saved', { platform_id: platform.id, ...settings });
      return c.json({ deals_settings: settings });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  // The site drops the deal once it rebuilds; a failed rebuild request is
  // reported, never a failed take-down.
  app.post('/api/deals/:id/take-down', async (c) => {
    const platform = c.get('platform');
    const id = c.req.param('id');
    try {
      requireDeals(platform);
      if (!(await dealBelongs(platform.id, id))) return notFound(c, 'deal');
      const deal = await takeDownDeal(platform.id, id, 'operator');
      if (!deal) return notFound(c, 'deal');
      const rebuild = await rebuildReply(platform.id);
      log.info('deal taken down', {
        platform_id: platform.id,
        deal_id: deal.id,
        slug: deal.slug,
        dispatched: rebuild.dispatched,
      });
      return c.json({ deal, rebuild });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  // ── Distribution (social channels + the post queue) ──────────────────────
  // Read-only, and deliberately shaped around the two questions an operator
  // has: can each channel still post (token staleness, computed in
  // distribution/channels.ts so the worker and this panel cannot disagree),
  // and what is the queue doing. No token value is reachable from here - a
  // connection reports the *name* of the secret it reads, never the secret.
  app.get('/api/distribution', async (c) => {
    const platformId = c.get('platform').id;
    const limit = Number(c.req.query('limit'));
    const [channels, counts, items, placements] = await Promise.all([
      channelViews(platformId),
      queueCounts(platformId),
      recentItems(platformId, Number.isFinite(limit) && limit > 0 ? Math.min(limit, 200) : 50),
      placementPerformance(platformId),
    ]);
    return c.json({
      channels,
      providers: registeredProviders(),
      // What the Connect drawer offers: every network with an adapter, and the
      // secret name a pasted token is stored under unless the operator names one.
      connectable: registeredProviders().map((provider) => ({
        provider,
        defaultTokenRef: getProvider(provider)?.defaultTokenRef ?? `${provider}-token`,
      })),
      counts,
      items,
      // What each placement actually earned, from this site's own posts -
      // the evidence the first_comment default is meant to be revisited on.
      placements,
    });
  });

  // What, when and how this site posts to its channels.
  app.get('/api/distribution/social-posting', async (c) => {
    const platform = c.get('platform');
    const setting = await socialPostingFor(platform);
    return c.json({ social_posting: setting, choices: socialPostingChoices(platform, setting) });
  });

  app.put('/api/distribution/social-posting', async (c) => {
    const platform = c.get('platform');
    const body = await c.req.json().catch(() => null);
    try {
      const setting = await saveSocialPosting(platform.id, parseSocialPostingUpdate(body, platform));
      log.info('social posting saved', {
        platform_id: platform.id,
        post_types: setting.post_types.length,
        categories: setting.categories.length,
        time_zone: setting.time_zone,
        start_hour: setting.start_hour,
        end_hour: setting.end_hour,
        daily_limit: setting.daily_limit,
        min_gap_minutes: setting.min_gap_minutes,
        hashtags: setting.hashtags.length,
        hashtag_networks: setting.hashtag_networks.join(','),
      });
      return c.json({ social_posting: setting, choices: socialPostingChoices(platform, setting) });
    } catch (err) {
      if (err instanceof SocialPostingError) {
        log.info('social posting not saved', { platform_id: platform.id, reason: err.message });
      }
      return domainRefusal(c, err);
    }
  });

  // One channel's queue, filtered the way the panel's chips are.
  app.get('/api/distribution/channels/:id/queue', async (c) => {
    const id = c.req.param('id');
    if (!(await channelBelongs(c.get('platform').id, id))) {
      return c.json({ error: 'no channel with that id' }, 404);
    }
    const status = c.req.query('status') ?? 'all';
    if (!isQueueFilter(status)) {
      return c.json({ error: 'status must be all | pending | held | failed | posted' }, 400);
    }
    const limit = Number(c.req.query('limit'));
    const items = await channelQueue(
      id,
      status,
      Number.isFinite(limit) && limit > 0 ? Math.min(limit, 200) : 100,
    );
    return c.json({ items });
  });

  // Connect a channel from a pasted token (or a secret the deployment mounts).
  // The answer is the channel as the list renders it - presence of the
  // credential, never the credential.
  //
  // The channel belongs to the platform that connected it. An account another
  // platform already posts through is refused, leaving that platform's row,
  // credential and queue as they were.
  app.post('/api/distribution/channels', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      return c.json({ channel: await connectChannel(c.get('platform').id, body) }, 201);
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.put('/api/distribution/channels/:id/credential', async (c) => {
    const id = c.req.param('id');
    if (!(await channelBelongs(c.get('platform').id, id))) {
      return c.json({ error: 'no channel with that id' }, 404);
    }
    const body = (await c.req.json().catch(() => ({}))) as { token?: unknown };
    try {
      return c.json({ channel: await replaceCredential(id, body.token) });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.delete('/api/distribution/channels/:id', async (c) => {
    const id = c.req.param('id');
    if (!(await channelBelongs(c.get('platform').id, id))) {
      return c.json({ error: 'no channel with that id' }, 404);
    }
    try {
      return c.json({ ok: true, ...(await disconnectChannel(id)) });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.get('/api/distribution/items/:id', async (c) => {
    const id = c.req.param('id');
    const detail = (await queueItemBelongs(c.get('platform').id, id))
      ? await queueItemDetail(id)
      : null;
    if (!detail) return c.json({ error: 'no queue item with that id' }, 404);
    return c.json(detail);
  });

  app.post('/api/distribution/items/:id/retry', async (c) => {
    const id = c.req.param('id');
    return singleRecovery(c, id, retryFailedItems, 'failed');
  });

  app.post('/api/distribution/items/:id/release', async (c) => {
    const id = c.req.param('id');
    return singleRecovery(c, id, releaseHeldItems, 'held');
  });

  // The bulk bar: retry every failed item, or release every held one, among
  // the ids the operator selected. An id in the wrong state is skipped and
  // reported rather than failing the whole batch.
  app.post('/api/distribution/items/bulk', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { action?: unknown; ids?: unknown };
    if (body.action !== 'retry' && body.action !== 'release') {
      return c.json({ error: 'action must be retry | release' }, 400);
    }
    if (
      !Array.isArray(body.ids) ||
      body.ids.length === 0 ||
      body.ids.length > 200 ||
      !body.ids.every((id) => typeof id === 'string')
    ) {
      return c.json({ error: 'ids must be a list of 1-200 queue item ids' }, 400);
    }
    const ids = body.ids as string[];
    // Another platform's item is skipped exactly like one in the wrong state.
    const own = await platformQueueItemIds(c.get('platform').id, ids);
    const recover = body.action === 'retry' ? retryFailedItems : releaseHeldItems;
    const outcome = await recover(ids.filter((id) => own.has(id)));
    const updated = new Set(outcome.updated);
    return c.json({
      ok: true,
      action: body.action,
      updated: outcome.updated,
      skipped: ids.filter((id) => !updated.has(id)),
    });
  });

  app.put('/api/distribution/items/:id/placement', async (c) => {
    const id = c.req.param('id');
    if (!(await queueItemBelongs(c.get('platform').id, id))) {
      return c.json({ error: 'no queue item with that id' }, 404);
    }
    const body = (await c.req.json().catch(() => ({}))) as { placement?: unknown };
    if (!isLinkPlacement(body.placement)) {
      return c.json({ error: 'placement must be first_comment | in_body' }, 400);
    }
    try {
      return c.json({ ok: true, item: await overridePlacement(id, body.placement) });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  // ── Meta sign-in: connect channels without pasting a token ───────────────
  // The panel names its own origin, because the redirect address Meta sends
  // the operator back to is on it. Nothing here replies with the app secret,
  // the code or any token: candidates carry names and ids only.
  app.get('/api/distribution/meta', (c) => {
    const parsed = metaSignInQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    return c.json({ meta_sign_in: metaSignInStatus(parsed.data.origin, options.metaSignIn) });
  });

  app.post('/api/distribution/meta/sign-ins', async (c) => {
    const parsed = startSignInSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    try {
      return c.json({ sign_in: await startSignIn(c.get('platform').id, parsed.data, options.metaSignIn) }, 201);
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.post('/api/distribution/meta/sign-ins/exchange', async (c) => {
    const parsed = exchangeSignInSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    try {
      return c.json({ sign_in: await exchangeSignIn(c.get('platform').id, parsed.data, options.metaSignIn) });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  app.post('/api/distribution/meta/sign-ins/:id/connect', async (c) => {
    const parsed = connectSignInSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    try {
      return c.json({ sign_in: await connectSignIn(c.get('platform').id, c.req.param('id'), parsed.data) });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  // ── Sessions & usage ─────────────────────────────────────────────────────
  app.get('/api/sessions', async (c) => {
    const parsed = sessionsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    const platformId = c.get('platform').id;
    const [list, agents] = await Promise.all([listSessions(platformId, parsed.data), sessionAgents(platformId)]);
    return c.json({ sessions: list.sessions, budgets: budgets(), agents, has_more: list.has_more });
  });

  app.get('/api/usage', async (c) => {
    const scope = [c.get('platform').id];
    const [byAgent, byModel, daily] = await Promise.all([
      q(
        `SELECT agent, count(*) runs, COALESCE(sum(tokens_input), 0) tokens_input,
                COALESCE(sum(tokens_output), 0) tokens_output, COALESCE(sum(cost_usd), 0) cost_usd
         FROM agent_sessions WHERE platform_id = $1 GROUP BY agent ORDER BY cost_usd DESC`,
        scope,
      ),
      q(
        `SELECT COALESCE(model, 'unknown') model, count(*) runs,
                COALESCE(sum(tokens_input), 0) tokens_input,
                COALESCE(sum(tokens_output), 0) tokens_output, COALESCE(sum(cost_usd), 0) cost_usd
         FROM agent_sessions WHERE platform_id = $1 GROUP BY model ORDER BY cost_usd DESC`,
        scope,
      ),
      q(
        `SELECT date_trunc('day', started_at)::date AS day, count(*) runs,
                COALESCE(sum(cost_usd), 0) cost_usd
         FROM agent_sessions
         WHERE platform_id = $1 AND started_at > now() - interval '30 days'
         GROUP BY day ORDER BY day DESC`,
        scope,
      ),
    ]);
    return c.json({ byAgent, byModel, daily });
  });

  // ── Settings ─────────────────────────────────────────────────────────────
  // `engines` and `llm_credentials` are derived, not stored: whether each
  // engine actually has a credential and where it came from, and the same for
  // each credential (never the value). The panel needs them to warn that the
  // selected engine cannot run — the failure that used to show up only as an
  // unexplained gemini-2.5-flash in the Sessions table. A PUT that names a
  // credential under `llm` saves it (an empty string clears it for every
  // platform); one that leaves it out keeps it.
  app.get('/api/settings', async (c) => c.json(await settingsReply(c.get('platform').id)));

  app.put('/api/settings', async (c) => {
    const platformId = c.get('platform').id;
    const body = (await c.req.json()) as Record<string, unknown>;
    const placementKeys = await placementSettingKeys(platformId);
    const refuse = (setting: string, error: string) => {
      log.info('settings refused', { platform_id: platformId, setting, outcome: 'refused', status: 400 });
      return c.json({ error }, 400);
    };
    // Checked before anything is written, so a bad placement cannot land half
    // a save.
    for (const key of placementKeys) {
      if (key in body && !isLinkPlacement(body[key])) return refuse(key, `${key} must be first_comment | in_body`);
    }
    let llm: LlmSettings | undefined;
    if (LLM_SETTING in body) {
      const parsed = llmSettingsSchema.safeParse(body[LLM_SETTING]);
      if (!parsed.success) {
        const [issue] = parsed.error.issues;
        return refuse(LLM_SETTING, `${[LLM_SETTING, ...issue.path].join('.')}: ${issue.message}`);
      }
      llm = parsed.data;
    }
    for (const [key, schema] of CHECKED_SETTINGS) {
      if (!(key in body)) continue;
      const parsed = schema.safeParse(body[key]);
      if (!parsed.success) return refuse(key, describeIssue(key, parsed.error.issues[0]));
    }
    if (PUBLISH_MODE_SETTING in body && !isPublishMode(body[PUBLISH_MODE_SETTING])) {
      return refuse(PUBLISH_MODE_SETTING, `publish_mode must be ${PUBLISH_MODES.join(' | ')}`);
    }
    const allowed = [
      ...CHECKED_SETTINGS.map(([key]) => key),
      PUBLISH_MODE_SETTING,
      ...placementKeys,
    ];
    const dailyWasOn = await dailyPublishingOn(platformId);
    for (const key of allowed) {
      if (key in body) await setSetting(platformId, key, body[key]);
    }
    if (llm) await saveLlmSettings(platformId, llm);
    clearSettingsCaches();
    log.info('settings saved', { platform_id: platformId });
    if (!dailyWasOn && (await dailyPublishingOn(platformId))) {
      trackEvent(await dailyAutoTopicEnabledEvent(platformId));
    }
    // Same shape as the GET: saving a token must refresh the readiness the
    // panel just warned about, without a reload.
    return c.json(await settingsReply(platformId));
  });

  // "Check usage now": one usage probe for the Claude subscription token,
  // whatever the last reading says, and the reading it brought back. A check
  // can end a hold the reading no longer supports, or start one. 409 when
  // this platform's Claude runs are not on the token: there is nothing to
  // read, and an API key is never probed.
  app.post('/api/settings/claude-usage/check', async (c) => {
    const usage = await checkClaudeUsageNow(c.get('platform').id);
    if (!usage) {
      return c.json(
        { error: 'Claude does not sign in with a subscription token here, so there is no usage to check' },
        409,
      );
    }
    return c.json({ claude_usage: usage });
  });

  // ── Claude token pool ────────────────────────────────────────────────────
  // The pool's tokens are shared by every site; the rotation switch is this
  // site's own. Every reply is the pool as this site's Settings shows it, and
  // none carries any part of a token: a value goes in through Add or Replace
  // and only ever comes back out of Vault for the run that signs in with it.
  const poolDeps = options.claudePool ?? {};
  const poolReply = async (c: Context<ApiEnv>, status: 200 | 201 = 200) =>
    c.json({ claude_pool: await poolPanelView(c.get('platform').id, poolDeps) }, status);
  // A refused change leaves its one outcome line too, naming the entry, never the value.
  const poolRefusal = (c: Context<ApiEnv>, err: unknown, change: string, id: string | null): Response => {
    if (!(err instanceof PoolTokenError)) return domainRefusal(c, err);
    log.info('claude pool change refused', { change, pool_token_id: id, code: err.code });
    return err.code === 'not_found' ? notFound(c, 'pool token') : domainRefusal(c, err);
  };

  app.get('/api/settings/claude-pool', (c) => poolReply(c));

  // The switch saves an explicit value for this site only; with none saved
  // the site rotates. The next job reads it.
  app.put('/api/settings/claude-pool/rotation', async (c) => {
    const parsed = poolRotationSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    await setRotation(c.get('platform').id, parsed.data.rotation, poolDeps);
    return poolReply(c);
  });

  app.post('/api/settings/claude-pool/tokens', async (c) => {
    const parsed = addPoolTokenSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    try {
      await addPoolToken(parsed.data, poolDeps);
    } catch (err) {
      return poolRefusal(c, err, 'add', null);
    }
    return poolReply(c, 201);
  });

  app.put('/api/settings/claude-pool/tokens/:id', async (c) => {
    const id = c.req.param('id');
    const parsed = replacePoolTokenSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    try {
      await replacePoolToken({ id, token: parsed.data.token }, poolDeps);
    } catch (err) {
      return poolRefusal(c, err, 'replace', id);
    }
    return poolReply(c);
  });

  app.put('/api/settings/claude-pool/tokens/:id/enabled', async (c) => {
    const id = c.req.param('id');
    const parsed = poolTokenEnabledSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    try {
      await setPoolTokenEnabled({ id, enabled: parsed.data.enabled }, poolDeps);
    } catch (err) {
      return poolRefusal(c, err, 'switch', id);
    }
    return poolReply(c);
  });

  app.delete('/api/settings/claude-pool/tokens/:id', async (c) => {
    const id = c.req.param('id');
    try {
      await removePoolToken({ id }, poolDeps);
    } catch (err) {
      return poolRefusal(c, err, 'remove', id);
    }
    return poolReply(c);
  });

  // "Check usage now" for one pool token: one probe, whatever its last reading says.
  app.post('/api/settings/claude-pool/tokens/:id/check', async (c) => {
    const id = c.req.param('id');
    try {
      await checkPoolToken(id, poolDeps);
    } catch (err) {
      return poolRefusal(c, err, 'check', id);
    }
    return poolReply(c);
  });

  // ── Platforms and their profiles ─────────────────────────────────────────
  // The switcher's list. Exempt from X-Platform: it is how the panel learns
  // which ids it may send.
  app.get('/api/platforms', async (c) => {
    const [platforms, distribution] = await Promise.all([
      listPlatforms(),
      q<{ platform_id: string; value: unknown }>(
        "SELECT platform_id, value FROM settings WHERE key = 'distribution_enabled'",
      ),
    ]);
    const distributionEnabled = new Set(
      distribution.filter((row) => row.value === true).map((row) => row.platform_id),
    );
    return c.json({
      platforms: platforms.map((platform) => platformSummary(platform, distributionEnabled)),
    });
  });

  app.get('/api/platform/profile', async (c) => {
    const platformId = c.get('platform').id;
    const current = await currentProfileVersion(platformId);
    if (!current) return c.json({ error: `no profile version is recorded for ${platformId}` }, 404);
    return c.json({ platform_id: platformId, ...current });
  });

  // Every save is a new version with its author and time; a save written
  // against a version someone else has since replaced is refused, not merged.
  app.put('/api/platform/profile', async (c) => {
    const platform = c.get('platform');
    const body = await c.req.json().catch(() => null);
    const parsed = parseProfileUpdate(body, platform);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const saved = await saveProfileVersion(platform.id, parsed.value);
      log.info('platform profile saved', { platform_id: platform.id, version: saved.version });
      return c.json({ platform_id: platform.id, ...saved });
    } catch (err) {
      if (err instanceof StaleProfileError) {
        return c.json({ error: err.message, current_version: err.currentVersion }, 409);
      }
      throw err;
    }
  });

  app.get('/api/platform/profile/versions', async (c) => {
    const versions = await listProfileVersions(c.get('platform').id);
    return c.json({ versions });
  });

  // The signature the panel passes to its analytics identify() call. Not
  // platform-scoped: the operator is the same person on every site.
  app.post(OPERATOR_SIGNATURE_PATH, async (c) => {
    const parsed = operatorSignatureRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: describeIssue('', parsed.error.issues[0]) }, 400);
    try {
      return c.json({ operator_signature: signOperator(parsed.data) });
    } catch (err) {
      return domainRefusal(c, err);
    }
  });

  // Without this, a GET no route answers falls through to the panel's page and
  // a 200 of HTML that the panel's res.json() cannot parse.
  app.all('/api/*', (c) => c.json({ error: UNKNOWN_API_ROUTE_ERROR }, 404));

  // ── Admin SPA (built apps/admin) ─────────────────────────────────────────
  const adminDist = options.adminDist ?? ADMIN_DIST;
  const staticRoot = relative(process.cwd(), adminDist) || '.';
  app.use('/assets/*', serveStatic({ root: staticRoot }));
  // The page carries this environment's analytics values, so no copy of it is
  // ever cached: a re-provisioned key or a new release reaches the next load.
  app.get('*', async (c) => {
    let html: string;
    try {
      html = await readFile(resolve(adminDist, 'index.html'), 'utf8');
    } catch {
      return c.text(
        'Admin UI not built yet. Run: pnpm --filter @hulaki/admin build (or use pnpm dev:admin for the dev server).',
        200,
      );
    }
    return c.html(injectPanelEnv(html, panelEnv()), 200, { 'Cache-Control': 'no-store' });
  });

  return app;
}

/** Serve the admin API and panel; resolves with the port once it listens. */
export function startServer(): Promise<number> {
  const app = createApp();
  return new Promise((resolve) => {
    serve({ fetch: app.fetch, port: config.port }, (info) => {
      log.info('admin API + panel listening', { url: `http://localhost:${info.port}` });
      resolve(info.port);
    });
  });
}
