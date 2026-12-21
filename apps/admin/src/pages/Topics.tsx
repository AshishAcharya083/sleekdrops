import { useCallback, useId, useRef, useState } from 'react';
import { ACTIONS, EVENTS, SURFACES, type ErrorAction } from '../analytics';
import type { ScoutQueueStatus, Topic, TopicList } from '../api';
import {
  SCOUT_PATH,
  SCOUT_QUEUE_PATH,
  TOPICS_APPROVE_PATH,
  TOPICS_PATH,
  TOPICS_REJECT_PATH,
  api,
  findEdition,
  fmtTime,
  topicApprovePath,
} from '../api';
import {
  ApiErrorBanner,
  Badge,
  BusyButton,
  ConfirmDialog,
  EditionEvent,
  EmptyState,
  Notice,
  ScrollTable,
  ToneBadge,
} from '../components';
import { useAction, usePlatform, usePoll } from '../hooks';
import { MANUAL_BADGE, ManualTopicDrawer } from './ManualTopicDrawer';

/** The busy key of each topic action, and the failure action its report names. */
type TopicAction = 'scout' | 'approve' | 'reject' | 'approve-draft';

const TOPIC_ERROR_ACTIONS: Record<TopicAction, ErrorAction> = {
  scout: ACTIONS.scoutRunQueue,
  approve: ACTIONS.topicApprove,
  reject: ACTIONS.topicReject,
  'approve-draft': ACTIONS.topicApprove,
};

const FAILURE_CONTEXT = { surface: SURFACES.topics };

export function Topics() {
  const platform = usePlatform();
  const { data, error, refresh } = usePoll<TopicList>(TOPICS_PATH);
  const { data: queue, refresh: refreshQueue } = usePoll<ScoutQueueStatus>(SCOUT_QUEUE_PATH);
  const refreshAll = useCallback(() => {
    refresh();
    refreshQueue();
  }, [refresh, refreshQueue]);
  const action = useAction(refreshAll);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [flash, setFlash] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingDraft, setEditingDraft] = useState<Topic | null>(null);
  const [confirmApprove, setConfirmApprove] = useState<Topic | null>(null);
  const newTopicButton = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const topics = data?.topics ?? [];
  const drafts = topics.filter((t) => t.status === 'draft' && t.source === 'manual');
  const suggested = topics.filter((t) => t.status === 'suggested');
  const others = topics.filter((t) => t.status !== 'suggested' && t.status !== 'draft');
  const busy = action.busy !== null;

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const findTopics = async () => {
    const done = await action.run('scout', () => api(SCOUT_PATH, { method: 'POST' }), {
      event: EVENTS.scoutRunQueued,
      props: { surface: SURFACES.topics },
      action: TOPIC_ERROR_ACTIONS.scout,
      context: FAILURE_CONTEXT,
    });
    if (!done) return;
    setSelected(new Set());
    setFlash('Topic search added to the queue.');
  };

  const decideSelected = async (decision: 'approve' | 'reject') => {
    const ids = [...selected];
    const path = decision === 'approve' ? TOPICS_APPROVE_PATH : TOPICS_REJECT_PATH;
    const done = await action.run(
      decision,
      () => api(path, { method: 'POST', body: JSON.stringify({ ids }) }),
      decision === 'approve'
        ? {
            event: EVENTS.topicApproved,
            props: { count: ids.length, source: 'scout', surface: SURFACES.topics },
            action: TOPIC_ERROR_ACTIONS.approve,
            context: FAILURE_CONTEXT,
          }
        : {
            event: EVENTS.topicRejected,
            props: { count: ids.length, surface: SURFACES.topics },
            action: TOPIC_ERROR_ACTIONS.reject,
            context: FAILURE_CONTEXT,
          },
    );
    if (done) setSelected(new Set());
  };

  /** The confirmed "Approve & generate" on a draft: the dialog stays open while it runs. */
  const approveDraft = async (topic: Topic) => {
    const done = await action.run(
      'approve-draft',
      () => api(topicApprovePath(topic.id), { method: 'POST' }),
      {
        event: EVENTS.topicApproved,
        props: { count: 1, source: 'manual', surface: SURFACES.draftRow, topic_id: topic.id },
        action: TOPIC_ERROR_ACTIONS['approve-draft'],
        context: FAILURE_CONTEXT,
      },
    );
    setConfirmApprove(null);
    if (!done) return;
    setSelected(new Set());
    setFlash(`Topic approved - “${topic.title}” is now generating.`);
  };

  const editionEvent = (t: Topic) => (
    <EditionEvent
      editionId={t.edition_id}
      edition={findEdition(platform, t.edition_id)}
      eventStartsAt={t.event_starts_at}
    />
  );

  const openNew = () => {
    setEditingDraft(null);
    setDrawerOpen(true);
  };

  const openEdit = (topic: Topic) => {
    setEditingDraft(topic);
    setDrawerOpen(true);
  };

  return (
    <div className="topics">
      <div className="topics-toolbar">
        <div className="tb-group tb-make">
          <button ref={newTopicButton} type="button" className="btn secondary" disabled={busy} onClick={openNew}>
            <svg className="line-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            New manual topic
          </button>
          <BusyButton
            className="btn accent"
            busy={action.busy === 'scout'}
            busyLabel="Starting…"
            disabled={busy}
            onClick={() => void findTopics()}
          >
            Find new trending topics
          </BusyButton>
        </div>
        <div className="tb-group tb-select">
          <span className="sel-count" role="status">
            {selected.size} selected
          </span>
          <BusyButton
            className="btn"
            busy={action.busy === 'approve'}
            busyLabel="Approving…"
            disabled={selected.size === 0 || busy}
            onClick={() => void decideSelected('approve')}
          >
            Approve <span aria-hidden="true">→</span> write articles
          </BusyButton>
          <BusyButton
            className="btn danger"
            busy={action.busy === 'reject'}
            busyLabel="Rejecting…"
            disabled={selected.size === 0 || busy}
            onClick={() => void decideSelected('reject')}
          >
            Reject
          </BusyButton>
        </div>
      </div>

      <ApiErrorBanner error={error} />
      <ApiErrorBanner error={action.error} />
      {flash && <Notice tone="ok">{flash}</Notice>}
      {queue && (queue.running > 0 || queue.queued > 0) && (
        <Notice tone="ok">
          Topic discovery is {queue.running > 0 ? 'searching now' : 'waiting to start'}
          {queue.queued > 0 &&
            ` · ${queue.queued} ${queue.queued === 1 ? 'search' : 'searches'} queued`}
        </Notice>
      )}

      {drafts.length > 0 && (
        <section className="section" aria-labelledby={`${headingId}-drafts`}>
          <h2 id={`${headingId}-drafts`}>Draft manual topics ({drafts.length})</h2>
          <div className="card topic-list">
            {drafts.map((t) => (
              <div className="draft-row" key={t.id}>
                <div className="draft-main">
                  <div className="topic-title">
                    {t.title}
                    <ToneBadge value={MANUAL_BADGE} />
                    <Badge value="draft" />
                  </div>
                  <div className="edition-line">{editionEvent(t)}</div>
                  {t.instructions && <p className="draft-instructions">{t.instructions}</p>}
                  {(t.research_notes.length > 0 || t.hero_image_url) && (
                    <div className="draft-attach">
                      {t.research_notes.length > 0 && (
                        <span>
                          {t.research_notes.length} reference{t.research_notes.length > 1 ? 's' : ''}
                        </span>
                      )}
                      {t.hero_image_url && <span>hero image</span>}
                    </div>
                  )}
                </div>
                <span className="topic-when">{fmtTime(t.created_at)}</span>
                <div className="acts">
                  <button
                    type="button"
                    className="btn small"
                    disabled={busy}
                    aria-label={`Approve & generate ${t.title}`}
                    onClick={() => setConfirmApprove(t)}
                  >
                    Approve &amp; generate
                  </button>
                  <button
                    type="button"
                    className="btn secondary small"
                    disabled={busy}
                    aria-label={`Edit ${t.title}`}
                    onClick={() => openEdit(t)}
                  >
                    Edit
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {(data || !error) && (
        <section className="section" aria-labelledby={`${headingId}-suggested`}>
          <h2 id={`${headingId}-suggested`}>Suggested topics{data && ` (${suggested.length})`}</h2>
          {!data && <EmptyState status="loading" />}
          {data && suggested.length === 0 && (
            <EmptyState status="empty">
              <p className="muted">No suggestions waiting. Hit “Find new trending topics” to run the scout.</p>
            </EmptyState>
          )}
          {suggested.length > 0 && (
            <div className="card topic-list">
              {suggested.map((t) => (
                <label className="topic-row" key={t.id}>
                  <span className="check">
                    <input type="checkbox" checked={selected.has(t.id)} onChange={() => toggle(t.id)} />
                  </span>
                  <span className="topic-body">
                    <span className="topic-title">{t.title}</span>
                    {t.why_trending && <span className="topic-why">{t.why_trending}</span>}
                    {t.angle && <span className="topic-why">Angle: {t.angle}</span>}
                    <span className="topic-pills">
                      <Badge value={t.category} />
                      <Badge value={t.post_type} />
                      {editionEvent(t)}
                      {(t.keywords ?? []).slice(0, 5).map((k) => (
                        <ToneBadge key={k} value={{ tone: 'neutral', label: k }} />
                      ))}
                    </span>
                  </span>
                  <span className="topic-when">{fmtTime(t.created_at)}</span>
                </label>
              ))}
            </div>
          )}
        </section>
      )}

      {others.length > 0 && (
        <section className="section" aria-labelledby={`${headingId}-decided`}>
          <h2 id={`${headingId}-decided`}>Decided</h2>
          <ScrollTable label="Decided topics" stack="wide">
            <table className="decided">
              <thead>
                <tr>
                  <th>Topic</th>
                  <th>Category</th>
                  <th>Type</th>
                  <th>Edition / event</th>
                  <th>Status</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {others.map((t) => (
                  <tr key={t.id}>
                    <td className="stack-lead" data-label="Topic">
                      <span className="title-cell">
                        {t.title}
                        {t.source === 'manual' && <ToneBadge value={MANUAL_BADGE} />}
                      </span>
                    </td>
                    <td data-label="Category">{t.category}</td>
                    <td data-label="Type">{t.post_type}</td>
                    <td data-label="Edition / event">{editionEvent(t)}</td>
                    <td data-label="Status">
                      <Badge value={t.status} />
                    </td>
                    <td className="when" data-label="When">
                      {fmtTime(t.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        </section>
      )}

      {drawerOpen && (
        <ManualTopicDrawer
          editing={editingDraft}
          returnFocus={() => newTopicButton.current}
          onClose={() => setDrawerOpen(false)}
          onSaved={(message) => {
            setDrawerOpen(false);
            action.clearError();
            setFlash(message);
            refresh();
          }}
        />
      )}

      {confirmApprove && (
        <ConfirmDialog
          title="Start a generation run?"
          busy={action.busy === 'approve-draft'}
          onCancel={() => setConfirmApprove(null)}
          actions={
            <>
              <button
                type="button"
                className="btn secondary"
                disabled={action.busy === 'approve-draft'}
                onClick={() => setConfirmApprove(null)}
              >
                Cancel
              </button>
              <BusyButton
                className="btn"
                busy={action.busy === 'approve-draft'}
                busyLabel="Approving…"
                disabled={busy}
                onClick={() => void approveDraft(confirmApprove)}
              >
                Approve &amp; generate
              </BusyButton>
            </>
          }
        >
          <p className="muted">This approves the topic and immediately starts research and writing for:</p>
          <p className="confirm-topic">“{confirmApprove.title}”</p>
          <p className="muted">Generation runs cost tokens - approve only when the brief is ready.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
