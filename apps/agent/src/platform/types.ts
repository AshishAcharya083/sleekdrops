// The shape of a platform (one brand the pipeline writes for) and its editions
// (the audiences it writes each piece for). The rows live in the `platforms`
// and `editions` tables; src/platform/<id>/ holds each brand's seed.
import type { Advertising } from '../db/advertising.js';

/**
 * How a platform earns from its /go/ links:
 * - 'amazon' earns through Amazon go-links built from the research.
 * - 'betting' earns only through go-links whose destination staff attached; no
 *   Amazon link is built or required.
 * - 'none' carries no affiliate links.
 *
 * Mirrors apps/admin/src/platform.ts (MONETISATION_MODES), pinned on both
 * sides by a test of the same literal list.
 */
export type MonetisationMode = 'amazon' | 'betting' | 'none';
export const MONETISATION_MODES: readonly MonetisationMode[] = ['amazon', 'betting', 'none'];

export function isMonetisationMode(value: unknown): value is MonetisationMode {
  return MONETISATION_MODES.some((mode) => mode === value);
}

/** Whether the pipeline builds, heals into and requires Amazon go-links for a platform. */
export function buildsAmazonLinks(mode: MonetisationMode): boolean {
  return mode === 'amazon';
}

/** Whether a platform's site offers price-checked retailer deals (SleekDrops does; a betting site never does). */
export function offersDeals(mode: MonetisationMode): boolean {
  return mode === 'amazon';
}

/**
 * Agent ids that may carry a goal: 'scout' plus every Stage that sends a model
 * a prompt the goal is added to - not 'assemble', which is deterministic, nor
 * 'approve' | 'publish' | 'done'.
 */
export type AgentId =
  | 'scout'
  | 'research'
  | 'keyword'
  | 'angle'
  | 'outline'
  | 'write'
  | 'seo_review'
  | 'edit'
  | 'image';
export const AGENT_IDS: readonly AgentId[] = [
  'scout',
  'research',
  'keyword',
  'angle',
  'outline',
  'write',
  'seo_review',
  'edit',
  'image',
];

export function isAgentId(value: unknown): value is AgentId {
  return AGENT_IDS.some((agent) => agent === value);
}

/**
 * The goals stored for agents that still carry one. A goal kept under an id no
 * longer offered (an operator's 'assemble' goal from before it was retired)
 * is dropped, so it never reaches a prompt, the profile API or the panel.
 */
export function offeredAgentGoals(stored: Readonly<Record<string, string>>): Partial<Record<AgentId, string>> {
  return Object.fromEntries(Object.entries(stored).filter(([agent]) => isAgentId(agent)));
}

/** A class of topic a platform does not cover - see topicRules.ts. */
export type TopicClass = 'racing';

/**
 * Where a platform publishes, as the NAMES of the environment variables that
 * hold each value. A secret never enters the database: the publisher reads
 * the variable named here at publish time.
 */
export interface PublishTargetRef {
  githubRepoEnv: string;
  siteUrlEnv: string;
  /** null = repository_dispatch to the repo (every platform today). */
  rebuildHookEnv: string | null;
  /**
   * The event_type of the repository_dispatch that rebuilds the site - a
   * value, not a variable name. Each platform has its own, so the workflow
   * deploying one brand's site never runs for another brand's publish.
   */
  dispatchEventType: string;
}

export interface Edition {
  id: string;
  platformId: string;
  name: string;
  /** IANA, e.g. 'Australia/Sydney', 'UTC'. */
  timeZone: string;
  /** ISO 4217, or null for an edition that quotes no currency amounts. */
  currency: string | null;
  /** BCP 47, e.g. 'en-AU', 'en-GB'. */
  locale: string;
  /** Run after the platform's own scout queries. */
  scoutQueries: readonly string[];
  /** Markdown appended by the assembler, never written by a model; '' = none. */
  complianceFooter: string;
}

export interface Platform {
  id: string;
  name: string;
  bylineName: string;
  brandText: string;
  audience: string;
  categories: readonly string[];
  /** Ids into the post type catalogue. */
  postTypes: readonly string[];
  /** Ids into the article shape catalogue. */
  articleShapes: readonly string[];
  editorialRules: string;
  monetisation: MonetisationMode;
  /** Bare hostnames; a subdomain of one is blocked too. */
  blockedLinkDomains: readonly string[];
  blockedTopics: readonly TopicClass[];
  scoutQueries: readonly string[];
  /** An agent with no entry keeps the goal its own prompt states. */
  agentGoals: Readonly<Partial<Record<AgentId, string>>>;
  publishTarget: PublishTargetRef;
  /** platform_profile_versions.id currently in force. */
  profileVersion: number;
  editions: readonly Edition[];
}

/** The in-code shape a platform seeds from (platform/<id>/ exports one). */
export interface PlatformSeed {
  platform: Omit<Platform, 'profileVersion' | 'editions'>;
  editions: readonly Omit<Edition, 'platformId'>[];
  /** The Advertising settings a new platform starts with; without them it reads the default. */
  advertising?: Readonly<Advertising>;
}
