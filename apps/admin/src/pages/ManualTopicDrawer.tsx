import { useEffect, useMemo, useRef, useState } from 'react';
import { ACTIONS, EVENTS, SURFACES, captureError, track } from '../analytics';
import type { ManualTopicPayload, ReferenceMaterial, Topic, TopicReply } from '../api';
import {
  MANUAL_TOPIC_PATH,
  api,
  apiUpload,
  findEdition,
  isoToZonedInput,
  topicApprovePath,
  topicHeroImagePath,
  zonedInputToIso,
} from '../api';
import { toApiError, type ApiError } from '../api-error';
import {
  ApiErrorBanner,
  BusyButton,
  ConfirmDialog,
  Drawer,
  Field,
  Notice,
  ToneBadge,
  type ToneBadgeValue,
} from '../components';
import { plural } from '../format';
import { formatBytes } from '../hero-image';
import { HeroImageField } from '../HeroImageField';
import { useAction, usePlatform } from '../hooks';

const MAX_REFERENCES = 5;
const MAX_REFERENCE_BYTES = 2 * 1024 * 1024;

/** The pill that marks an operator-authored topic wherever it is listed. */
export const MANUAL_BADGE: ToneBadgeValue = { tone: 'violet', label: 'Manual' };

/**
 * The drawer reports its own outcomes - a save can fail on its hero image alone
 * and an approval tracks two events - so it takes only useAction's one-at-a-time
 * turn (runExclusive), and has nothing to refresh after it.
 */
const NO_REFRESH = (): void => undefined;

interface FileRef {
  name: string;
  content: string;
  size: number;
}

/** The brief was saved, but its hero image upload or removal was not. */
class HeroImageNotSavedError extends Error {
  constructor(cause: unknown) {
    super('Topic saved, but the hero image did not.', { cause });
    this.name = 'HeroImageNotSavedError';
  }
}

/** Why the last save or approval did not finish. */
type Failure = { kind: 'request'; error: ApiError } | { kind: 'hero-image' };

const failureOf = (e: unknown): Failure =>
  e instanceof HeroImageNotSavedError ? { kind: 'hero-image' } : { kind: 'request', error: toApiError(e) };

/** The manual topic capture drawer: draft-first, with a separate confirmed
 *  "Approve & start now" path. Reused for both creating and editing a draft. */
export function ManualTopicDrawer({
  editing,
  onClose,
  onSaved,
  returnFocus,
}: {
  editing: Topic | null;
  onClose: () => void;
  onSaved: (message: string) => void;
  /** Where focus goes on close when the control that opened the drawer is gone. */
  returnFocus?: () => HTMLElement | null;
}) {
  const platform = usePlatform();
  const submission = useAction(NO_REFRESH);
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [category, setCategory] = useState<string>(platform.categories[0] ?? '');
  const [postType, setPostType] = useState<string>(platform.post_types[0] ?? '');
  const [editionId, setEditionId] = useState<string>(platform.editions[0]?.id ?? '');
  // Wall time in the edition's zone, as the datetime-local input holds it.
  const [eventStart, setEventStart] = useState('');
  const [files, setFiles] = useState<FileRef[]>([]);
  const [pastes, setPastes] = useState<string[]>([]);
  // Hero image: picked now, uploaded once the draft row exists to hang it off.
  const [heroFile, setHeroFile] = useState<File | null>(null);
  const [heroUrl, setHeroUrl] = useState<string | null>(null);
  const [heroAlt, setHeroAlt] = useState('');
  const [heroRemoved, setHeroRemoved] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [titleTouched, setTitleTouched] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // The saved draft id - set after a successful "Save as draft" (success state)
  // or captured when editing, so the success-state actions can approve it.
  const [savedId, setSavedId] = useState<string | null>(null);
  const [savedAsDraft, setSavedAsDraft] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    setTitle(editing.title);
    setInstructions(editing.instructions ?? '');
    setCategory(editing.category);
    setPostType(editing.post_type);
    setEditionId(editing.edition_id);
    setEventStart(
      isoToZonedInput(editing.event_starts_at, findEdition(platform, editing.edition_id)?.time_zone ?? 'UTC'),
    );
    setFiles(
      (editing.research_notes ?? []).map((r) => ({
        name: r.name,
        content: r.content,
        size: new Blob([r.content]).size,
      })),
    );
    setHeroUrl(editing.hero_image_url);
    setHeroAlt(editing.hero_alt ?? '');
    setHeroFile(null);
    setHeroRemoved(false);
    setSavedId(editing.id);
  }, [editing]);

  const nonEmptyPastes = useMemo(() => pastes.filter((p) => p.trim() !== ''), [pastes]);
  const referenceCount = files.length + nonEmptyPastes.length;
  const edition = findEdition(platform, editionId);
  const timeZone = edition?.time_zone ?? 'UTC';
  const eventStartsAt = eventStart ? zonedInputToIso(eventStart, timeZone) : null;
  const eventInvalid = eventStart !== '' && eventStartsAt === null;
  const titleInvalid = titleTouched && title.trim() === '';
  const formValid = title.trim() !== '' && !fileError && !eventInvalid;
  const issues = (titleInvalid ? 1 : 0) + (fileError ? 1 : 0) + (eventInvalid ? 1 : 0);
  const submitting = submission.busy;
  const busy = submitting !== null;

  const buildReferences = (): ReferenceMaterial[] => [
    ...files.map((f) => ({ name: f.name, content: f.content })),
    ...nonEmptyPastes.map((content, i) => ({ name: `reference-${i + 1}.md`, content })),
  ];

  const readFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setFileError(null);
    const incoming = [...fileList];
    const accepted: FileRef[] = [];
    for (const file of incoming) {
      if (!file.name.toLowerCase().endsWith('.md')) {
        setFileError(`${file.name}: only .md files are accepted`);
        continue;
      }
      if (file.size > MAX_REFERENCE_BYTES) {
        setFileError(`${file.name}: exceeds the 2 MB limit`);
        continue;
      }
      if (files.length + nonEmptyPastes.length + accepted.length >= MAX_REFERENCES) {
        setFileError(`At most ${MAX_REFERENCES} reference materials`);
        break;
      }
      const content = await file.text();
      accepted.push({ name: file.name, content, size: file.size });
    }
    if (accepted.length > 0) setFiles((prev) => [...prev, ...accepted]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeFile = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
    setFileError(null);
  };

  const addPaste = () => {
    if (referenceCount >= MAX_REFERENCES) {
      setFileError(`At most ${MAX_REFERENCES} reference materials`);
      return;
    }
    setPastes((prev) => [...prev, '']);
  };

  const resetForm = () => {
    setTitle('');
    setInstructions('');
    setCategory(platform.categories[0] ?? '');
    setPostType(platform.post_types[0] ?? '');
    setEditionId(platform.editions[0]?.id ?? '');
    setEventStart('');
    setFiles([]);
    setPastes([]);
    setHeroFile(null);
    setHeroUrl(null);
    setHeroAlt('');
    setHeroRemoved(false);
    setFileError(null);
    setTitleTouched(false);
    setFailure(null);
    setSavedId(null);
    setSavedAsDraft(false);
  };

  /** Structural shape of the brief - counts and enums, never the prose itself. */
  const briefShape = () => ({
    mode: savedId ? 'edit' : 'create',
    category,
    post_type: postType,
    edition_id: editionId,
    event_bound: eventStartsAt !== null,
    reference_count: referenceCount,
    instructions_provided: instructions.trim() !== '',
    hero_image_provided: Boolean(heroFile ?? heroUrl),
  });

  /**
   * Put the picked image on the saved row, or drop the one that was there. The
   * upload needs a topic id, which is why it can't happen at drop time - and
   * why a failure here is reported apart, so the operator knows the brief itself landed.
   */
  const syncHeroImage = async (topicId: string): Promise<void> => {
    try {
      if (heroFile) {
        const { topic } = await apiUpload<TopicReply>(topicHeroImagePath(topicId), {
          file: heroFile,
        });
        setHeroUrl(topic.hero_image_url);
        setHeroFile(null);
      } else if (heroRemoved) {
        await api(topicHeroImagePath(topicId), { method: 'DELETE' });
        setHeroRemoved(false);
      }
    } catch (e) {
      throw new HeroImageNotSavedError(e);
    }
  };

  /** Create or update the draft and returns its id. */
  const saveDraft = async (): Promise<string> => {
    const payload: ManualTopicPayload = {
      ...(savedId ? { id: savedId } : {}),
      title: title.trim(),
      instructions: instructions.trim(),
      category,
      post_type: postType,
      edition_id: editionId,
      ...(eventStartsAt ? { event_starts_at: eventStartsAt } : {}),
      hero_alt: heroAlt.trim(),
      references: buildReferences(),
    };
    const { topic } = await api<TopicReply>(MANUAL_TOPIC_PATH, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setSavedId(topic.id);
    await syncHeroImage(topic.id);
    return topic.id;
  };

  const onSaveDraft = () => {
    if (!formValid) {
      setTitleTouched(true);
      return;
    }
    void submission.runExclusive('draft', async () => {
      setFailure(null);
      const shape = briefShape();
      try {
        await saveDraft();
        track(EVENTS.manualTopicSaved, { ...shape, action: 'draft' });
        setSavedAsDraft(true);
      } catch (e) {
        captureError(e, { action: ACTIONS.manualTopicDraft, surface: SURFACES.manualDrawer });
        setFailure(failureOf(e));
      }
    });
  };

  /** Confirmed "Approve & start now": save then fire the generation run. */
  const onConfirmApprove = () => {
    setConfirmOpen(false);
    void submission.runExclusive('approve', async () => {
      setFailure(null);
      const shape = briefShape();
      try {
        const id = savedAsDraft && savedId ? savedId : await saveDraft();
        track(EVENTS.manualTopicSaved, { ...shape, action: 'approve', topic_id: id });
        await api(topicApprovePath(id), { method: 'POST' });
        track(EVENTS.topicApproved, {
          count: 1,
          source: 'manual',
          surface: SURFACES.manualDrawer,
          topic_id: id,
        });
        onSaved(`Topic approved - “${title.trim()}” is now generating.`);
      } catch (e) {
        captureError(e, { action: ACTIONS.manualTopicApprove, surface: SURFACES.manualDrawer });
        setFailure(failureOf(e));
      }
    });
  };

  const requestError = failure?.kind === 'request' ? failure.error : null;

  return (
    <>
      <Drawer
        title={editing ? 'Edit draft topic' : 'New manual topic'}
        badge={<ToneBadge value={MANUAL_BADGE} />}
        intro="Hand off a specific topic to the article agents, with your own instructions and reference material. Saved as a draft first - nothing generates until you approve it."
        // The confirm above the drawer takes Escape and the overlay press while it is open.
        busy={busy || confirmOpen}
        onClose={onClose}
        returnFocus={returnFocus}
        className="manual-topic-drawer"
        footer={
          savedAsDraft ? undefined : (
            <>
              <ApiErrorBanner error={requestError} />
              <span className={`foot-status${issues > 0 ? ' has-issue' : ''}`} role="status">
                {issues > 0 ? `${plural(issues, 'issue')} to fix` : ''}
              </span>
              <div className="action-group">
                <button type="button" className="btn secondary" onClick={onClose} disabled={busy}>
                  Cancel
                </button>
                <BusyButton
                  className="btn secondary"
                  busy={submitting === 'approve'}
                  busyLabel="Starting…"
                  disabled={!formValid || busy}
                  onClick={() => setConfirmOpen(true)}
                >
                  Approve &amp; start now
                </BusyButton>
                <BusyButton
                  className="btn"
                  busy={submitting === 'draft'}
                  busyLabel="Saving draft…"
                  disabled={!formValid || busy}
                  onClick={onSaveDraft}
                >
                  Save as draft
                </BusyButton>
              </div>
            </>
          )
        }
      >
        {savedAsDraft ? (
          <div className="saved-view">
            <Notice tone="ok">
              <strong>Draft topic saved</strong>“{title.trim()}” is waiting in Draft manual topics. Approve it
              to create the article and start research.
            </Notice>
            <ApiErrorBanner error={requestError} />
            <div className="saved-actions">
              <BusyButton
                className="btn"
                busy={submitting === 'approve'}
                busyLabel="Approving…"
                disabled={busy}
                onClick={() => setConfirmOpen(true)}
              >
                Approve &amp; generate
              </BusyButton>
              <button type="button" className="btn secondary" disabled={busy} onClick={resetForm}>
                Add another
              </button>
              <button type="button" className="btn secondary" disabled={busy} onClick={onClose}>
                View in Topics
              </button>
            </div>
          </div>
        ) : (
          <>
            {failure?.kind === 'hero-image' && <Notice tone="warn">Topic saved, but the hero image did not.</Notice>}

            <Field
              id="mt-title"
              label={
                <>
                  Topic / title <span className="req">REQUIRED</span>{' '}
                  <span className="count">{title.length}</span>
                </>
              }
              error={titleInvalid ? 'Give the piece a topic or title.' : undefined}
            >
              {(control) => (
                <input
                  {...control}
                  className="input"
                  placeholder="e.g. Best budget standing desks for small apartments (2026)"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onBlur={() => setTitleTouched(true)}
                />
              )}
            </Field>

            <Field
              id="mt-instructions"
              label={
                <>
                  Instructions for the agents <span className="opt">OPTIONAL</span>
                </>
              }
              hint="The researcher and writer treat this as authoritative — higher priority than their generic guidance."
            >
              {(control) => (
                <textarea
                  {...control}
                  className="textarea"
                  placeholder="What angle to take, who the buyer is, products or facts to include, anything to avoid…"
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                />
              )}
            </Field>

            <div className="mt-selects">
              <Field id="mt-category" label="Category">
                {(control) => (
                  <select
                    {...control}
                    className="select"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                  >
                    {platform.categories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field id="mt-posttype" label="Post type">
                {(control) => (
                  <select
                    {...control}
                    className="select"
                    value={postType}
                    onChange={(e) => setPostType(e.target.value)}
                  >
                    {platform.post_types.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field id="mt-edition" label="Edition">
                {(control) => (
                  <select
                    {...control}
                    className="select"
                    value={editionId}
                    disabled={platform.editions.length < 2}
                    onChange={(e) => setEditionId(e.target.value)}
                  >
                    {platform.editions.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>

            <Field
              id="mt-event"
              label={
                <>
                  Event start <span className="opt">OPTIONAL</span>
                </>
              }
              hint={`Event time is in ${timeZone}, the ${edition?.name ?? 'edition'} time zone. Set it only for a piece tied to a fixture: no stage starts within 6 hours of kick-off, and once it has passed the piece is not published and is marked Expired.`}
              error={eventInvalid ? 'Give a full date and time.' : undefined}
            >
              {(control) => (
                <input
                  {...control}
                  type="datetime-local"
                  className="input"
                  value={eventStart}
                  onChange={(e) => setEventStart(e.target.value)}
                />
              )}
            </Field>

            <HeroImageField
              id="mt-hero"
              url={heroUrl}
              file={heroFile}
              alt={heroAlt}
              busy={busy}
              onPick={(picked) => {
                setHeroFile(picked);
                setHeroRemoved(false);
              }}
              onRemove={() => {
                if (heroUrl) setHeroRemoved(true);
                setHeroUrl(null);
                setHeroFile(null);
              }}
              onAltChange={setHeroAlt}
              hint="Uploaded when you save the draft and carried onto the article on approval. With one attached the image agent stands down - it only goes looking when you haven't supplied a photo."
            />

            <Field
              id="mt-references"
              label={
                <>
                  Reference materials <span className="opt">OPTIONAL</span>{' '}
                  <span className="count">
                    {referenceCount}/{MAX_REFERENCES}
                  </span>
                </>
              }
              error={fileError ?? undefined}
            >
              {(control) => (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".md,text/markdown"
                    multiple
                    hidden
                    onChange={(e) => readFiles(e.target.files)}
                  />

                  {files.length === 0 ? (
                    <button
                      {...control}
                      type="button"
                      className={`dropzone${fileError ? ' invalid' : ''}`}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <div className="dz-main">
                        <b>Upload .md files</b> of research and references
                      </div>
                      <div className="dz-sub">Up to {MAX_REFERENCES} files, 2 MB each</div>
                    </button>
                  ) : (
                    <>
                      <div className="file-chips">
                        {files.map((f, i) => (
                          <div className="file-chip" key={`${f.name}-${i}`}>
                            <div className="fc-icon" aria-hidden="true">
                              MD
                            </div>
                            <div className="fc-body">
                              <div className="fc-name">{f.name}</div>
                              <div className="fc-meta">
                                <span className="ok">
                                  <span aria-hidden="true">✓</span> ready
                                </span>
                                <span>{formatBytes(f.size)}</span>
                              </div>
                            </div>
                            <button
                              type="button"
                              className="fc-remove"
                              aria-label={`Remove ${f.name}`}
                              onClick={() => removeFile(i)}
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                      {referenceCount < MAX_REFERENCES && (
                        <div className="add-file-row">
                          <button
                            {...control}
                            type="button"
                            className="btn ghost small"
                            onClick={() => fileInputRef.current?.click()}
                          >
                            <span aria-hidden="true">+</span> Add another file
                          </button>
                        </div>
                      )}
                    </>
                  )}

                  <div className="or-row">
                    <span>Or paste markdown inline</span>
                  </div>

                  {pastes.map((value, i) => {
                    const name = `reference-${i + 1}.md`;
                    return (
                      <div className="paste-card" key={i}>
                        <div className="paste-card-head">
                          <span className="pc-label">{name} · pasted</span>
                          <div className="pc-actions">
                            <button
                              type="button"
                              aria-label={`Clear ${name}`}
                              onClick={() => setPastes((p) => p.map((v, j) => (j === i ? '' : v)))}
                            >
                              Clear
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${name}`}
                              onClick={() => setPastes((p) => p.filter((_, j) => j !== i))}
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                        <textarea
                          className="paste-mono"
                          aria-label={name}
                          placeholder="# Paste your markdown research here"
                          value={value}
                          onChange={(e) => setPastes((p) => p.map((v, j) => (j === i ? e.target.value : v)))}
                        />
                      </div>
                    );
                  })}

                  <button type="button" className="paste-toggle-btn" onClick={addPaste}>
                    <span className="ptb-label">
                      <span aria-hidden="true">+</span> Paste a markdown block
                    </span>
                    <span className="ptb-chevron">inline</span>
                  </button>
                </>
              )}
            </Field>

            <div className="callout violet-callout">
              Your instructions and references are stored with the topic and injected into the researcher
              and writer as authoritative context — the agents build on them instead of starting from
              scratch.
            </div>
          </>
        )}
      </Drawer>

      {confirmOpen && (
        <ConfirmDialog
          title="Start a generation run?"
          busy={busy}
          onCancel={() => setConfirmOpen(false)}
          actions={
            <>
              <button type="button" className="btn secondary" onClick={() => setConfirmOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn" onClick={onConfirmApprove}>
                Approve &amp; start now
              </button>
            </>
          }
        >
          <p className="muted">This approves the topic and immediately starts research and writing for:</p>
          <p className="confirm-topic">“{title.trim()}”</p>
          <p className="muted">Generation runs cost tokens - approve only when the brief is ready.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
