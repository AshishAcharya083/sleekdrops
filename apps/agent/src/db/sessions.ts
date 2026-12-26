// agent_sessions for the admin API: the Sessions tab's list, newest first,
// narrowed by status and agent, with the agents a site has run. And the insert
// for a run that is recorded only once it has ended.
//
// Every read names the platform: agent_sessions holds every site's runs, and
// another site's sessions must never reach this one's list or filter.
import { z } from 'zod';
import { SECOND_MS } from '../lib/timeUnits.js';
import { SESSION_STATUSES, type ArticleRow, type SessionStatus } from '../pipeline/types.js';
import { q } from './pool.js';

/** How many sessions a list returns when the request names no limit. */
export const DEFAULT_SESSIONS_LIMIT = 50;
/** The most sessions one list returns; a larger limit is capped to this. */
export const MAX_SESSIONS_LIMIT = 200;

export const SESSIONS_STATUS_ERROR = `must be one of ${SESSION_STATUSES.join(', ')}`;
export const SESSIONS_LIMIT_ERROR = 'must be a whole number of at least 1';
export const SESSIONS_AGENT_ERROR = 'must name an agent';

/** The query a GET /api/sessions request may carry; every parameter is optional and they combine. */
export const sessionsQuerySchema = z.object({
  status: z.enum(SESSION_STATUSES, { errorMap: () => ({ message: SESSIONS_STATUS_ERROR }) }).optional(),
  agent: z.string().min(1, SESSIONS_AGENT_ERROR).optional(),
  limit: z.coerce
    .number({ invalid_type_error: SESSIONS_LIMIT_ERROR })
    .int(SESSIONS_LIMIT_ERROR)
    .min(1, SESSIONS_LIMIT_ERROR)
    .default(DEFAULT_SESSIONS_LIMIT)
    .transform((limit) => Math.min(limit, MAX_SESSIONS_LIMIT)),
});

export type SessionsQuery = z.infer<typeof sessionsQuerySchema>;

/** The columns a session row in a reply carries: every agent_sessions column, plus its article's title and slug. */
export const SESSION_COLUMNS =
  's.id, s.platform_id, s.article_id, s.scout_run_id, s.agent, s.model, s.status, s.summary, s.error, ' +
  's.tokens_input::float8 AS tokens_input, s.tokens_output::float8 AS tokens_output, ' +
  's.cost_usd::float8 AS cost_usd, s.llm_calls, s.started_at, s.ended_at, s.attempt, s.kind, ' +
  'a.title AS article_title, a.slug AS article_slug';

export interface SessionRow {
  id: string;
  platform_id: string;
  article_id: string | null;
  scout_run_id: string | null;
  agent: string;
  model: string | null;
  status: SessionStatus;
  summary: string | null;
  error: string | null;
  tokens_input: number;
  tokens_output: number;
  cost_usd: number;
  llm_calls: number;
  started_at: Date;
  ended_at: Date | null;
  attempt: number;
  /** 'pipeline' moves the article; 'test' is an isolated run that writes nothing. */
  kind: string;
  /** Null for a topic search, which has no article. */
  article_title: ArticleRow['title'] | null;
  article_slug: ArticleRow['slug'] | null;
}

export interface SessionList {
  sessions: SessionRow[];
  /** True only when more sessions match than the list returned. */
  has_more: boolean;
}

/** An agent run, as it is recorded once it has ended. */
export interface FinishedSession {
  platform_id: string;
  article_id: string | null;
  agent: string;
  /** The model the run was set to use, recorded when none answered it. */
  model: string | null;
  status: Exclude<SessionStatus, 'running'>;
  summary: string;
  error: string | null;
  kind: 'pipeline' | 'test';
  attempt: number;
  usage: {
    tokensInput: number;
    tokensOutput: number;
    costUsd: number;
    llmCalls: number;
    /** The models that answered. */
    models: ReadonlySet<string>;
  };
  /** How long it ran, which with the moment it is recorded says when it started. */
  elapsed_ms: number;
}

/** Record a run that has ended, with what it spent. Returns its id. */
export async function insertFinishedSession(session: FinishedSession): Promise<string> {
  const { usage } = session;
  const [row] = await q<{ id: string }>(
    `INSERT INTO agent_sessions
       (platform_id, article_id, agent, model, status, summary, error, kind, attempt,
        tokens_input, tokens_output, cost_usd, llm_calls, started_at, ended_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now() - make_interval(secs => $14), now())
     RETURNING id`,
    [
      session.platform_id,
      session.article_id,
      session.agent,
      usage.models.size > 0 ? [...usage.models].join(',') : session.model,
      session.status,
      session.summary,
      session.error,
      session.kind,
      session.attempt,
      usage.tokensInput,
      usage.tokensOutput,
      usage.costUsd,
      usage.llmCalls,
      session.elapsed_ms / SECOND_MS,
    ],
  );
  return row.id;
}

/** The newest sessions of a site that match `query`, reading one past the limit to learn whether more exist. */
export async function listSessions(platformId: string, query: SessionsQuery): Promise<SessionList> {
  const rows = await q<SessionRow>(
    `SELECT ${SESSION_COLUMNS}
     FROM agent_sessions s LEFT JOIN articles a ON a.id = s.article_id
     WHERE s.platform_id = $1
       AND ($2::text IS NULL OR s.status = $2)
       AND ($3::text IS NULL OR s.agent = $3)
     ORDER BY s.started_at DESC, s.id
     LIMIT $4`,
    [platformId, query.status ?? null, query.agent ?? null, query.limit + 1],
  );
  return { sessions: rows.slice(0, query.limit), has_more: rows.length > query.limit };
}

/** Every agent that has run on a site, alphabetically, whatever the list is filtered to. */
export async function sessionAgents(platformId: string): Promise<string[]> {
  const rows = await q<{ agent: string }>(
    'SELECT DISTINCT agent FROM agent_sessions WHERE platform_id = $1 ORDER BY agent',
    [platformId],
  );
  return rows.map((row) => row.agent);
}
