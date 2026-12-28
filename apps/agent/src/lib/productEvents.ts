/**
 * Hera Analytics product events from the agent: what the pipeline achieved,
 * as opposed to the traces and log lines telemetry.ts exports. The one module
 * that posts to the events ingest ([agent.analytics-events]); every event name
 * is in AGENT_EVENTS and documented in apps/agent/docs/analytics-events.md.
 *
 * Sent with the same host and write-only server key as the OpenTelemetry
 * export, so it is on exactly where that is - a hosted agent with both set -
 * and does nothing at all otherwise. Delivery is fire-and-forget: one request
 * per event, bounded by EVENTS_INGEST_TIMEOUT_MS, and a failure is one warn
 * line and the event is dropped. trackAgentEvent never rejects, so a caller
 * starts it with `void` and a stage's outcome never waits on it.
 *
 * Properties are ids, counts and enums only - never draft text, titles,
 * keywords or a validator's message.
 */
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { excerpt } from './excerpt.js';
import { createLogger, type Logger } from './log.js';
import { serviceVersionOf, type TelemetrySettings } from './telemetry.js';
import type { DealCheck } from '../content/dealChecks.js';
import type { FactRefusal } from '../content/foundFacts.js';
import type { DealTakeDownReason } from '../db/deals.js';
import type { ProseEngine } from '../llm/index.js';
import type { ApprovalDecision, ArticleRow, FactFindingStage } from '../pipeline/types.js';

export const AGENT_EVENTS = {
  assemblySentBack: 'assembly_sent_back',
  articleAssembledAfterSendBack: 'article_assembled_after_send_back',
  articleApprovalDecided: 'article_approval_decided',
  dailyAutoTopicEnabled: 'daily_auto_topic_enabled',
  dailyArticleScheduled: 'daily_article_scheduled',
  dailyArticlePublished: 'daily_article_published',
  scoutRunCompleted: 'scout_run_completed',
  topicApproved: 'topic_approved',
  articleImageStageStarted: 'article_image_stage_started',
  heroImageFound: 'hero_image_found',
  researchStarted: 'research_started',
  researchEvidenceAccepted: 'research_evidence_accepted',
  puntergangArticleWritten: 'puntergang_article_written',
  puntergangArticlePublished: 'puntergang_article_published',
  researchFactsFound: 'research_facts_found',
  dealRebuildDispatched: 'deal_rebuild_dispatched',
  dealPublished: 'deal_published',
  dealRefused: 'deal_refused',
  dealTakenDown: 'deal_taken_down',
} as const;

export type AgentEventName = (typeof AGENT_EVENTS)[keyof typeof AGENT_EVENTS];

/** The `app_source` every agent event carries, telling it apart from the sites' and the panel's. */
export const APP_SOURCE = 'agent';

/** One event request, from sending it to the ingest's answer. */
export const EVENTS_INGEST_TIMEOUT_MS = 2_000;

const EVENTS_PATH = '/v1/ingest/events';
const KEY_HEADER = 'X-DevTeam-Key';
/** How much of a refusal's body a warn line quotes. */
const REFUSAL_BODY_CHARS = 300;

/** What each event is sent with, besides the `app_source` stamp. */
export interface AgentEventProperties {
  [AGENT_EVENTS.assemblySentBack]: {
    article_id: string;
    platform_id: string;
    /** The send-back round this one used, from 1. */
    round: number;
    /** The platform's max_assembly_rewrite_rounds when it was sent back. */
    max_rounds: number;
    problem_count: number;
    /** The names of the assembly rules that failed, each once, sorted. */
    failed_rules: string[];
  };
  [AGENT_EVENTS.articleAssembledAfterSendBack]: {
    article_id: string;
    platform_id: string;
    /** How many send-back rounds it took before assembly passed. */
    send_back_rounds: number;
  };
  [AGENT_EVENTS.articleApprovalDecided]: {
    article_id: string;
    platform_id: string;
    decision: ApprovalDecision;
    /** Whether the SEO review had passed it before the approver saw it. */
    review_passed: boolean;
    /** Sentences the approver cut or reworded. */
    edits: number;
    /** Of those, the ones inside a graphic. */
    graphic_edits: number;
    /** Edits it asked for that were not made, over every reading; each edit of a batch that broke the page counts. */
    edits_refused: number;
    /** Of those, the ones inside a graphic. */
    graphic_edits_refused: number;
    /**
     * Points it left for a person to settle; 0 when it approved, or held the article without a reading or on an
     * answer that could not be used. When an edit broke the page, what was still open, which can be none.
     */
    reasons: number;
    /** Whether the site started the article on its own. */
    daily_auto: boolean;
  };
  [AGENT_EVENTS.dailyAutoTopicEnabled]: {
    platform_id: string;
    articles_per_day: number;
    scout_interval_hours: number;
    worker_enabled: boolean;
  };
  [AGENT_EVENTS.dailyArticleScheduled]: ArticleEventProperties & { picked_by: TopicPickedBy };
  [AGENT_EVENTS.dailyArticlePublished]: ArticleEventProperties;
  [AGENT_EVENTS.scoutRunCompleted]: {
    scout_run_id: string;
    platform_id: string;
    edition_id: string;
    topics_found: number;
    duration_ms: number;
    /** Searches web access answered. */
    searches_web_access: number;
    /** Searches SearXNG answered. */
    searches_searxng: number;
    /** Queries searched within the recent period they name ("this week", "this month"). */
    recent_period_searches: number;
    /** Of those, how many were asked again without the period, because it found nothing or failed. */
    recent_period_fallbacks: number;
  };
  [AGENT_EVENTS.topicApproved]: Pick<ArticleRow, 'edition_id' | 'post_type'> & {
    topic_id: string;
    article_id: string;
    platform_id: string;
    /** The scout run that found the topic; null for a topic a person wrote. */
    scout_run_id: string | null;
    approved_by: TopicApprovedBy;
    /** What the topic was before: a scout's suggestion or a person's draft. */
    from: TopicApprovedFrom;
  };
  [AGENT_EVENTS.articleImageStageStarted]: {
    article_id: string;
    platform_id: string;
  };
  [AGENT_EVENTS.heroImageFound]: {
    article_id: string;
    platform_id: string;
    /** Image searches run, over every round. */
    searches: number;
    /** Photos good enough to show the model, over every round. */
    photos_considered: number;
    /** From the image agent's start to the stored hero. */
    duration_ms: number;
  };
  [AGENT_EVENTS.researchStarted]: ArticleEventProperties;
  [AGENT_EVENTS.researchEvidenceAccepted]: ArticleEventProperties & {
    /** Facts in the saved dossier. */
    facts: number;
    /** Products in the saved dossier. */
    products: number;
    /** Whether the first sweep fell short and a targeted second sweep cleared the evidence gate. */
    second_sweep: boolean;
    /** From the research stage's start to its dossier being saved. */
    duration_ms: number;
  };
  [AGENT_EVENTS.puntergangArticleWritten]: ArticleEventProperties & {
    /** Words in the draft's prose. */
    words: number;
  };
  [AGENT_EVENTS.puntergangArticlePublished]: ArticleEventProperties & {
    /** Whether the site started the article on its own. */
    daily_auto: boolean;
  };
  [AGENT_EVENTS.researchFactsFound]: ArticleEventProperties &
    FactsRefusedByReason & {
      stage: FactFindingStage;
      engine: ProseEngine;
      /** Facts record_fact filed into the research. */
      recorded: number;
      /** Facts record_fact turned away, for every reason. */
      refused: number;
    };
  [AGENT_EVENTS.dealRebuildDispatched]: {
    platform_id: string;
    reason: DealRebuildReason;
  };
  [AGENT_EVENTS.dealPublished]: {
    platform_id: string;
    deal_id: string;
    /** The allowed retailer's id, from the platform's deal sources. */
    retailer_id: string;
    category_slug: string;
    /** Whether the deal shows a was-price our own checks back. */
    has_was_price: boolean;
  };
  [AGENT_EVENTS.dealRefused]: {
    platform_id: string;
    retailer_id: string;
    /** The first check the candidate failed, in DEAL_CHECKS order. */
    check: DealCheck;
    /** Every check it failed, in DEAL_CHECKS order. */
    failed_checks: DealCheck[];
  };
  [AGENT_EVENTS.dealTakenDown]: {
    platform_id: string;
    deal_id: string;
    reason: DealTakeDownReason;
  };
}

/** How many facts record_fact turned away for each reason, one `refused_<reason>` count per FACT_REFUSALS entry. */
export type FactsRefusedByReason = { [Refusal in FactRefusal as `refused_${Refusal}`]: number };

/** Who turned a topic into an article: a person in the admin panel, or the site's daily scheduler. */
export const TOPIC_APPROVED_BY = ['person', 'autopilot'] as const;

export type TopicApprovedBy = (typeof TOPIC_APPROVED_BY)[number];

export function isTopicApprovedBy(value: unknown): value is TopicApprovedBy {
  return TOPIC_APPROVED_BY.some((by) => by === value);
}

/** The topic statuses an article can be started from. */
export const TOPIC_APPROVED_FROM = ['suggested', 'draft'] as const;

export type TopicApprovedFrom = (typeof TOPIC_APPROVED_FROM)[number];

export function isTopicApprovedFrom(value: unknown): value is TopicApprovedFrom {
  return TOPIC_APPROVED_FROM.some((from) => from === value);
}

/** Who chose a daily article's topic: the topic picker, or the order the topics wait in. */
export const TOPIC_PICKED_BY = ['agent', 'order'] as const;

export type TopicPickedBy = (typeof TOPIC_PICKED_BY)[number];

export function isTopicPickedBy(value: unknown): value is TopicPickedBy {
  return TOPIC_PICKED_BY.some((by) => by === value);
}

/**
 * Why a deals site was rebuilt: a live deal new to its build, one gone from
 * it, one shown with another price, was-price or expiry, or live deals
 * re-checked well after the check times the build shows.
 */
export const DEAL_REBUILD_REASONS = ['added', 'removed', 'repriced', 'check_refresh'] as const;

export type DealRebuildReason = (typeof DEAL_REBUILD_REASONS)[number];

export function isDealRebuildReason(value: unknown): value is DealRebuildReason {
  return DEAL_REBUILD_REASONS.some((reason) => reason === value);
}

/** The ids of one article, as the events about it carry them. */
export type ArticleEventProperties = Pick<ArticleRow, 'platform_id' | 'edition_id' | 'post_type'> & {
  article_id: string;
};

/**
 * One event: its name, the distinct id it counts under, its properties, and
 * when it happened when that was before it is sent, as a stage's start is.
 */
export type AgentEvent = {
  [Name in AgentEventName]: {
    name: Name;
    distinctId: string;
    properties: AgentEventProperties[Name];
    occurredAt?: Date;
  };
}[AgentEventName];

export interface ProductEventDeps {
  settings?: Pick<TelemetrySettings, 'analyticsHost' | 'serverKey' | 'releaseVersion' | 'commitSha'>;
  fetch?: typeof fetch;
  log?: Logger;
  now?: () => Date;
  mintEventId?: () => string;
}

const defaultLog = createLogger('analytics');

/**
 * Send one event. Resolves once it has been delivered or dropped, and never
 * rejects; with no analytics host or server key it makes no request.
 */
export async function trackAgentEvent(event: AgentEvent, deps: ProductEventDeps = {}): Promise<void> {
  const settings = deps.settings ?? config.telemetry;
  if (!settings.analyticsHost || !settings.serverKey) return;
  const log = deps.log ?? defaultLog;
  const fetchImpl = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  const sentAt = now().toISOString();
  const body = {
    sent_at: sentAt,
    events: [
      {
        event_id: (deps.mintEventId ?? randomUUID)(),
        name: event.name,
        distinct_id: event.distinctId,
        timestamp: event.occurredAt?.toISOString() ?? sentAt,
        context: releaseContext(settings),
        properties: { ...event.properties, app_source: APP_SOURCE },
      },
    ],
  };
  const startedAt = now().getTime();
  const dropped = (fields: Record<string, unknown>): void =>
    log.warn('analytics event dropped', {
      operation: 'track_event',
      event: event.name,
      article_id: 'article_id' in event.properties ? event.properties.article_id : undefined,
      platform_id: event.properties.platform_id,
      duration_ms: now().getTime() - startedAt,
      ...fields,
    });

  let response: Response;
  try {
    response = await fetchImpl(`${settings.analyticsHost}${EVENTS_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [KEY_HEADER]: settings.serverKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(EVENTS_INGEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      dropped({ outcome: 'timeout', timeout_ms: EVENTS_INGEST_TIMEOUT_MS });
    } else {
      dropped({ outcome: 'failed', error: err });
    }
    return;
  }
  if (response.ok) return;
  const detail = await response.text().catch(() => '');
  dropped({
    outcome: 'refused',
    status_code: response.status,
    response_body: excerpt(detail, REFUSAL_BODY_CHARS) || undefined,
  });
}

/** The release the agent's spans and log records carry, as the events wire names it. */
function releaseContext(settings: Pick<TelemetrySettings, 'releaseVersion' | 'commitSha'>): Record<string, string> {
  const version = serviceVersionOf(settings);
  return {
    ...(version ? { app_version: version } : {}),
    ...(settings.commitSha ? { commit_sha: settings.commitSha } : {}),
  };
}
