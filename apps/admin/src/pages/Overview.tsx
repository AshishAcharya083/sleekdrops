import { useState } from 'react';
import { ACTIONS, EVENTS, SURFACES, captureError, track } from '../analytics';
import type { ArticleList, Overview as OverviewData, Session, StuckRun } from '../api';
import {
  api,
  budgetMinutes,
  elapsedBand,
  elapsedSeconds,
  fmtCost,
  fmtSeconds,
  fmtTime,
  fmtTokens,
  isStoppable,
  sessionBudgetSeconds,
  stopControlHint,
  stopControlLabel,
  stoppedNotice,
  stuckRuns,
  timedOutSentence,
  type ElapsedBand,
} from '../api';
import { toApiError, type ApiError } from '../api-error';
import puntergangLogo from '../brand/puntergang-logo.svg';
import sleekdropsMark from '../brand/sleekdrops-mark.svg';
import { ApiErrorBanner, Badge, Elapsed, Stat } from '../components';
import { usePlatform, usePoll } from '../hooks';
import type { PlatformInfo, SiteLink } from '../platform';
import {
  bareHost,
  editionsLine,
  SITE_ENVIRONMENT_LABEL,
  siteLinkLabel,
  siteLinkList,
  type SiteEnvironment,
} from '../site-links';

/** Human labels for the overview sections the agent reports as failed. */
const SECTION_LABELS: Record<string, string> = {
  topics: 'topic counts',
  articles: 'article counts',
  runningSessions: 'running agents',
  usage30d: '30-day usage',
  recentSessions: 'recent sessions',
  settings: 'publish settings',
};

/** The stat tiles' labels, shared by the tiles and their first-load skeleton. */
const STAT_LABEL = {
  topics: 'Suggested topics',
  articles: 'Articles in pipeline',
  agents: 'Agents running',
  spend: 'AI spend (30d)',
} as const;

export function Overview({
  onOpenRun,
  onOpenSessions,
}: {
  onOpenRun?: (articleId: string) => void;
  onOpenSessions: () => void;
}) {
  const platform = usePlatform();
  const { data, error, refresh } = usePoll<OverviewData>('/api/overview');
  // The triage surface is derived from the article list, not read off the
  // overview: the agent's overview reports counts, and it is the article list
  // that carries the claim, the lease and the stage budgets a run is slow or
  // stuck against. Polled here rather than lifted into the shell so the tab
  // keeps owning its own data, the way every other tab does.
  const board = usePoll<ArticleList>('/api/articles');
  // A wider session window than the overview's own twelve newest, because a
  // run the budget stopped started a whole budget before it stopped: on a busy
  // pipeline its session is off the newest-twelve list almost immediately, and
  // that session is the only surviving record of how long the run actually
  // went - the reaper clears the claim and the lease as it stops the row. The
  // Sessions tab already polls this endpoint the same way.
  const history = usePoll<{ sessions: Session[] }>('/api/sessions?limit=200');
  /** Every poll on the tab at once, so one Retry brings the whole page back. */
  const retryAll = () => {
    refresh();
    board.refresh();
    history.refresh();
  };
  // The landing screen keeps the last payload it loaded: a failing poll adds a
  // banner above the dashboard instead of emptying it, and only a first load
  // that has never succeeded shows the placeholder. The site card comes from
  // the platform list the shell already holds, so it shows in every state.
  if (!data) {
    return (
      <>
        <SiteCard platform={platform} />
        {error ? <ApiErrorBanner error={error} onRetry={retryAll} /> : <OverviewSkeleton />}
      </>
    );
  }

  const topicCount = (status: string) =>
    Number(data.topics.find((t) => t.status === status)?.n ?? 0);
  const activeArticles = data.articles
    .filter((a) => a.stage !== 'done' && !['done', 'cancelled'].includes(a.status))
    .reduce((sum, a) => sum + Number(a.n), 0);
  const waiting = data.articles
    .filter((a) => a.status === 'waiting_approval')
    .reduce((sum, a) => sum + Number(a.n), 0);
  const failed = data.articles
    .filter((a) => a.status === 'failed')
    .reduce((sum, a) => sum + Number(a.n), 0);
  const failedSections = data.failedSections ?? [];
  const stale = (section: string) => failedSections.includes(section);
  /** A figure the agent could not load is shown as unknown, never as a zero. */
  const figure = (section: string, value: string | number) => (stale(section) ? '—' : value);
  /**
   * The runs that need an operator: the article list decides which runs they
   * are, and the session history names the agent behind each and carries the
   * elapsed time of a run whose claim was cleared as the budget stopped it.
   * The overview's own twelve stand in until that wider window has loaded.
   */
  const stuck = board.data
    ? stuckRuns(
        board.data.articles,
        history.data?.sessions ?? data.recentSessions,
        board.data.budgets,
      )
    : undefined;

  return (
    <>
      <SiteCard platform={platform} />
      <ApiErrorBanner error={error ?? board.error ?? history.error} onRetry={retryAll} />
      {failedSections.length > 0 && (
        <div className="warn-banner" role="status">
          The agent could not load {failedSections.map((s) => SECTION_LABELS[s] ?? s).join(', ')} -
          those figures show as unknown until it recovers.
        </div>
      )}

      {/* First on screen on purpose: a wedged run is the one thing on this tab
          that will not fix itself, so it sits above the stat row. */}
      <NeedsAttention
        runs={stuck}
        failed={!board.data && Boolean(board.error)}
        onOpenRun={onOpenRun}
        onChanged={() => {
          refresh();
          board.refresh();
        }}
      />

      <div className="stat-grid">
        <Stat
          label={STAT_LABEL.topics}
          value={figure('topics', topicCount('suggested'))}
          sub="awaiting your pick"
        />
        <Stat
          label={STAT_LABEL.articles}
          value={figure('articles', activeArticles)}
          sub={
            stale('articles')
              ? 'not loaded'
              : `${waiting} awaiting publish approval · ${failed} failed`
          }
        />
        <Stat
          label={STAT_LABEL.agents}
          value={figure('runningSessions', data.runningSessions)}
          sub={
            stale('settings')
              ? 'worker state not loaded'
              : data.workerEnabled
                ? 'worker enabled'
                : 'worker PAUSED'
          }
        />
        <Stat
          label={STAT_LABEL.spend}
          value={figure('usage30d', fmtCost(data.usage30d.costUsd))}
          sub={
            stale('usage30d')
              ? 'not loaded'
              : `${data.usage30d.runs} runs · ${fmtTokens(data.usage30d.tokensInput)} in / ${fmtTokens(data.usage30d.tokensOutput)} out`
          }
        />
      </div>

      <div className="section">
        <div className="section-head">
          <h2>Recent agent sessions</h2>
          <button type="button" className="btn secondary" onClick={onOpenSessions}>
            All sessions
          </button>
        </div>
        <div className="card table-scroll" tabIndex={0} role="region" aria-label="Recent agent sessions">
          <table>
            <thead>
              <tr>
                <th>Agent</th>
                <th>Article</th>
                <th>Status</th>
                <th>Summary</th>
                <th>Model</th>
                <th>Cost</th>
                <th>Elapsed</th>
                <th>Started</th>
              </tr>
            </thead>
            <tbody>
              {data.recentSessions.map((s) => (
                <tr key={s.id}>
                  <td className="mono">{s.agent}</td>
                  <td>{s.article_title ?? (s.scout_run_id ? 'topic search' : '—')}</td>
                  <td>
                    <Badge value={s.status} />
                  </td>
                  <td className="muted" style={{ maxWidth: 320 }}>
                    {s.error ?? s.summary ?? '…'}
                  </td>
                  <td className="mono muted">{s.model ?? '—'}</td>
                  <td className="mono">{fmtCost(s.cost_usd)}</td>
                  <td>
                    {/* Against the budget its stage runs under, so a run that
                        went 2702 minutes cannot read as an ordinary duration. */}
                    <Elapsed
                      seconds={elapsedSeconds(s.started_at, s.ended_at)}
                      budgetSeconds={sessionBudgetSeconds(s, board.data?.budgets ?? null)}
                      status={s.status}
                    />
                  </td>
                  <td className="muted">{fmtTime(s.started_at)}</td>
                </tr>
              ))}
              {data.recentSessions.length === 0 && (
                <tr>
                  <td colSpan={8} className="muted">
                    {stale('recentSessions')
                      ? 'Recent sessions could not be loaded - the figures above are unaffected.'
                      : 'No sessions yet — run the topic scout from the Topics tab.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="scroll-hint">
          The table scrolls sideways for model, cost, elapsed and started - drag it, or focus it and
          use the arrow keys.
        </p>
      </div>
    </>
  );
}

/** The groups the stuck surface splits into, in the order they are read. */
const STUCK_GROUPS: Array<{ key: string; title: string; match: (run: StuckRun) => boolean }> = [
  {
    key: 'timed_out',
    title: 'Timed out - stopped by the stage budget',
    match: (run) => run.status === 'timed_out',
  },
  {
    key: 'stalled',
    title: 'Stalled - the worker holding the claim stopped reporting',
    match: (run) => run.status !== 'timed_out' && Boolean(run.lease_expired),
  },
  {
    key: 'running',
    title: 'Running long - past the soft bound, nothing has stopped it',
    match: (run) => run.status !== 'timed_out' && !run.lease_expired,
  },
];

/**
 * Worst first, and stable: the surface polls every few seconds, and a row that
 * re-sorts between aiming and clicking is how an operator stops the wrong run.
 * Elapsed time only grows, so this order does not churn; the article id breaks
 * the ties the agent's own ordering would otherwise leave free.
 */
const byLongestRunning = (a: StuckRun, b: StuckRun): number =>
  (b.elapsed_seconds ?? 0) - (a.elapsed_seconds ?? 0) || a.article_id.localeCompare(b.article_id);

/**
 * Stuck / timed out, above the stat row. A run that has wedged is the only
 * thing on this tab that will not resolve itself, and the panel's whole
 * failure mode was that it read the same as a healthy one: a 2702-minute
 * session sat in the sessions table with an error of "…" and no way out.
 *
 * `runs` is the derived list, absent only until the article list has loaded
 * once. A list that could not be loaded at all is reported as unknown rather
 * than as an all-clear the panel never checked.
 */
function NeedsAttention({
  runs,
  failed,
  onOpenRun,
  onChanged,
}: {
  runs?: StuckRun[];
  failed: boolean;
  onOpenRun?: (articleId: string) => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  /** Every run this surface has stopped, and the line reporting the last one. */
  const [stoppedIds, setStoppedIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ articleId: string; text: string } | null>(null);

  /**
   * A single row is stopped on the click, with no confirmation in front of it:
   * a dialog on every row teaches the operator to dismiss dialogs, where a
   * line that names what was hit and links back into it makes a mis-click both
   * obvious and cheap to undo. Multi-row stops would be the case for a prompt;
   * this surface has none.
   */
  const stop = async (run: StuckRun) => {
    setBusy(run.article_id);
    setError(null);
    // The notice reports the last thing that happened, so it gives way to
    // whatever this click turns out to be - another stop, or its failure.
    setNotice(null);
    try {
      // The agent's own answer for "the stage has been asked to stop but has
      // not let go yet", under either of the names it has carried.
      const res = await api<{ cancelling?: boolean; pending?: boolean }>(
        `/api/articles/${run.article_id}/cancel`,
        { method: 'POST' },
      );
      // The hold is per run, not one slot: triaging three wedged runs in a row
      // must not put the first one's control back as if it had never been hit.
      setStoppedIds((ids) => (ids.includes(run.article_id) ? ids : [...ids, run.article_id]));
      setNotice({
        articleId: run.article_id,
        text: stoppedNotice(run.title, Boolean(res?.cancelling ?? res?.pending)),
      });
      track(EVENTS.articleActioned, {
        action: 'cancel',
        article_id: run.article_id,
        stage: run.stage ?? undefined,
        status: run.status,
        surface: SURFACES.overviewStuck,
      });
      onChanged();
    } catch (e) {
      captureError(e, { action: ACTIONS.articleCancel, article_id: run.article_id, surface: SURFACES.overviewStuck });
      setError(toApiError(e));
    } finally {
      setBusy(null);
    }
  };

  const open = (run: StuckRun) => {
    track(EVENTS.stuckRunOpened, {
      article_id: run.article_id,
      stage: run.stage ?? undefined,
      status: run.status,
      surface: SURFACES.overviewStuck,
    });
    onOpenRun?.(run.article_id);
  };

  /**
   * The way back in from the stop notice. The run has usually left the surface
   * by then - the stop is what took it off - so it is opened by id, and the
   * triage event still reports it rather than going unrecorded.
   */
  const openStopped = (articleId: string) => {
    const run = runs?.find((r) => r.article_id === articleId);
    if (run) return open(run);
    track(EVENTS.stuckRunOpened, { article_id: articleId, surface: SURFACES.overviewStuck });
    onOpenRun?.(articleId);
  };

  // Nothing loaded and nothing failed is the first poll, not an all-clear.
  if (!runs && !failed) return <NeedsAttentionSkeleton />;

  if (failed) {
    return (
      <section className="attn neutral" aria-label="Stuck or timed out runs">
        <div className="attn-head">
          <h2>Stuck / timed out</h2>
        </div>
        <p className="attn-empty">
          The article list could not be read this time - this surface is unknown, not clear.
        </p>
      </section>
    );
  }

  if (!runs || runs.length === 0) {
    return (
      <section className="attn calm" aria-label="Stuck or timed out runs">
        <div className="attn-head">
          <h2>Stuck / timed out</h2>
          <span className="spacer" />
          <span className="badge green">all clear</span>
        </div>
        <p className="attn-empty">
          No run is past the soft bound of its stage budget, and nothing has been stopped by it.
        </p>
      </section>
    );
  }

  return (
    <section className="attn" aria-label="Stuck or timed out runs">
      <div className="attn-head">
        <h2>Stuck / timed out</h2>
        <span className="spacer" />
        <span className="badge red">
          {runs.length} run{runs.length === 1 ? '' : 's'} need{runs.length === 1 ? 's' : ''} you
        </span>
      </div>
      <ApiErrorBanner error={error} />
      {notice && (
        <div className="attn-toast" role="status">
          <span className="line">{notice.text}</span>
          <button type="button" className="btn ghost" onClick={() => openStopped(notice.articleId)}>
            Open run to re-run
          </button>
          <button type="button" className="btn ghost x" onClick={() => setNotice(null)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}
      {STUCK_GROUPS.map((group) => {
        const rows = runs.filter(group.match).sort(byLongestRunning);
        if (rows.length === 0) return null;
        return (
          <div className="attn-group" key={group.key}>
            <h3>{group.title}</h3>
            {rows.map((run) => (
              <StuckRow
                key={run.session_id ?? run.article_id}
                run={run}
                busy={busy === run.article_id}
                stopping={stoppedIds.includes(run.article_id)}
                onOpen={() => open(run)}
                onStop={() => void stop(run)}
              />
            ))}
          </div>
        );
      })}
    </section>
  );
}

function StuckRow({
  run,
  busy,
  stopping,
  onOpen,
  onStop,
}: {
  run: StuckRun;
  busy: boolean;
  /** This row is the one the surface just stopped, and is waiting to let go. */
  stopping: boolean;
  onOpen: () => void;
  onStop: () => void;
}) {
  const budget = run.budget_seconds;
  const minutes = budgetMinutes(budget);
  // A run whose elapsed time is on no payload the panel holds still has a band:
  // one the budget stopped is over it by definition, and a live one would not
  // be on this surface unless it were at least at the soft bound.
  const band: ElapsedBand =
    run.elapsed_seconds === null
      ? run.status === 'timed_out'
        ? 'over'
        : 'warn'
      : elapsedBand(run.elapsed_seconds, budget, run.status);
  const ran = run.elapsed_seconds === null ? null : fmtSeconds(run.elapsed_seconds);
  const running = run.status === 'running';
  // State-gated: a run the budget already stopped has nothing left to stop, so
  // most rows carry no destructive target at all.
  const stoppable = isStoppable(run.status);
  const lapsed = ran ? `Running ${ran} on a lapsed claim` : 'Its claim has lapsed';
  // A stopped run whose session has aged out of the window carries no duration
  // at all, so the row says when it stopped instead of printing only a dash:
  // the stop time is the part of its clock the reaper leaves on the article.
  const stopped = ran === null && run.stopped_at ? ` Stopped ${fmtTime(run.stopped_at)}.` : '';
  const why =
    run.status === 'timed_out'
      ? `${timedOutSentence(budget, { error: run.error, elapsedSeconds: run.elapsed_seconds })}${stopped}`
      : run.lease_expired
        ? `${lapsed} - nothing is renewing it, and the agent's next sweep puts it back in the queue.`
        : band === 'over'
          ? `Still running${ran ? ` ${ran}` : ''} into a ${minutes} minute budget - nothing has stopped it.`
          : `Past half of its ${minutes} minute budget and still running.`;

  return (
    <div className="attn-row">
      <div className="who">
        <div className="agent">
          {running && <span className="live" aria-hidden="true" />} {run.agent ?? 'agent unknown'}
          {run.stage ? ` · ${run.stage}` : ''}
        </div>
        <div className="title">{run.title}</div>
        <div className="why">{why}</div>
      </div>
      <div className="clock">
        <Elapsed
          seconds={run.elapsed_seconds}
          budgetSeconds={budget}
          status={run.status}
          meter
        />
      </div>
      <div className="status">
        <Badge value={run.status} />
      </div>
      <div className="acts">
        {/* The visible label is the same on every row, so the accessible name
            carries the run - a list of identical "Open run" buttons is
            unusable read out on its own. */}
        <button type="button" className="btn" aria-label={`Open run: ${run.title}`} onClick={onOpen}>
          Open run
        </button>
        {stoppable && (
          // Persistent, never hover-revealed, and held off the benign link by
          // its own margin: a destructive control that materialises under the
          // pointer, or sits a thumb's width from "Open run", is the mis-click.
          <button
            type="button"
            className="btn danger"
            // A stage that has been asked to stop lets go asynchronously, and
            // the stuck payload cannot say so: the surface holds its own
            // control rather than inviting the same stop a second time.
            disabled={busy || stopping}
            aria-label={`${stopControlLabel(run.status)}: ${run.title}`}
            title={stopControlHint(run.status)}
            onClick={onStop}
          >
            <span aria-hidden="true">⊘</span>
            {busy || stopping ? 'Stopping…' : stopControlLabel(run.status)}
          </button>
        )}
      </div>
    </div>
  );
}

/** First load: the stuck surface and the stat tiles, each sized to what replaces it. */
function OverviewSkeleton() {
  return (
    <>
      <NeedsAttentionSkeleton />
      <div className="stat-grid" aria-busy="true">
        {Object.entries(STAT_LABEL).map(([key, label]) => (
          <div className="card" key={key}>
            <h3>{label}</h3>
            <span className={key === 'spend' ? 'skel num wide' : 'skel num'} />
            <span className="skel line" />
          </div>
        ))}
      </div>
    </>
  );
}

/**
 * The stuck surface's first load. Sized to the real surface - 44px buttons,
 * ~20px badges - so the content that arrives does not shove the stat row down
 * the page.
 */
function NeedsAttentionSkeleton() {
  return (
    <section className="attn neutral" aria-label="Stuck or timed out runs" aria-busy="true">
      <div className="attn-head">
        <h2>Stuck / timed out</h2>
        <span className="spacer" />
        <span className="skel head-badge" />
      </div>
      <div className="attn-group">
        {[0, 1].map((i) => (
          <div className="attn-row" key={i}>
            <div className="who">
              <span className="skel agent-line" />
              <span className="skel title-line" />
              <span className="skel why-line" />
            </div>
            <div className="clock">
              <span className="skel clock-line" />
            </div>
            <div className="status">
              <span className="skel status-pill" />
            </div>
            <div className="acts">
              <span className="skel act-button" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const ENVIRONMENT_CLASS: Record<SiteEnvironment, string> = { production: 'prod', development: 'dev' };

/** Each site's mark, by the site id GET /api/platforms sends. */
const SITE_MARKS: Readonly<Record<string, string>> = {
  sleekdrops: sleekdropsMark,
  peakodds: puntergangLogo,
};

/** The site the tab is on: its mark, name and editions, and links to its two deployed copies. */
function SiteCard({ platform }: { platform: PlatformInfo }) {
  const editions = editionsLine(platform.editions);
  const mark = SITE_MARKS[platform.id];
  return (
    <section className="site-card" aria-labelledby="site-card-name">
      <div className="site-id">
        <span className="site-logo" aria-hidden="true">
          {mark ? <img src={mark} alt="" width={38} height={34} /> : platform.name.charAt(0)}
        </span>
        <div>
          <h2 id="site-card-name">{platform.name}</h2>
          {editions && <p className="lab">{editions}</p>}
        </div>
      </div>
      <div className="env-links">
        {siteLinkList(platform.links).map((link) => (
          <EnvLink key={link.environment} siteName={platform.name} {...link} />
        ))}
      </div>
    </section>
  );
}

/**
 * One deployed copy of the site. With no address configured it is a plain
 * box saying so - never a dead or guessed link.
 */
function EnvLink({
  siteName,
  environment,
  url,
  branch,
}: SiteLink & { siteName: string; environment: SiteEnvironment }) {
  const tag = (
    <span className="env-tag">
      <i aria-hidden="true" />
      {SITE_ENVIRONMENT_LABEL[environment]}
    </span>
  );
  const deploys = <span className="env-branch">Deploys from {branch}</span>;
  if (!url) {
    return (
      <div className="env-link off">
        <span className="env-top">{tag}</span>
        <span className="env-host">Not configured</span>
        {deploys}
      </div>
    );
  }
  return (
    <a
      className={`env-link ${ENVIRONMENT_CLASS[environment]}`}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={siteLinkLabel(siteName, environment, url)}
    >
      <span className="env-top">
        {tag}
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
        </svg>
      </span>
      <span className="env-host">{bareHost(url)}</span>
      {deploys}
    </a>
  );
}
