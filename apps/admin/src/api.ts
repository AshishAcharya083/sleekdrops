// Thin API client. Every request carries the operator's Supabase access token
// as a bearer, taken from auth.ts; the agent answers 401 once that sign-in has
// ended, which signs the panel out, and 403 for a Google account it will not
// let in. Both are told to the listeners onAuthRefused() registers.
//
// This is also the panel's single fetch chokepoint, so it is where the client
// trace id goes out as X-Devteam-Trace-Id, where the selected platform goes out
// as X-Platform (see platform.ts), where every request writes its one outcome
// line (see api-log.ts), where every failure is reported with a stack trace,
// and where that failure is classified (see api-error.ts) so a tab can tell a
// rejected token from a stopped server. The agent's log lines for the same
// request carry that id, so a client error in the Analytics tab leads straight
// to them.
import { SERVER_TRACE_HEADER, TRACE_HEADER, captureError, getTraceId, log } from './analytics';
import { apiBase } from './api-base';
import { ApiError, apiErrorFromResponse } from './api-error';
import { requestLogLine, type RequestLogLine, type RequestResult } from './api-log';
import { operatorSession } from './auth';
import { authRefusalForStatus, type AuthRefusal } from './sign-in';

// The stage order, the threshold scale, the operator copy and the attempt
// grouping live in stages.ts: pure, dependency-free and unit-tested in
// isolation, the same way scrub.ts is. Re-exported here so a page keeps one
// import point for everything it reads off the API.
export * from './stages';
import { fmtSeconds, type SessionStatus, type StageBudgets } from './stages';
// The same goes for the platform selection and the profile editor's shapes.
export * from './platform';
export * from './profile';
import { createPlatformSelection, platformHeaders, type PlatformListener } from './platform';
import type { DailyPlan } from './daily-plan';
import { DEALS_LIST_LIMIT, type DealStatus } from './deals';
import type { ImageModel } from './image-models';
import { PROFILE_AUTHOR_KEY } from './profile';

/** A markdown reference the operator supplied (uploaded file or pasted block). */
export interface ReferenceMaterial {
  name: string;
  content: string;
}

export interface Topic {
  id: string;
  title: string;
  category: string;
  post_type: string;
  angle: string | null;
  keywords: string[];
  why_trending: string | null;
  sources: string[];
  status: string;
  /** 'scout' (Topic Scout) | 'manual' (operator-authored). */
  source: string;
  instructions: string | null;
  research_notes: ReferenceMaterial[];
  /** Operator-dropped hero image, attached while briefing the piece. */
  hero_image_url: string | null;
  hero_alt: string | null;
  edition_id: string;
  /** Kick-off of the fixture the piece is about; null when it is not event-bound. */
  event_starts_at: string | null;
  created_at: string;
}

/** GET /api/topics: the selected platform's topics, newest first. */
export interface TopicList {
  topics: Topic[];
}

/** POST /api/topics/manual and the topic hero-image upload answer with the saved row. */
export interface TopicReply {
  topic: Topic;
}

export const TOPICS_PATH = '/api/topics';

/** POST `{ ids }` approves or rejects a batch of suggestions. */
export const TOPICS_APPROVE_PATH = `${TOPICS_PATH}/approve`;
export const TOPICS_REJECT_PATH = `${TOPICS_PATH}/reject`;

export const MANUAL_TOPIC_PATH = `${TOPICS_PATH}/manual`;

/** POST approves one topic, such as a manual draft, and starts its generation run. */
export const topicApprovePath = (id: string): string => `${TOPICS_PATH}/${encodeURIComponent(id)}/approve`;

/** POST uploads a topic's hero image; DELETE removes it. */
export const topicHeroImagePath = (id: string): string => `${TOPICS_PATH}/${encodeURIComponent(id)}/hero-image`;

/** Payload for POST /api/topics/manual (create when `id` absent, else edit). */
export interface ManualTopicPayload {
  id?: string;
  title: string;
  instructions: string;
  category: string;
  post_type: string;
  /** One of the selected platform's editions. */
  edition_id: string;
  /** ISO 8601 with offset; left out for a piece that is not event-bound. */
  event_starts_at?: string;
  /** The image file itself is uploaded separately; only its alt text is here. */
  hero_alt: string;
  references: ReferenceMaterial[];
}

/** Current topic-discovery queue depth, without exposing worker internals. */
export interface ScoutQueueStatus {
  queued: number;
  running: number;
}

/** POST queues a topic search. */
export const SCOUT_PATH = '/api/scout';

export const SCOUT_QUEUE_PATH = `${SCOUT_PATH}/queue`;

export interface ArticleSummary {
  id: string;
  title: string;
  slug: string | null;
  category: string;
  post_type: string;
  stage: string;
  status: string;
  revision_round: number;
  seo_score: string | null;
  hero_image_url: string | null;
  edition_id: string;
  event_starts_at: string | null;
  /** When the oldest price a preview quotes was observed. */
  odds_as_at: string | null;
  error: string | null;
  /**
   * How the last stage run failed: 'transient' (the pipeline retried it and
   * kept hitting a parse, timeout or transport fault), 'outage' (the web search
   * was down), 'content' (its evidence or its draft was turned down) or
   * 'genuine' (anything else that needs a person). Null on a card that has not
   * failed, and on one that failed before the taxonomy existed.
   */
  failure_class: string | null;
  /** Attempts the last stage run took, the successful one included. */
  stage_attempts: number;
  /** Times assembly has sent the article back to the edit stage. Absent from an older agent. */
  assembly_rewrite_round?: number;
  /** The first reason of a send-back assembly has not yet re-checked; null when none is pending. */
  assembly_send_back_reason?: string | null;
  /** Why the approver held the article; null when it did not. Absent from an older agent. */
  approval_reason?: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  /**
   * Everything below arrives from the retry engine and the stage-budget
   * reaper. Each one is optional on purpose: against an agent that has not
   * shipped them the field is absent and the panel hides the affordance
   * rather than inventing a value, the same way `Overview.failedSections`
   * and `SeoReviewDetail.dimensions` already degrade.
   */
  /** 1-based run attempt for the article as a whole. */
  attempt?: number;
  /** Earliest stage whose stored output is superseded by a retry. */
  stale_from_stage?: string | null;
  /** The draft changed after its last SEO review - publishing is blocked. */
  review_stale?: boolean;
  /** When the worker running this article's stage claimed it. */
  claimed_at?: string | null;
  heartbeat_at?: string | null;
  lease_expires_at?: string | null;
}

export interface Session {
  id: string;
  article_id: string | null;
  scout_run_id: string | null;
  agent: string;
  model: string | null;
  status: string;
  summary: string | null;
  error: string | null;
  tokens_input: number;
  tokens_output: number;
  /** A number from GET /api/sessions; a numeric string from the routes that read it uncast. */
  cost_usd: number | string;
  llm_calls: number;
  started_at: string;
  ended_at: string | null;
  article_title?: string | null;
  /** Stage this session ran. Null on scout runs and on pre-retry rows. */
  stage?: string | null;
  /** 1-based attempt of that stage. */
  attempt?: number;
  /** 'pipeline' (moves the article) or 'test' (isolated, writes nothing). */
  kind?: string;
}

export const SESSIONS_PATH = '/api/sessions';

/** A status the sessions list can be narrowed to: one of the agent's session statuses. */
export type SessionStatusFilter = SessionStatus;

/** What a sessions list is narrowed to; an absent value is not applied. */
export interface SessionsQuery {
  limit?: number;
  status?: SessionStatusFilter;
  agent?: string;
}

/** GET /api/sessions with `query` as its search, in the order limit, status, agent. */
export const sessionsPath = (query: SessionsQuery = {}): string => {
  const search = new URLSearchParams();
  if (query.limit !== undefined) search.set('limit', String(query.limit));
  if (query.status !== undefined) search.set('status', query.status);
  if (query.agent !== undefined) search.set('agent', query.agent);
  const text = search.toString();
  return text === '' ? SESSIONS_PATH : `${SESSIONS_PATH}?${text}`;
};

export interface SessionsReply {
  /** Newest first. */
  sessions: Session[];
  budgets: StageBudgets;
  /** Every agent that has run on this site, alphabetically, whatever the filters. */
  agents: string[];
  /** True only when more sessions match than the list carries. */
  has_more: boolean;
}

export interface Overview {
  topics: Array<{ status: string; n: string }>;
  articles: Array<{ stage: string; status: string; n: string }>;
  runningSessions: number;
  usage30d: { costUsd: number; tokensInput: number; tokensOutput: number; runs: number };
  recentSessions: Session[];
  publishMode: string;
  workerEnabled: boolean;
  /**
   * Sections whose query failed: the agent answers with the ones that worked
   * and names the rest here instead of collapsing the whole page to a 500.
   * Absent on an agent older than that change.
   */
  failedSections?: string[];
}

/**
 * GET /api/articles - the pipeline board, and the list the Overview's stuck
 * surface is derived from. The budgets ride along with it because the same
 * payload has to answer "how long was this stage allowed?".
 */
export interface ArticleList {
  articles: ArticleSummary[];
  budgets?: StageBudgets;
  /** This platform's max_assembly_rewrite_rounds. Absent from an older agent. */
  max_assembly_rewrite_rounds?: number;
  /** Where this platform stands with today's automated articles. Absent from an older agent. */
  daily_plan?: DailyPlan;
}

/** Keyword strategist output — mirrors KeywordPlan in the agent app. */
export interface KeywordPlan {
  primaryKeyword: string;
  rationale: string;
  intent: string;
  difficulty: string;
  zeroClickRisk: string;
  serpFeatures: string[];
  winningFormat: string;
  wordCountTarget: number;
  secondaryKeywords: string[];
  paaQuestions: string[];
  entities: string[];
  competitors: Array<{ url: string; format: string; angle: string; strength: string }>;
  contentGaps: string[];
  snippetTarget: { question: string; format: string; answer: string };
  titleOptions: string[];
  metaDescription: string;
  rejected: Array<{ keyword: string; reason: string }>;
}

/**
 * The angle stage's record - what the piece argues, decided before it was
 * outlined. Mirrors EditorialAngle in the agent app.
 */
export interface EditorialAngle {
  thesis: string;
  reader: string;
  defensible: boolean;
  contrarianTake: string;
  weakness: string;
  informationGain: Array<{ claim: string; absentFrom: string; evidence: string }>;
  shape: string;
  shapeRationale: string;
  /** The beat voice the piece is written in - the byline itself is the team. */
  byline: string;
  bylineRationale: string;
}

/**
 * The structure library shape a piece was outlined to - which sections it
 * carries, in what order, under what names, and how many extractable passages
 * it spends. Mirrors ArticleShape in the agent app. Null on articles outlined
 * before the library existed.
 */
export interface StructureShape {
  id: string;
  name: string;
  openingStyle: string;
  passageBudget: { passages: number; words: { min: number; max: number } };
  faq: 'required' | 'optional' | 'omit';
  sections: Array<{
    kind: string;
    label: string;
    required: boolean;
    slot: string;
    purpose: string;
    carriesAnswer: boolean;
    repeats?: boolean;
  }>;
  /** Which record decided it: the angle, the SERP read, or the fallback. */
  selectedBy?: string;
}

export interface SeoReviewDetail {
  score: number;
  pass: boolean;
  issues: Array<{ severity: string; issue: string; fix: string }>;
  summary: string;
  /**
   * Per-axis scores. Absent on reviews written before dimensional scoring, and
   * carrying the pre-rebuild axes (seo, geo, voice, eeat, links) on reviews
   * written before the reviewer graded against competitors. Kept as an open
   * record so the panel renders whichever axes a review actually has.
   */
  dimensions?: Record<string, number>;
  /** Deterministic anti-slop scan that ran before the model saw the draft. */
  slop?: { score: number; words: number; findings: number };
  /** What the piece adds over the top results the keyword stage captured. */
  competitorDelta?: {
    comparedWith: string[];
    additions: Array<{ claim: string; absentFrom: string; evidence: string }>;
    duplicated: string[];
    verdict: string;
    notes: string;
  };
  /** Specifics checked against the dossier, and how many it did not carry. */
  claimAudit?: { checked: number; unsupported: number };
}

/**
 * The approver's decision on a finished article, with every change it made to
 * the page. Mirrors ArticleApproval in the agent app.
 */
export interface ArticleApproval {
  decision: 'approved' | 'held';
  /** Why, in a line. */
  summary: string;
  /** The points a person has to settle; empty when it was approved, or when the summary already says all there is. */
  reasons: string[];
  /** `after` is empty where the words were cut. */
  edits: Array<{ field: 'title' | 'dek' | 'body' | 'graphic'; before: string; after: string }>;
  decidedAt: string;
}

/**
 * The research stage's deterministic verdict, as the pipeline stamped it onto
 * the dossier. The panel shows this because "research failed" on its own sends
 * an operator back to re-run the same stage; the shortfall says which stratum
 * was thin and where that evidence is actually gathered.
 */
export interface EvidenceSufficiency {
  pass: boolean;
  postType: string;
  counts: Record<string, number>;
  shortfalls: Array<{ stratum: string; label: string; have: number; need: number; fix: string }>;
  message: string;
  checkedAt: string;
}

/** Only the part of the dossier the panel renders. */
export interface ResearchDetail {
  /** Absent on dossiers written before the evidence gate existed. */
  sufficiency?: EvidenceSufficiency;
}

export interface ArticleDetail {
  article: ArticleSummary & {
    hero_alt: string | null;
    research: ResearchDetail | null;
    keyword_plan: KeywordPlan | null;
    editorial_angle: EditorialAngle | null;
    structure_shape: StructureShape | null;
    outline: unknown;
    draft_md: string | null;
    seo_review: SeoReviewDetail | null;
    /** Null until the approver has decided; absent from an older agent. */
    approval?: ArticleApproval | null;
    frontmatter: Record<string, unknown> | null;
    affiliate_links: Array<{ slug: string; default_url: string; note?: string }> | null;
  };
  sessions: Session[];
  /** Stage budgets as the agent has them configured. Read-only, never posted. */
  budgets?: StageBudgets;
  /**
   * The stages the agent itself reports as superseded by a retry. Its answer
   * is the one the retry guards and the publisher are written against, so the
   * panel renders it rather than its own derivation wherever it is sent.
   */
  outOfDateStages?: string[];
  /**
   * The staleness verdict alongside `article.review_stale`, and the agent's
   * own wording for it - the sentence its 409 would carry, so the disabled
   * control and the refusal cannot say two different things.
   */
  reviewStale?: boolean;
  reviewStaleReason?: string | null;
}

/**
 * One product's attached offer. A launch-window SKU is in no affiliate feed
 * and cannot be read through Amazon's Product Advertising API, so this record
 * is where its destination and its price come from until one appears. Mirrors
 * ProductOffer in the agent app.
 */
export interface ProductOffer {
  id: string;
  go_slug: string;
  product_name: string;
  url: string;
  price: string | null;
  currency: string;
  price_observed_on: string | null;
  preorder: boolean;
  release_date: string | null;
  merchant: string | null;
  source: 'editor' | 'feed' | 'api';
  entered_by: string | null;
  created_at: string;
  updated_at: string;
}

/** One version of an offer as it was saved — the history a feed cannot erase. */
export interface ProductOfferRevision {
  id: string;
  go_slug: string;
  url: string;
  price: string | null;
  currency: string;
  price_observed_on: string | null;
  preorder: boolean;
  release_date: string | null;
  merchant: string | null;
  source: 'editor' | 'feed' | 'api';
  entered_by: string | null;
  saved_at: string;
}

/** The four-colour provenance vocabulary: violet, indigo, amber, red. */
export type OfferProvenance = 'editor' | 'resolved' | 'healed' | 'none';

export interface OfferCoverageRow {
  goSlug: string;
  productName: string;
  provenance: OfferProvenance;
  label: string;
  destination: string | null;
  destinationNote: string | null;
  price: string | null;
  asAt: string | null;
  stale: boolean;
  preorder: boolean;
  releaseDate: string | null;
  inBody: boolean;
  /** Saved, but the assembled page still carries the old destination or stamp. */
  pending: boolean;
  offer: ProductOffer | null;
}

/** GET /api/articles/:id/offers — what all three offer screens render. */
export interface OfferCoverageResponse {
  article: { id: string; title: string; slug: string | null; stage: string; status: string };
  coverage: {
    rows: OfferCoverageRow[];
    counts: Record<OfferProvenance, number>;
    covered: number;
    total: number;
  };
  /** Every saved version, keyed by /go/ slug, newest first. */
  history: Record<string, ProductOfferRevision[]>;
  today: string;
}

export interface PublishedPost {
  slug: string;
  status: string;
  title: string;
  category: string;
  post_type: string;
  author: string;
  pub_date: string;
  updated_at: string;
  /** Read out of the live post's frontmatter — null when it has no hero. */
  hero_image: string | null;
  hero_alt: string | null;
  edition_id: string;
  event_starts_at: string | null;
}

/** GET /api/published */
export interface PublishedList {
  posts: PublishedPost[];
}

/** DELETE /api/published/:slug - the post's orphaned affiliate links go with it. */
export interface PublishedDeleteReply extends RebuildResult {
  removedLinks: string[];
}

export const PUBLISHED_PATH = '/api/published';

export const publishedPostPath = (slug: string): string => `${PUBLISHED_PATH}/${encodeURIComponent(slug)}`;

/** POST uploads or re-labels a live post's hero; DELETE removes it. */
export const publishedHeroPath = (slug: string): string => `${publishedPostPath(slug)}/hero-image`;

/** A betting site's hand-managed /go/ link, as the betting-links routes return it. */
export interface BettingLink {
  slug: string;
  /** The betting app's display name. */
  partner_name: string;
  default_url: string;
  /** Null only on a row edited outside the panel to serve every edition. */
  edition_id: string | null;
  /** The offer line, or null for a link with no offer. */
  offer_title: string | null;
  promo_code: string | null;
  /** The T&Cs line every offer carries. */
  terms: string | null;
  /** The offer spaces it shows in, in OFFER_PLACEMENTS order; empty for a link used only in articles. */
  placements: OfferPlacement[];
  /** The offer's last day, inclusive, as 'YYYY-MM-DD' in the link's edition; null when it never ends. */
  ends_on: string | null;
  created_at: string;
  updated_at: string;
}

/** A betting site's offer spaces: Home offers board, Match preview rail, End of guides. Mirrors apps/agent/src/db/bettingLinks.ts (OfferPlacement). */
export type OfferPlacement = 'home' | 'preview_rail' | 'guide_end';

/**
 * POST body; a PUT sends the same fields without the slug, which never changes.
 * A null offer field, or no placements, clears it.
 */
export interface BettingLinkPayload {
  slug: string;
  partner_name: string;
  default_url: string;
  edition_id: string;
  offer_title: string | null;
  promo_code: string | null;
  terms: string | null;
  ends_on: string | null;
  placements: OfferPlacement[];
}

/** GET /api/betting-links */
export interface BettingLinkList {
  betting_links: BettingLink[];
}

/** POST /api/betting-links and PUT /api/betting-links/:slug */
export interface BettingLinkReply {
  betting_link: BettingLink;
}

export const BETTING_LINKS_PATH = '/api/betting-links';

export const bettingLinkPath = (slug: string): string => `${BETTING_LINKS_PATH}/${encodeURIComponent(slug)}`;

/** GET: how full each offer space of each edition is today. */
export const AD_SLOTS_PATH = '/api/betting-links/ad-slots';

/** One offer space of one edition, as apps/agent/src/db/adSlots.ts (AdSlot) replies it. */
export interface AdSlot {
  placement: OfferPlacement;
  edition_id: string;
  capacity: number;
  /** Places taken: the live links, up to the capacity. */
  filled: number;
  /** Live links the space has no room for. */
  waiting: number;
  /** The partners showing, in the order the space shows them. */
  partners: string[];
}

/** GET /api/betting-links/ad-slots: one entry per edition and space, in edition then space order. */
export interface AdSlotList {
  ad_slots: AdSlot[];
}

/** One of the selected site's deals with its price proof, as GET /api/deals replies it. */
export interface Deal {
  id: string;
  slug: string;
  title: string;
  retailer: string;
  /** The retailer's own product page. */
  product_url: string;
  /** AUD cents. */
  price_now_cents: number;
  /** A was-price the agent's own price checks back; null when none is shown. */
  was_price_cents: number | null;
  /** When the backed was-price held, as ISO instants. */
  was_price_from: string | null;
  was_price_to: string | null;
  price_checked_at: string;
  /** When the deal ends, as an ISO instant; null when it runs until taken down or ended. */
  expires_at: string | null;
  status: DealStatus;
  /** Who or what took the deal down; null unless it is taken down. */
  taken_down_reason: string | null;
  /** Whether the site shows it: live, not past its end and checked in the last 24 hours. */
  is_live: boolean;
}

/** GET /api/deals: newest first, at most the limit asked for. */
export interface DealList {
  deals: Deal[];
  has_more: boolean;
}

/** The site rebuild a write asked for. A failed request never fails the write it follows. */
export interface RebuildReport {
  dispatched: boolean;
  dispatch_error: string | null;
}

/** POST /api/deals/:id/take-down */
export interface DealTakeDownReply {
  deal: Omit<Deal, 'is_live'>;
  rebuild: RebuildReport;
}

/** The selected site's automatic deals switch and daily target. */
export interface DealsSettings {
  enabled: boolean;
  daily_target: number;
}

/** GET and PUT /api/deals/settings; a PUT may send either field alone. */
export interface DealsSettingsReply {
  deals_settings: DealsSettings;
}

export const DEALS_PATH = '/api/deals';

/** GET: the selected site's deals, newest first. */
export const DEALS_LIST_PATH = `${DEALS_PATH}?limit=${DEALS_LIST_LIMIT}`;

/** GET and PUT: the automatic deals switch and daily target. */
export const DEALS_SETTINGS_PATH = `${DEALS_PATH}/settings`;

/** POST takes one deal off the site. */
export const dealTakeDownPath = (id: string): string => `${DEALS_PATH}/${encodeURIComponent(id)}/take-down`;

/** What the hero routes report back about the site rebuild they asked for. */
export interface RebuildResult {
  dispatched: boolean;
  dispatchError?: string | null;
}

/** Where an engine or a credential gets its value from. Never the value itself. */
export type CredentialSource =
  | 'admin-settings'
  | 'token-pool'
  | 'env-oauth-token'
  | 'env-api-key'
  | 'env-auth-file'
  | 'vertex-adc'
  | null;

/** The engines every article stage can run on. */
export type ProseEngine = 'claude' | 'codex' | 'gemini';

/** How Claude or Codex signs in: a subscription (token or login) or an API key billed per token. */
export type AuthMode = 'subscription' | 'api_key';

/** Whether an engine can actually run, and where its credential came from. */
export interface EngineReadiness {
  configured: boolean;
  source: CredentialSource;
  /** Which kind of credential Claude or Codex signs in with, when one is set. */
  auth?: AuthMode;
}

/**
 * The engine credentials every site shares. Write-only: a save may send a
 * new value or an empty string to clear one, and the API never sends a value
 * back - only `llm_credentials`, which says whether each one is set.
 */
export type LlmCredentialKey =
  | 'gemini_api_key'
  | 'claude_token'
  | 'anthropic_api_key'
  | 'codex_auth'
  | 'openai_api_key';

/** Whether a credential is set, and where from. */
export interface CredentialStatus {
  set: boolean;
  source: CredentialSource;
}

/** A site's own engine choices. */
export interface LlmSettings {
  gemini_model?: string;
  image_model?: ImageModel;
  claude_model?: string;
  claude_auth?: AuthMode;
  codex_model?: string;
  codex_auth_mode?: AuthMode;
  prose_engine?: ProseEngine;
}

/** One window of the Claude subscription's allowance, as Anthropic last reported it. */
export interface ClaudeUsageWindow {
  /** Share of the window used, 0-1. */
  utilization: number | null;
  /** allowed, allowed_warning or rejected. */
  status: string | null;
  resets_at: string | null;
}

/**
 * The Claude subscription token's last usage reading and its hold, the same
 * reading Hera takes. Never any part of the token.
 */
export interface ClaudeUsage {
  five_hour: ClaudeUsageWindow | null;
  seven_day: ClaudeUsageWindow | null;
  read_at: string | null;
  /** A usage check, or a run's own replies. */
  read_from: 'probe' | 'run' | null;
  checked_at: string | null;
  /** Why the last check brought no reading, until one does. */
  check_error: string | null;
  credential_rejected: boolean;
  /** Claude stages wait until this time; null while nothing is held. */
  hold_until: string | null;
  hold_reason: string | null;
  /** The share of a window that starts a hold. */
  hold_at: number;
}

/** GET and PUT: the selected platform's settings. */
export const SETTINGS_PATH = '/api/settings';

/** "Check usage now": one usage check for the Claude subscription token. */
export const CLAUDE_USAGE_CHECK_PATH = '/api/settings/claude-usage/check';

/** Why a pool entry cannot sign a run in, whatever its usage. */
export type ClaudePoolRefusal = 'vault_name_refused' | 'secret_missing' | 'not_subscription_token';

/** One Claude pool token as Settings lists it: never any part of its value. */
export interface ClaudePoolToken {
  id: string;
  name: string;
  enabled: boolean;
  vault_name: string;
  refusal: ClaudePoolRefusal | null;
  /** The token the last Claude run took. */
  last_used: boolean;
  /** No run can sign in with it until it is replaced. */
  unavailable: boolean;
  /** While Anthropic asked to retry later: when. */
  retry_at: string | null;
  usage: ClaudeUsage;
}

/** The Claude token pool as the selected site's Settings shows it. */
export interface ClaudePool {
  /** False while Vault or the pool row cannot be read; runs then use the single token. */
  readable: boolean;
  unreadable_reason: string | null;
  /** The most tokens the pool holds. */
  limit: number;
  tokens: ClaudePoolToken[];
  /** This site's rotation switch: on unless turned off. */
  rotation: boolean;
  /** What this site's next Claude run signs in with. */
  runs_on: 'pool' | 'single_token';
}

/** What every Claude pool route answers with. */
export interface ClaudePoolReply {
  claude_pool: ClaudePool;
}

/** GET: the Claude token pool for the selected site. */
export const CLAUDE_POOL_PATH = '/api/settings/claude-pool';

/** PUT { rotation }: the selected site's rotation switch. */
export const CLAUDE_POOL_ROTATION_PATH = `${CLAUDE_POOL_PATH}/rotation`;

/** POST { name, token }: add a token to the pool. */
export const CLAUDE_POOL_TOKENS_PATH = `${CLAUDE_POOL_PATH}/tokens`;

/** PUT { token } replaces one pool token's value; DELETE removes it with its Vault secret. */
export const claudePoolTokenPath = (id: string): string => `${CLAUDE_POOL_TOKENS_PATH}/${encodeURIComponent(id)}`;

/** PUT { enabled }: switch one pool token on or off. */
export const claudePoolTokenEnabledPath = (id: string): string => `${claudePoolTokenPath(id)}/enabled`;

/** POST: one usage check for one pool token. */
export const claudePoolTokenCheckPath = (id: string): string => `${claudePoolTokenPath(id)}/check`;

/** GET and PUT: the selected site's Advertising settings. */
export const ADVERTISING_PATH = '/api/advertising';

/** A site's Advertising settings as the agent stores them; a site that never saved any reads no email and `hide`. */
export interface Advertising {
  contact_email: string | null;
  open_spaces: 'house' | 'hide';
}

/** GET /api/advertising */
export interface AdvertisingReply {
  advertising: Advertising;
}

/** PUT /api/advertising. A failed rebuild request never fails the save it follows. */
export interface AdvertisingSaveReply {
  advertising: Advertising;
  rebuild: { dispatched: boolean; dispatch_error: string | null };
}

export const SOCIAL_POSTING_PATH = '/api/distribution/social-posting';

/** A site's social posting setup: what it shares, when it posts and how its captions read. */
export interface SocialPosting {
  post_types: string[];
  categories: string[];
  time_zone: string;
  start_hour: number;
  end_hour: number;
  daily_limit: number;
  min_gap_minutes: number;
  voice_notes: string;
  hashtags: string[];
  hashtag_networks: string[];
}

/** What a site may pick from: its own post types and categories, and the networks hashtags can go on. */
export interface SocialPostingChoices {
  post_types: string[];
  categories: string[];
  networks: string[];
}

/** GET and PUT /api/distribution/social-posting */
export interface SocialPostingReply {
  social_posting: SocialPosting;
  choices: SocialPostingChoices;
}

/** POST /api/operator-signature: the agent's signature over the operator's analytics id. */
export interface OperatorSignatureReply {
  operator_signature: {
    operator_id: string;
    /** 64 lowercase hex characters. */
    signature: string;
  };
}

export const OPERATOR_SIGNATURE_PATH = '/api/operator-signature';

/** The signature the agent makes for `operatorId`, passed to the analytics identify() call. */
export async function signOperator(operatorId: string): Promise<string> {
  const reply = await api<OperatorSignatureReply>(OPERATOR_SIGNATURE_PATH, {
    method: 'POST',
    body: JSON.stringify({ operator_id: operatorId }),
  });
  return reply.operator_signature.signature;
}

export interface Settings {
  models: Record<string, string>;
  publish_mode: string;
  max_revision_rounds: number;
  /** How often assembly sends one article back to the writer before it is turned down. */
  max_assembly_rewrite_rounds: number;
  /** Absent until it is first saved, which counts as on. */
  worker_enabled?: boolean;
  llm: LlmSettings;
  /** Derived server-side, read-only — the API ignores it on save. */
  llm_credentials?: Record<LlmCredentialKey, CredentialStatus>;
  scout_interval_hours: number;
  /** How many articles a day the site starts and publishes on its own; 0 is off. Absent from an older agent. */
  auto_articles_per_day?: number;
  /** Whether the automated articles run an evergreen explainer after each preview. Absent from an older agent. */
  explainer_rotation?: boolean;
  /** Whether a published article is queued for its connected channels at all. */
  distribution_enabled?: boolean;
  /** Derived server-side, read-only — the API ignores it on save. */
  engines?: { claude: EngineReadiness; gemini: EngineReadiness; codex?: EngineReadiness };
  /**
   * Derived server-side, read-only: the subscription token's usage, or null
   * when this site's Claude runs do not sign in with the token.
   */
  claude_usage?: ClaudeUsage | null;
  /**
   * Where the destination link goes: `distribution_link_placement` is the
   * network-agnostic default, and `<provider>_link_placement` (seeded as
   * `facebook_link_placement`) overrides it for one network.
   */
  [placementSetting: `${string}_link_placement`]: LinkPlacement | undefined;
}

// ── Distribution: channels and the post queue ──────────────────────────────

export type LinkPlacement = 'first_comment' | 'in_body';

export type ChannelStatus = 'active' | 'disabled' | 'needs_reauth';

/** The staleness ladder, calmest first. Computed by the agent, never here. */
export type TokenTier = 'ok' | 'notice' | 'warning' | 'critical' | 'expired';

export type QueueFilter = 'all' | 'pending' | 'held' | 'failed' | 'posted';

export type DistributionStatus = 'pending' | 'posting' | 'posted' | 'failed' | 'held';

export type HoldReason = 'no_safe_image' | 'link_budget_exhausted' | 'site_not_ready';

/**
 * One connected account, as GET /api/distribution reports it. There is no
 * token field on purpose: the agent reports whether the secret is present and
 * where it came from, never the value.
 */
export interface Channel {
  id: string;
  provider: string;
  externalAccountId: string;
  displayName: string | null;
  tokenRef: string;
  status: ChannelStatus;
  statusSince: string;
  token: { expiresAt: string | null; expired: boolean; stale: boolean; hoursRemaining: number | null };
  tokenTier: TokenTier;
  adapterInstalled: boolean;
  credential: { stored: boolean; source: 'panel' | 'environment' | null };
  placement: { value: LinkPlacement; setting: string };
  linkBudget: { used: number; cap: number; exhausted: boolean } | null;
  counts: Record<QueueFilter, number>;
  /** How the network takes a link and an image, from the agent's channel rules. */
  network: ChannelNetwork;
}

/**
 * What a network's posts can carry. Instagram, for one, has no first comment
 * to put a link in and no text-only post, so its link rides in the caption as
 * text and a post with no image we may upload is held.
 */
export interface ChannelNetwork {
  firstComment: boolean;
  linkInBio: boolean;
  imageRequired: boolean;
  captionLimit: number;
}

export interface DistributionOverview {
  channels: Channel[];
  providers: string[];
  connectable: Array<{ provider: string; defaultTokenRef: string }>;
}

/** One queue row, as the Channels queue table and drawer read it. */
export interface QueueItem {
  editionId: string | null;
  id: string;
  articleId: string | null;
  title: string | null;
  slug: string;
  channelConnectionId: string;
  provider: string;
  placement: LinkPlacement;
  status: DistributionStatus;
  holdReason: HoldReason | null;
  attempts: number;
  lastError: string | null;
  remotePostId: string | null;
  remoteUrl: string | null;
  scheduledAt: string;
  postedAt: string | null;
  updatedAt: string;
  payload: {
    caption: string;
    url: string;
    placement: LinkPlacement;
    imageUrl: string | null;
    imageSource: 'generated' | 'found' | 'operator' | null;
    renderedAt?: string;
  };
}

export interface QueueItemDetail {
  item: QueueItem;
  metrics: Array<{
    fetched_at: string;
    impressions: number | null;
    clicks: number | null;
    reactions: number | null;
    reach: number | null;
    likes: number | null;
    comments: number | null;
    saves: number | null;
    shares: number | null;
  }>;
}

/** What a retry or release did to a selection: moved, or not eligible any more. */
export interface RecoveryOutcome {
  updated: string[];
  skipped: string[];
}

export type QueueRecovery = 'retry' | 'release';

export const DISTRIBUTION_PATH = '/api/distribution';
export const DISTRIBUTION_CHANNELS_PATH = `${DISTRIBUTION_PATH}/channels`;
export const channelPath = (id: string): string => `${DISTRIBUTION_CHANNELS_PATH}/${encodeURIComponent(id)}`;
export const channelCredentialPath = (id: string): string => `${channelPath(id)}/credential`;
export const channelQueuePath = (id: string, filter: QueueFilter): string => `${channelPath(id)}/queue?status=${filter}`;
export const QUEUE_BULK_PATH = `${DISTRIBUTION_PATH}/items/bulk`;
export const queueItemPath = (id: string): string => `${DISTRIBUTION_PATH}/items/${encodeURIComponent(id)}`;
export const queueItemRecoveryPath = (id: string, action: QueueRecovery): string => `${queueItemPath(id)}/${action}`;
export const queueItemPlacementPath = (id: string): string => `${queueItemPath(id)}/placement`;

/** Whether Continue with Facebook can be offered, and the redirect address to register with Meta. */
export interface MetaSignInStatus {
  available: boolean;
  /** The agent settings it waits for, by name. */
  missing: string[];
  redirectUri: string;
}

/** A started sign-in: the Meta dialog to send the operator to. */
export interface MetaSignInStart {
  id: string;
  authorizeUrl: string;
  expiresAt: string;
}

/** An account a sign-in can connect. The agent keeps its token; none is ever sent here. */
export interface SignInCandidate {
  id: string;
  provider: string;
  externalAccountId: string;
  displayName: string;
  /** Whether the operator may create content on it. */
  canPost: boolean;
  /** For an Instagram account, the Page it is linked to; null for a Page. */
  linkedPageId: string | null;
  /** This site's channel for the account, when it has one, with how near its token is to expiring. */
  channel: { id: string; status: ChannelStatus; tokenTier: TokenTier } | null;
}

export interface MetaSignInExchange {
  id: string;
  expiresAt: string;
  candidates: SignInCandidate[];
  /** The Instagram permissions declined in Meta's dialog; while any is, no Instagram account is listed. */
  instagramDeclined: string[];
}

export interface MetaSignInConnection {
  id: string;
  channels: Channel[];
  failures: Array<{ id: string; displayName: string; error: string }>;
}

export const META_SIGN_IN_PATH = `${DISTRIBUTION_PATH}/meta`;
export const metaSignInStatusPath = (origin: string): string => `${META_SIGN_IN_PATH}?origin=${encodeURIComponent(origin)}`;
export const META_SIGN_INS_PATH = `${META_SIGN_IN_PATH}/sign-ins`;
export const META_SIGN_IN_EXCHANGE_PATH = `${META_SIGN_INS_PATH}/exchange`;
export const metaSignInConnectPath = (id: string): string => `${META_SIGN_INS_PATH}/${encodeURIComponent(id)}/connect`;

/** GET /api/me: the signed-in operator, once the agent has let them in. */
export interface OperatorReply {
  email: string;
}

export const OPERATOR_PATH = '/api/me';

type AuthRefusalListener = (refusal: AuthRefusal) => void;

const authRefusalListeners = new Set<AuthRefusalListener>();

/** Told when the agent refuses the operator's sign-in, after a 401 has signed the panel out. */
export function onAuthRefused(listener: AuthRefusalListener): () => void {
  authRefusalListeners.add(listener);
  return () => authRefusalListeners.delete(listener);
}

/** A refused sign-in ends the session on a 401, then every listener hears what the agent said. */
async function refuseSignIn(status: number): Promise<void> {
  const refusal = authRefusalForStatus(status);
  if (!refusal) return;
  if (refusal === 'signed_out') await operatorSession.signOut().catch(() => {});
  for (const listener of authRefusalListeners) listener(refusal);
}

/** Where the agent API lives: the origin that served the panel - see api-base.ts. */
const API_BASE = apiBase(import.meta.env.VITE_API_BASE);

const platformSelection = createPlatformSelection(localStorage);

/** The platform every request is sent for; null until the panel has chosen one. */
export function getPlatform(): string | null {
  return platformSelection.get();
}

/** Switch platforms. False when `platformId` was already the selected one. */
export function setPlatform(platformId: string): boolean {
  return platformSelection.select(platformId);
}

/** Called on every switch, so cached data from the previous platform is dropped. */
export function onPlatformChange(listener: PlatformListener): () => void {
  return platformSelection.subscribe(listener);
}

export function getProfileAuthor(): string {
  return localStorage.getItem(PROFILE_AUTHOR_KEY) ?? '';
}

export function setProfileAuthor(author: string): void {
  localStorage.setItem(PROFILE_AUTHOR_KEY, author.trim());
}

const elapsed = (startedAt: number): number => Math.round(performance.now() - startedAt);

/** Write the request's one outcome line, with anything the caller adds to it. */
function logOutcome(line: RequestLogLine, extra?: { server_trace_id?: string }): void {
  log(line.level, line.message, { ...line.attributes, ...extra });
}

/**
 * The one place a request leaves the panel: auth, trace and platform headers,
 * the outcome line and error reporting all live here, whether the body is JSON
 * or a file.
 */
async function request<T>(path: string, init: RequestInit, headers: Record<string, string>): Promise<T> {
  const method = init.method ?? 'GET';
  const token = await operatorSession.accessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const traceId = getTraceId();
  if (traceId) headers[TRACE_HEADER] = traceId;
  Object.assign(headers, platformHeaders(path, method, getPlatform()));

  const started = performance.now();
  const outcome = (result: RequestResult): RequestLogLine =>
    requestLogLine({ method, route: path, durationMs: elapsed(started) }, result);

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  } catch (e) {
    const line = outcome({ unreachable: e });
    logOutcome(line);
    // Reported as an ApiError so the banner can say "unreachable" rather than
    // guess, but it keeps the thrown value's message and stack: the message is
    // what the error-report dedupe keys on, and the stack is where it happened.
    const error = new ApiError(e instanceof Error ? e.message : String(e), { kind: 'unreachable' });
    if (e instanceof Error && e.stack) error.stack = e.stack;
    captureError(error, { route: path, method, source: 'api', duration_ms: line.attributes.duration_ms });
    throw error;
  }

  const line = outcome({ status: res.status });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; traceId?: string; [field: string]: unknown };
    const error = apiErrorFromResponse(res, body, SERVER_TRACE_HEADER);
    // The agent returns its trace id on uncaught errors and echoes it on every
    // response, so the line and the report point at its own log lines.
    const serverTraceId = error.traceId ?? undefined;
    logOutcome(line, { server_trace_id: serverTraceId });
    captureError(error, {
      route: path,
      method,
      http_status: res.status,
      source: 'api',
      duration_ms: line.attributes.duration_ms,
      server_trace_id: serverTraceId,
    });
    await refuseSignIn(res.status);
    throw error;
  }
  logOutcome(line);
  // A route with nothing left to show answers 204 with no body.
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  return request<T>(path, init ?? {}, { 'Content-Type': 'application/json' });
}

/**
 * Multipart POST for the hero-image drop. The Content-Type header is
 * deliberately left unset: the browser has to add it itself, together with the
 * multipart boundary it generated.
 */
export async function apiUpload<T>(
  path: string,
  { file, fields }: { file?: File | null; fields?: Record<string, string> } = {},
): Promise<T> {
  const body = new FormData();
  if (file) body.set('file', file, file.name);
  for (const [key, value] of Object.entries(fields ?? {})) body.set(key, value);
  return request<T>(path, { method: 'POST', body }, {});
}

export const fmtCost = (v: number | string): string => `$${Number(v).toFixed(4)}`;
export const fmtTokens = (v: number | string): string => {
  const n = Number(v);
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
};
export const fmtTime = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
export const duration = (start: string, end: string | null): string => {
  const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
  return fmtSeconds(ms / 1000);
};
/** Elapsed seconds of a session, for the threshold scale. */
export const elapsedSeconds = (start: string, end: string | null): number =>
  Math.max(0, ((end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime()) / 1000);
