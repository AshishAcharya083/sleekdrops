import { useState } from 'react';
import { ACTIONS, EVENTS } from '../analytics';
import {
  api,
  BETTING_LINKS_PATH,
  bettingLinkPath,
  fmtEventTime,
  type BettingLink,
  type BettingLinkList,
  type BettingLinkReply,
  type PlatformInfo,
} from '../api';
import type { ApiError } from '../api-error';
import {
  bettingLinkCreateBody,
  bettingLinkErrors,
  bettingLinkForm,
  bettingLinkUpdateBody,
  destinationHost,
  editionLabel,
  emptyBettingLinkForm,
  goPath,
  type BettingLinkField,
  type BettingLinkForm,
} from '../betting-links';
import {
  ApiErrorBanner,
  BusyButton,
  ConfirmDialog,
  Drawer,
  EmptyState,
  Field,
  ScrollTable,
  StaleNote,
} from '../components';
import { useAction, usePlatform, usePoll } from '../hooks';
import '../betting-links.css';

type Editor = { mode: 'add' } | { mode: 'edit'; link: BettingLink };

const SAVE = 'save';
const REMOVE = 'remove';

export function BettingLinks() {
  const platform = usePlatform();
  const { data, error, refresh } = usePoll<BettingLinkList>(BETTING_LINKS_PATH);
  const action = useAction(refresh);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [removing, setRemoving] = useState<BettingLink | null>(null);
  const links = data?.betting_links ?? [];
  const stale = data !== null && error !== null;

  const openEditor = (next: Editor) => {
    action.clearError();
    setEditor(next);
  };

  const openRemove = (link: BettingLink) => {
    action.clearError();
    setRemoving(link);
  };

  const save = async (form: BettingLinkForm) => {
    if (!editor) return;
    const saved =
      editor.mode === 'add'
        ? await action.run(
            SAVE,
            () =>
              api<BettingLinkReply>(BETTING_LINKS_PATH, {
                method: 'POST',
                body: JSON.stringify(bettingLinkCreateBody(form)),
              }),
            {
              action: ACTIONS.bettingLinkAdd,
              event: EVENTS.bettingLinkAdded,
              props: { slug: form.slug.trim(), edition_id: form.edition_id },
            },
          )
        : await action.run(
            SAVE,
            () =>
              api<BettingLinkReply>(bettingLinkPath(editor.link.slug), {
                method: 'PUT',
                body: JSON.stringify(bettingLinkUpdateBody(form)),
              }),
            {
              action: ACTIONS.bettingLinkEdit,
              event: EVENTS.bettingLinkEdited,
              props: { slug: editor.link.slug, edition_id: form.edition_id },
            },
          );
    if (saved) setEditor(null);
  };

  const remove = async (link: BettingLink) => {
    const removed = await action.run(
      REMOVE,
      () => api<void>(bettingLinkPath(link.slug), { method: 'DELETE' }),
      {
        action: ACTIONS.bettingLinkRemove,
        event: EVENTS.bettingLinkRemoved,
        props: { slug: link.slug, edition_id: link.edition_id ?? undefined },
      },
    );
    if (removed) setRemoving(null);
  };

  return (
    <>
      <ApiErrorBanner error={error} onRetry={refresh} />

      <div className="section betting-links">
        <div className="section-head">
          <h2>Betting links</h2>
          {links.length > 0 && (
            <button className="btn small" onClick={() => openEditor({ mode: 'add' })}>
              <span aria-hidden="true">+</span> Add a link
            </button>
          )}
        </div>

        {!data && !error && <EmptyState status="loading" />}

        {!data && error && (
          <EmptyState status="failed">
            <p className="muted">The betting links could not be loaded. Nothing here has changed.</p>
          </EmptyState>
        )}

        {data && links.length === 0 && (
          <EmptyState status="empty" title="No betting links yet">
            <p className="muted">Add a betting app's link to give articles a /go/ address that sends readers to it.</p>
            <button className="btn" onClick={() => openEditor({ mode: 'add' })}>
              Add a link
            </button>
          </EmptyState>
        )}

        {links.length > 0 && (
          <>
            <ScrollTable label="Betting links">
              <table className={stale ? 'stale' : undefined}>
                <thead>
                  <tr>
                    <th>Partner</th>
                    <th>Link</th>
                    <th>Destination</th>
                    <th>Edition</th>
                    <th>Updated</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {links.map((link) => (
                    <LinkRow
                      key={link.slug}
                      link={link}
                      platform={platform}
                      onEdit={() => openEditor({ mode: 'edit', link })}
                      onRemove={() => openRemove(link)}
                    />
                  ))}
                </tbody>
              </table>
            </ScrollTable>
            <p className="scroll-hint">Scroll the table sideways for the edition, the date and the actions.</p>
            <StaleNote stale={stale} />
          </>
        )}
      </div>

      {editor && (
        <LinkDrawer
          key={editor.mode === 'edit' ? editor.link.slug : 'add'}
          editor={editor}
          platform={platform}
          busy={action.busy === SAVE}
          error={action.error}
          onClose={() => setEditor(null)}
          onSave={(form) => void save(form)}
        />
      )}

      {removing && (
        <ConfirmDialog
          title={`Remove ${goPath(removing.slug)}?`}
          busy={action.busy === REMOVE}
          onCancel={() => setRemoving(null)}
          actions={
            <>
              <button className="btn secondary" onClick={() => setRemoving(null)} disabled={action.busy === REMOVE}>
                Keep it
              </button>
              <BusyButton
                className="btn danger"
                busy={action.busy === REMOVE}
                busyLabel="Removing…"
                onClick={() => void remove(removing)}
              >
                Remove
              </BusyButton>
            </>
          }
        >
          <p className="confirm-topic">{removing.partner_name}</p>
          <p className="muted">The site stops sending readers from {goPath(removing.slug)} to {destinationHost(removing.default_url)}.</p>
          <ApiErrorBanner error={action.error} />
        </ConfirmDialog>
      )}
    </>
  );
}

function LinkRow({
  link,
  platform,
  onEdit,
  onRemove,
}: {
  link: BettingLink;
  platform: PlatformInfo;
  onEdit: () => void;
  onRemove: () => void;
}) {
  // One zone for the whole column, whichever edition the row is for.
  const timesEdition = platform.editions[0] ?? null;
  return (
    <tr>
      <td>{link.partner_name}</td>
      <td className="mono">{goPath(link.slug)}</td>
      <td className="mono muted" title={link.default_url}>
        {destinationHost(link.default_url)}
      </td>
      <td>
        <span className="badge gray">{editionLabel(platform.editions, link.edition_id)}</span>
      </td>
      <td className="muted">{fmtEventTime(link.updated_at, timesEdition)}</td>
      <td>
        <div className="row link-actions">
          <button className="btn secondary small" onClick={onEdit} aria-label={`Edit ${goPath(link.slug)}`}>
            Edit
          </button>
          <button className="btn danger small" onClick={onRemove} aria-label={`Remove ${goPath(link.slug)}`}>
            Remove
          </button>
        </div>
      </td>
    </tr>
  );
}

function LinkDrawer({
  editor,
  platform,
  busy,
  error,
  onClose,
  onSave,
}: {
  editor: Editor;
  platform: PlatformInfo;
  busy: boolean;
  error: ApiError | null;
  onClose: () => void;
  onSave: (form: BettingLinkForm) => void;
}) {
  const [form, setForm] = useState<BettingLinkForm>(() =>
    editor.mode === 'edit' ? bettingLinkForm(editor.link) : emptyBettingLinkForm(platform.editions),
  );
  const [touched, setTouched] = useState<ReadonlySet<BettingLinkField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const errors = bettingLinkErrors(form, platform.editions, editor.mode);
  const shown = (field: BettingLinkField) => (submitted || touched.has(field) ? errors[field] : undefined);
  const set = (field: BettingLinkField) => (value: string) => setForm((current) => ({ ...current, [field]: value }));
  // A field left empty says nothing until a save is tried: an error appearing
  // on blur would move the footer out from under the click that caused it.
  const blur = (field: BettingLinkField) => () => {
    if (form[field].trim() !== '') setTouched((current) => new Set(current).add(field));
  };

  const submit = () => {
    setSubmitted(true);
    if (Object.keys(errors).length === 0) onSave(form);
  };

  const editing = editor.mode === 'edit';
  return (
    <Drawer
      title={editing ? `Edit ${goPath(editor.link.slug)}` : 'Add a betting link'}
      busy={busy}
      onClose={onClose}
      footer={
        <div className="action-group push-end">
          <button className="btn secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <BusyButton busy={busy} busyLabel="Saving…" onClick={submit}>
            {editing ? 'Save changes' : 'Add link'}
          </BusyButton>
        </div>
      }
    >
      <ApiErrorBanner error={error} />
      <Field
        id="betting-link-slug"
        label={
          <>
            Slug {editing && <span className="opt">can't be changed</span>}
          </>
        }
        error={shown('slug')}
      >
        {(control) => (
          <input
            {...control}
            className={`input mono${shown('slug') ? ' invalid' : ''}`}
            value={form.slug}
            readOnly={editing}
            autoFocus={!editing}
            spellCheck={false}
            autoComplete="off"
            placeholder="sportsbet-au"
            onChange={(e) => set('slug')(e.target.value)}
            onBlur={blur('slug')}
            disabled={busy}
          />
        )}
      </Field>
      <Field id="betting-link-partner" label="Partner name" error={shown('partner_name')}>
        {(control) => (
          <input
            {...control}
            className={`input${shown('partner_name') ? ' invalid' : ''}`}
            value={form.partner_name}
            autoFocus={editing}
            placeholder="Sportsbet"
            onChange={(e) => set('partner_name')(e.target.value)}
            onBlur={blur('partner_name')}
            disabled={busy}
          />
        )}
      </Field>
      <Field id="betting-link-url" label="Destination URL" error={shown('default_url')}>
        {(control) => (
          <input
            {...control}
            type="url"
            className={`input mono${shown('default_url') ? ' invalid' : ''}`}
            value={form.default_url}
            spellCheck={false}
            autoComplete="off"
            placeholder="https://"
            onChange={(e) => set('default_url')(e.target.value)}
            onBlur={blur('default_url')}
            disabled={busy}
          />
        )}
      </Field>
      <Field id="betting-link-edition" label="Edition" error={shown('edition_id')}>
        {(control) => (
          <select
            {...control}
            className="select"
            value={form.edition_id}
            onChange={(e) => set('edition_id')(e.target.value)}
            onBlur={blur('edition_id')}
            disabled={busy}
          >
            {form.edition_id === '' && <option value="">Choose an edition</option>}
            {platform.editions.map((edition) => (
              <option key={edition.id} value={edition.id}>
                {edition.name}
              </option>
            ))}
          </select>
        )}
      </Field>
    </Drawer>
  );
}
