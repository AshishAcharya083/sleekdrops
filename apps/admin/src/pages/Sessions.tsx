import { useCallback, useEffect, useState } from 'react';
import {
  SESSION_STATUS_LABELS,
  SESSION_STATUSES,
  sessionsPath,
  type SessionsReply,
  type SessionStatus,
} from '../api';
import type { ApiError } from '../api-error';
import {
  ApiErrorBanner,
  EmptyState,
  Field,
  SessionTable,
  StaleNote,
  ToggleGroup,
  type ToggleOption,
} from '../components';
import { usePoll } from '../hooks';
import { SESSION_COLUMN_SETS } from '../session-columns';

/** The newest sessions the tab lists; older ones are reached by narrowing the filters. */
const SESSIONS_SHOWN = 100;

type StatusFilter = 'all' | SessionStatus;

const STATUS_OPTIONS: readonly ToggleOption<StatusFilter>[] = [
  { value: 'all', label: 'All' },
  ...SESSION_STATUSES.map((status) => ({ value: status, label: SESSION_STATUS_LABELS[status] })),
];

interface SessionsPollResult {
  reply: SessionsReply | null;
  error: ApiError | null;
}

const NO_RESULT: SessionsPollResult = { reply: null, error: null };

/**
 * Polls one sessions path and hands each result up. The tab keys it by the
 * path, so a filter change starts a fresh poll with no reply, and a reply
 * still in flight for the previous filters is dropped with the old poll.
 */
function SessionsPoll({ path, onResult }: { path: string; onResult: (result: SessionsPollResult) => void }) {
  const { data, error } = usePoll<SessionsReply>(path);
  useEffect(() => onResult({ reply: data, error }), [data, error, onResult]);
  return null;
}

export function Sessions() {
  // Plain state: a site switch remounts the tab, which puts both back to All.
  const [status, setStatus] = useState<StatusFilter>('all');
  const [agent, setAgent] = useState('');
  const [{ reply, error }, setResult] = useState<SessionsPollResult>(NO_RESULT);
  // The site's agents from the last reply, so the select still shows the
  // chosen agent while a filter change loads; null until the first reply.
  const [agents, setAgents] = useState<string[] | null>(null);
  const path = sessionsPath({
    limit: SESSIONS_SHOWN,
    status: status === 'all' ? undefined : status,
    agent: agent === '' ? undefined : agent,
  });
  const filtered = status !== 'all' || agent !== '';
  const noSessionsYet = reply !== null && !filtered && reply.sessions.length === 0;

  const onResult = useCallback((result: SessionsPollResult) => {
    setResult(result);
    if (result.reply) setAgents(result.reply.agents);
  }, []);

  // Drops the last reply with the filters it answered, so the new ones load
  // instead of showing another filter's rows.
  const applyFilters = (nextStatus: StatusFilter, nextAgent: string) => {
    if (nextStatus === status && nextAgent === agent) return;
    setResult(NO_RESULT);
    setStatus(nextStatus);
    setAgent(nextAgent);
  };

  return (
    <>
      <SessionsPoll key={path} path={path} onResult={onResult} />
      <ApiErrorBanner error={error} />
      {!noSessionsYet && (
        <div className="session-filters">
          <div className="filter-status">
            <span className="filter-label" id="sessions-status-label">
              Status
            </span>
            <ToggleGroup
              labelledBy="sessions-status-label"
              options={STATUS_OPTIONS}
              value={status}
              onChange={(next) => applyFilters(next, agent)}
            />
          </div>
          <Field id="sessions-agent" label="Agent">
            {(control) => (
              <select
                {...control}
                className="select"
                value={agent}
                disabled={reply === null}
                onChange={(e) => applyFilters(status, e.target.value)}
              >
                <option value="">All agents</option>
                {(agents ?? []).map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
      )}
      {reply === null ? (
        error ? (
          <EmptyState status="failed">
            <p className="muted">The sessions could not be loaded.</p>
          </EmptyState>
        ) : (
          <EmptyState status="loading" />
        )
      ) : (
        <>
          <SessionTable
            sessions={reply.sessions}
            budgets={reply.budgets}
            columns={SESSION_COLUMN_SETS.sessions}
            label="Agent sessions"
            empty={
              filtered ? (
                <EmptyState status="empty" title="No sessions match these filters.">
                  <p>
                    <button type="button" className="btn secondary" onClick={() => applyFilters('all', '')}>
                      Clear filters
                    </button>
                  </p>
                </EmptyState>
              ) : (
                <EmptyState status="empty" title="No agent sessions yet." />
              )
            }
          />
          {reply.has_more && (
            <p className="more-note" role="status">
              <strong>Showing the newest {SESSIONS_SHOWN} sessions.</strong> More exist - narrow by status or
              agent to reach older ones.
            </p>
          )}
          <StaleNote stale={error !== null && reply.sessions.length > 0} />
        </>
      )}
    </>
  );
}
