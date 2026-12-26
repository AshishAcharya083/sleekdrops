/**
 * The shared session table's columns and cell text: which columns each tab
 * shows and the one heading each column carries on every tab.
 *
 * Pure, so the column sets and the cell wording are unit-tested
 * (session-columns.test.ts); SessionTable in components.tsx renders them.
 */
import type { StageSession } from './stages.ts';

export type SessionColumn =
  | 'agent'
  | 'article'
  | 'status'
  | 'summary'
  | 'model'
  | 'tokens'
  | 'cost'
  | 'elapsed'
  | 'started';

export const SESSION_COLUMN_LABELS: Record<SessionColumn, string> = {
  agent: 'Agent',
  article: 'Article',
  status: 'Status',
  summary: 'Summary / error',
  model: 'Model',
  tokens: 'Tokens in/out',
  cost: 'Cost',
  elapsed: 'Elapsed',
  started: 'Started',
};

export const SESSION_COLUMN_SETS = {
  sessions: ['agent', 'article', 'status', 'summary', 'model', 'tokens', 'cost', 'elapsed', 'started'],
  overview: ['agent', 'article', 'status', 'summary', 'model', 'cost', 'elapsed', 'started'],
} as const satisfies Record<string, readonly SessionColumn[]>;

/** The fields of a session the cell text is read from. */
export interface SessionCellSource extends StageSession {
  article_title?: string | null;
  scout_run_id: string | null;
  summary: string | null;
  error: string | null;
}

/** The article a session worked on, 'topic search' for a scout run, or a dash for neither. */
export const sessionArticleText = (session: SessionCellSource): string =>
  session.article_title ?? (session.scout_run_id ? 'topic search' : '—');

/** The error a session ended with, then its summary on a line of its own, or an ellipsis while it has neither. */
export const sessionSummaryText = ({ error, summary }: Pick<SessionCellSource, 'error' | 'summary'>): string =>
  [error, summary].filter(Boolean).join('\n') || '…';

/** An isolated test of one stage, which writes nothing to its article. */
export const isTestRun = (session: Pick<StageSession, 'kind'>): boolean => session.kind === 'test';
