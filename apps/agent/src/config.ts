import 'dotenv/config';
import { baseUrl } from './lib/baseUrl.js';

const configEnvKeys = new Set<string>();

/**
 * Every environment variable the agent reads as its own configuration. A
 * channel's secret name must never resolve to one of these - see
 * distribution/channels.ts.
 */
export const CONFIG_ENV_KEYS: ReadonlySet<string> = configEnvKeys;

function env(key: string, fallback = ''): string {
  configEnvKeys.add(key);
  // `||` not `??`: empty strings in .env must fall back too.
  return process.env[key] || fallback;
}

/**
 * A positive number from the environment, or the fallback. Anything else -
 * blank, a typo, a negative - falls back rather than propagating: these values
 * bound a safety guard, and a guard configured to zero is worse than no guard.
 */
function positiveNumber(key: string, fallback: number): number {
  const value = Number(env(key, String(fallback)));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * A non-negative whole number from the environment, or the fallback. Unlike
 * `positiveNumber`, zero is a value a deployment may legitimately mean.
 */
function wholeNumber(key: string, fallback: number): number {
  const value = Number(env(key, String(fallback)));
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

/** A whole number of at least 1 from the environment, or the fallback. */
function positiveWholeNumber(key: string, fallback: number): number {
  const value = Number(env(key, String(fallback)));
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * A share of something from the environment, as a fraction in (0, 1], or the
 * fallback. Written either way: 0.95 and 95 both mean 95%, as Anthropic's own
 * utilization headers can.
 */
function share(key: string, fallback: number): number {
  const value = Number(env(key, String(fallback)));
  if (!Number.isFinite(value) || value <= 0) return fallback;
  if (value <= 1) return value;
  return value <= 100 ? value / 100 : fallback;
}

/**
 * Wall-clock budget for one pipeline stage, as a deployment asks for it
 * (AGENT_RUN_TIMEOUT_SECONDS). Deliberately a deployment value rather than an
 * operator setting, and never the last word: the ceiling it cannot raise, the
 * per-stage overrides and the reasoning behind all three live together in
 * pipeline/budgets.ts.
 */
export const DEFAULT_STAGE_TIMEOUT_SECONDS = 3600;

export const config = {
  // No fallback on purpose: the docker-compose URL (port 5544 is a host-side
  // mapping that exists only on a laptop running `pnpm db:up`) is documentation
  // in .env.example, not a universal default. Empty means "let the `pg` driver
  // resolve PGHOST/PGPORT/... itself" - see db/pool.ts.
  databaseUrl: env('DATABASE_URL'),

  // Each open client holds one of the shared Supabase Session pooler's 15
  // slots. DATABASE_POOL_MAX overrides the figure Hera passes from
  // `databaseConnections` in .devteam/app.yml as DEVTEAM_DB_POOL_MAX.
  databasePoolMax: positiveNumber('DATABASE_POOL_MAX', positiveNumber('DEVTEAM_DB_POOL_MAX', 4)),

  // Google AI Studio key — bills the Google project it belongs to. Vertex ADC
  // (below) replaces the key entirely where a GCP service account is available.
  geminiApiKey: env('GEMINI_API_KEY'),
  geminiModelDefault: env('MODEL_DEFAULT', 'gemini-2.5-flash').replace(/^google\//, ''),
  vertex: {
    enabled: env('GOOGLE_GENAI_USE_VERTEXAI').toLowerCase() === 'true',
    project: env('GOOGLE_CLOUD_PROJECT'),
    location: env('GOOGLE_CLOUD_LOCATION', 'us-central1'),
  },

  // Claude subscription (the article-writing engine). The OAuth token comes
  // from `claude setup-token` and only works through the Claude Agent SDK/CLI.
  // Opus 5 is the default: every stage whose judgement reaches the published
  // piece runs on it, and on a subscription the marginal cost is zero.
  claude: {
    oauthToken: env('CLAUDE_CODE_OAUTH_TOKEN'),
    apiKey: env('ANTHROPIC_API_KEY'),
    modelDefault: env('CLAUDE_MODEL', 'claude-opus-5'),
    /**
     * The subscription token's usage hold (llm/claudeUsage.ts). Claude runs
     * wait for a window's reset once it is at its limit or at least this share
     * used, and a run checks the usage first when the last reading is older
     * than `usageFreshMinutes`. Neither applies to an API key.
     */
    usageHoldAt: share('CLAUDE_USAGE_HOLD_AT', 0.95),
    usageFreshMinutes: positiveNumber('CLAUDE_USAGE_FRESH_MINUTES', 5),
  },

  // OpenAI Codex, run through the Codex SDK. Either a ChatGPT subscription
  // login (the contents of the auth.json `codex login` writes) or an OpenAI
  // API key. Values pasted in admin Settings take precedence over these.
  codex: {
    authJson: env('CODEX_AUTH_JSON'),
    apiKey: env('OPENAI_API_KEY'),
    modelDefault: env('CODEX_MODEL', 'gpt-6.2-sol'),
  },

  /**
   * The agent's own SearXNG service, the search index every stage and Claude's
   * web_search tool read (tools/webSearch.ts) when WEB_ACCESS_URL is unset or
   * its service cannot answer. Without either every web and image search fails
   * closed and comes back empty.
   */
  searxngUrl: baseUrl(env('SEARXNG_URL')),

  webAccess: {
    url: baseUrl(env('WEB_ACCESS_URL')),
    token: env('WEB_ACCESS_TOKEN').trim(),
  },

  /**
   * Hero-image storage: the public bucket of the SleekDrops Supabase project.
   * Uploaded objects are served from
   * <url>/storage/v1/object/public/<bucket>/<object>. Without the URL and the
   * service-role key the image stage skips itself and articles keep the
   * generated cover fills.
   *
   * Which database a publish writes to is not here: it is each platform's own
   * publish target, read from the variables its profile names - see
   * platform/publishTarget.ts.
   */
  supabase: {
    url: baseUrl(env('SUPABASE_URL')),
    /**
     * The project's publishable (anon) key. Not a secret: the admin panel
     * signs operators in with it, and the agent sends it when it checks their
     * session (tools/supabaseAuth.ts). Without it, or the URL, admin sign-in is
     * not configured and every admin API route answers 503.
     */
    publishableKey: env('SUPABASE_PUBLISHABLE_KEY').trim(),
    // The service_role key, or a new-style sb_secret_… key. A credential.
    serviceRoleKey: env('SUPABASE_SERVICE_ROLE_KEY'),
    imagesBucket: env('SUPABASE_IMAGES_BUCKET', 'images'),
  },

  github: {
    token: env('GITHUB_TOKEN'),
  },

  /**
   * PeakOdds' old content database, copied once into the shared posts table at
   * boot (platform/peakodds/legacyPostImport.ts). Optional: blank means there
   * is nothing to import. A credential.
   */
  peakoddsLegacyContentDatabaseUrl: env('PEAKODDS_CONTENT_DATABASE_URL'),

  /** Social distribution. Each platform's site URL is part of its publish target. */
  distribution: {
    pollMs: positiveNumber('DISTRIBUTION_POLL_MS', 15_000),
    /**
     * How often posted items are checked for a due insights reading. Coarse on
     * purpose: the checkpoints themselves are hours apart, so this only bounds
     * how late a reading is taken, and every poll that finds nothing due is a
     * single indexed query.
     */
    insightsPollMs: positiveNumber('DISTRIBUTION_INSIGHTS_POLL_MS', 300_000),
  },

  /**
   * The Facebook Page adapter. No token here on purpose: the Page access token
   * is resolved by reference at post time (channel_connections.token_ref), so
   * it is a Secret Manager secret or a value pasted in admin Settings, never an
   * env var this file names.
   *
   * App credentials are optional and only sharpen two things: with them a
   * token's real expiry can be read (debug_token wants an app access token) and
   * a short-lived token can be exchanged for a long-lived one. Without them the
   * adapter posts identically - a Business Manager System User Page token, the
   * credential this is designed around, does not expire at all.
   */
  facebook: {
    graphVersion: env('FACEBOOK_GRAPH_VERSION', 'v21.0'),
    appId: env('FACEBOOK_APP_ID'),
    appSecret: env('FACEBOOK_APP_SECRET'),
    /**
     * Organic link posts Meta allows a non-subscribing Page per calendar month.
     * Roughly two at the time of writing, and a live test rather than a settled
     * policy - hence a knob. Zero is meaningful (never place a link in the
     * body), which is why this is not `positiveNumber`.
     */
    bodyLinkCap: wholeNumber('FACEBOOK_BODY_LINK_CAP', 2),
  },

  // Zero is valid: the operating system picks a free port.
  port: wholeNumber('PORT', 8787),
  workerConcurrency: positiveWholeNumber('WORKER_CONCURRENCY', 2),
  pollMs: positiveNumber('POLL_MS', 5000),
  /**
   * The Cloud Run revision this process belongs to, set by Cloud Run itself.
   * Part of the worker id, so a claim that lapsed names the deploy it was lost
   * on. Empty anywhere else.
   */
  revision: env('K_REVISION'),

  /**
   * Wall-clock budget for one stage run. Clamped to MAX_STAGE_TIMEOUT_SECONDS
   * where it is read (pipeline/budgets.ts) - this value is what the deployment
   * asked for, not necessarily what it gets.
   */
  agentRunTimeoutSeconds: positiveNumber(
    'AGENT_RUN_TIMEOUT_SECONDS',
    DEFAULT_STAGE_TIMEOUT_SECONDS,
  ),

  /**
   * How many worker polls between reaper sweeps. At the default poll of 5s
   * that is a sweep a minute: often enough that a wedged run is noticed while
   * the process is alive, rare enough that the sweep is not most of what the
   * worker does.
   */
  reaperEveryTicks: positiveNumber('REAPER_EVERY_TICKS', 12),

  /**
   * Hera Analytics for the agent's own export. Traces and logger lines are
   * exported (lib/telemetry.ts) with the write-only server key, and export is
   * off unless both the host and that key are set. The key is a credential
   * supplied at run time, never baked into an image; on Hera Cloud the
   * environment, release version and commit are set by Hera at run time.
   */
  telemetry: {
    analyticsHost: env('DEVTEAM_ANALYTICS_HOST').replace(/\/+$/, ''),
    serverKey: env('DEVTEAM_ANALYTICS_SERVER_KEY'),
    environment: env('DEVTEAM_ENVIRONMENT').trim() || 'local',
    releaseVersion: env('DEVTEAM_RELEASE_VERSION').trim(),
    commitSha: env('DEVTEAM_COMMIT_SHA').trim(),
  },

  /**
   * The admin panel's Hera values, handed to it at run time. The ingest key
   * ships in the browser, so it never authenticates the agent's own export.
   */
  adminPortal: {
    analyticsIngestKey: env('DEVTEAM_ANALYTICS_INGEST_KEY'),
    flagsHost: env('DEVTEAM_FLAGS_HOST').replace(/\/+$/, ''),
    /** Signs the operator's identity for the panel's feedback widget. */
    feedbackIdentitySecret: env('DEVTEAM_FEEDBACK_IDENTITY_SECRET'),
  },
};
