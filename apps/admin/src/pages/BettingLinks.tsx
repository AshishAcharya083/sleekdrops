import { Fragment, useCallback, useState, type ChangeEvent } from 'react';
import { openSpacesBadge, adSlotKey, adSlotSpaces, adSlotWaiting } from '../ad-slots';
import { advertiseLink } from '../advertise-link';
import { ACTIONS, EVENTS, LIVE_LINK_TARGETS, SURFACES, track } from '../analytics';
import {
  AD_SLOTS_PATH,
  ADVERTISING_PATH,
  api,
  BETTING_LINKS_PATH,
  bettingLinkPath,
  type AdSlot,
  type AdSlotList,
  type Advertising,
  type AdvertisingReply,
  type BettingLink,
  type BettingLinkList,
  type BettingLinkReply,
  type OfferPlacement,
  type PlatformInfo,
} from '../api';
import { agentRefusalText, type ApiError } from '../api-error';
import {
  bettingLinkCreateBody,
  bettingLinkErrors,
  bettingLinkForm,
  bettingLinkUpdateBody,
  destinationHost,
  editionLabel,
  emptyBettingLinkForm,
  ENDED_BADGE,
  goPath,
  hostParts,
  inPlacementOrder,
  isOfferEnded,
  LATEST_ENDS_ON,
  linkDayEdition,
  OFFER_PLACEMENT_LABELS,
  OFFER_PLACEMENTS,
  offerFieldRefusal,
  togglePlacement,
  type BettingLinkField,
  type BettingLinkForm,
  type BettingLinkTextField,
} from '../betting-links';
import {
  ApiErrorBanner,
  BusyButton,
  ConfirmDialog,
  Drawer,
  EmptyState,
  Field,
  FieldGroup,
  ScrollTable,
  StaleNote,
  ToneBadge,
} from '../components';
import { useAction, useFieldErrors, usePlatform, usePoll } from '../hooks';
import { fmtCalendarDay } from '../platform';
import '../betting-links.css';

type Editor = { mode: 'add' } | { mode: 'edit'; link: BettingLink };

const SAVE = 'save';
const REMOVE = 'remove';

export function BettingLinks() {
  const platform = usePlatform();
  const { data, error, refresh } = usePoll<BettingLinkList>(BETTING_LINKS_PATH);
  const adSlots = usePoll<AdSlotList>(AD_SLOTS_PATH);
  const advertising = usePoll<AdvertisingReply>(ADVERTISING_PATH);
  const refreshAdSlots = adSlots.refresh;
  const refreshAdvertising = advertising.refresh;
  const retryAdSlots = useCallback(() => {
    refreshAdSlots();
    refreshAdvertising();
  }, [refreshAdSlots, refreshAdvertising]);
  const refreshAll = useCallback(() => {
    refresh();
    retryAdSlots();
  }, [refresh, retryAdSlots]);
  const action = useAction(refreshAll);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [removing, setRemoving] = useState<BettingLink | null>(null);
  const links = data?.betting_links ?? [];
  const stale = data !== null && error !== null;
  const now = new Date();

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
            <ScrollTable label="Betting links" stack>
              <table className={stale ? 'stale' : undefined}>
                <thead>
                  <tr>
                    <th>Partner</th>
                    <th>Link</th>
                    <th>Offer</th>
                    <th>Promo code</th>
                    <th>Shows on</th>
                    <th>Destination</th>
                    <th>Edition</th>
                    <th>Ends</th>
                    <th>
                      <span className="sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {links.map((link) => (
                    <LinkRow
                      key={link.slug}
                      link={link}
                      platform={platform}
                      now={now}
                      onEdit={() => openEditor({ mode: 'edit', link })}
                      onRemove={() => openRemove(link)}
                    />
                  ))}
                </tbody>
              </table>
            </ScrollTable>
            <StaleNote stale={stale} />
          </>
        )}
      </div>

      <AdSlots
        platform={platform}
        slots={adSlots.data?.ad_slots ?? null}
        openSpaces={advertising.data?.advertising.open_spaces ?? null}
        failed={(!adSlots.data && adSlots.error !== null) || (!advertising.data && advertising.error !== null)}
        onRetry={retryAdSlots}
      />

      {editor && (
        <LinkDrawer
          key={editor.mode === 'edit' ? editor.link.slug : 'add'}
          editor={editor}
          platform={platform}
          busy={action.busy === SAVE}
          error={action.error}
          onClearError={action.clearError}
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

/** A dash for an empty cell, read out as `label`. */
function NoValue({ label }: { label: string }) {
  return (
    <span className="muted">
      <span aria-hidden="true">-</span>
      <span className="sr">{label}</span>
    </span>
  );
}

function LinkRow({
  link,
  platform,
  now,
  onEdit,
  onRemove,
}: {
  link: BettingLink;
  platform: PlatformInfo;
  now: Date;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const placements = inPlacementOrder(link.placements);
  const host = hostParts(destinationHost(link.default_url));
  return (
    <tr>
      <td className="stack-lead bl-partner" data-label="Partner">
        {link.partner_name}
      </td>
      <td className="mono" data-label="Link">
        {goPath(link.slug)}
      </td>
      <td className="bl-offer" data-label="Offer">
        {link.offer_title ?? <span className="muted">Link only</span>}
      </td>
      <td data-label="Promo code">
        {link.promo_code ? <code className="coupon">{link.promo_code}</code> : <NoValue label="No promo code" />}
      </td>
      <td data-label="Shows on">
        {placements.length > 0 ? (
          <ul className="space-badges">
            {placements.map((placement) => (
              <li key={placement}>
                <ToneBadge value={{ tone: 'neutral', label: OFFER_PLACEMENT_LABELS[placement] }} />
              </li>
            ))}
          </ul>
        ) : (
          <span className="muted">Articles only</span>
        )}
      </td>
      <td className="mono muted bl-dest" data-label="Destination" title={link.default_url}>
        {host.map((part, index) => (
          <Fragment key={index}>
            {part}
            {index < host.length - 1 && <wbr />}
          </Fragment>
        ))}
      </td>
      <td data-label="Edition">
        <span className="badge gray">{editionLabel(platform.editions, link.edition_id)}</span>
      </td>
      <td className="bl-ends-cell" data-label="Ends">
        {link.ends_on ? (
          <span className="bl-ends">
            <span className="bl-date">{fmtCalendarDay(link.ends_on, linkDayEdition(platform.editions, link.edition_id))}</span>
            {isOfferEnded(link, platform.editions, now) && <ToneBadge value={ENDED_BADGE} />}
          </span>
        ) : (
          <span className="muted bl-date">No end</span>
        )}
      </td>
      <td className="stack-actions" data-label="Actions">
        <div className="acts">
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

const AD_SLOTS_HEADING_ID = 'ad-slots-heading';

function AdSlots({
  platform,
  slots,
  openSpaces,
  failed,
  onRetry,
}: {
  platform: PlatformInfo;
  slots: AdSlot[] | null;
  openSpaces: Advertising['open_spaces'] | null;
  failed: boolean;
  onRetry: () => void;
}) {
  const advertise = advertiseLink(platform, { target: LIVE_LINK_TARGETS.siteAdvertise, surface: SURFACES.bettingLinks });
  return (
    <section className="section ad-slots" aria-labelledby={AD_SLOTS_HEADING_ID}>
      <div className="section-head">
        <h2 id={AD_SLOTS_HEADING_ID}>Ad slots</h2>
        {advertise && (
          <a
            className="advertise-link"
            href={advertise.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => track(EVENTS.liveLinkOpened, advertise.openedProps)}
          >
            View the Advertise page{'\u2060'}
            <span className="ext" aria-hidden="true">
              ↗
            </span>
            <span className="sr"> (opens in a new tab)</span>
          </a>
        )}
      </div>

      {failed ? (
        <EmptyState status="failed">
          <div className="slots-failed">
            <p className="muted">The ad slots could not be loaded. The links above are unaffected.</p>
            <button className="btn secondary" onClick={onRetry}>
              Retry
            </button>
          </div>
        </EmptyState>
      ) : slots === null || openSpaces === null ? (
        <EmptyState status="loading" />
      ) : (
        <ScrollTable label="Ad slots" stack>
          <table>
            <thead>
              <tr>
                <th>Slot</th>
                <th>Edition</th>
                <th>Spaces</th>
                <th>Showing now</th>
                <th>Open spaces show</th>
              </tr>
            </thead>
            <tbody>
              {slots.map((slot) => (
                <AdSlotRow key={adSlotKey(slot)} slot={slot} platform={platform} openSpaces={openSpaces} />
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </section>
  );
}

function AdSlotRow({
  slot,
  platform,
  openSpaces,
}: {
  slot: AdSlot;
  platform: PlatformInfo;
  openSpaces: Advertising['open_spaces'];
}) {
  const waiting = adSlotWaiting(slot);
  return (
    <tr>
      <td className="stack-lead slot-name" data-label="Slot">
        {OFFER_PLACEMENT_LABELS[slot.placement]}
      </td>
      <td data-label="Edition">
        <span className="badge gray">{editionLabel(platform.editions, slot.edition_id)}</span>
      </td>
      <td className="mono slot-count" data-label="Spaces">
        {adSlotSpaces(slot)}
      </td>
      <td data-label="Showing now">
        {slot.partners.length > 0 ? <span>{slot.partners.join(', ')}</span> : <NoValue label="None" />}
        {waiting && <span className="slot-waiting">{waiting}</span>}
      </td>
      <td data-label="Open spaces show">
        <ToneBadge value={openSpacesBadge(slot, openSpaces)} />
      </td>
    </tr>
  );
}

function LinkDrawer({
  editor,
  platform,
  busy,
  error,
  onClearError,
  onClose,
  onSave,
}: {
  editor: Editor;
  platform: PlatformInfo;
  busy: boolean;
  error: ApiError | null;
  onClearError: () => void;
  onClose: () => void;
  onSave: (form: BettingLinkForm) => void;
}) {
  const [initial] = useState<BettingLinkForm>(() =>
    editor.mode === 'edit' ? bettingLinkForm(editor.link) : emptyBettingLinkForm(platform.editions),
  );
  const [form, setForm] = useState<BettingLinkForm>(initial);
  const errors = bettingLinkErrors(form, platform.editions, {
    mode: editor.mode,
    now: new Date(),
    storedEndsOn: initial.ends_on,
  });
  const { shown, touch, submit } = useFieldErrors(errors);
  const refused = error ? offerFieldRefusal(agentRefusalText(error)) : null;
  const fieldError = (field: BettingLinkField) => shown(field) ?? (refused?.field === field ? refused.message : undefined);
  const update = (change: Partial<BettingLinkForm>) => {
    // The agent's refusal of a field stops applying once that field changes.
    if (refused && refused.field in change) onClearError();
    setForm((current) => ({ ...current, ...change }));
  };
  const set = (field: BettingLinkTextField) => (value: string) => update({ [field]: value });
  // A field left empty says nothing until a save is tried: an error appearing
  // on blur would move the footer out from under the click that caused it.
  const blur = (field: BettingLinkTextField) => () => {
    if (form[field].trim() !== '') touch(field);
  };
  const control = (field: BettingLinkTextField, className = 'input') => ({
    className: `${className}${fieldError(field) ? ' invalid' : ''}`,
    value: form[field],
    onChange: (e: ChangeEvent<HTMLInputElement>) => set(field)(e.target.value),
    onBlur: blur(field),
    disabled: busy,
  });
  const setPromoCode = (e: ChangeEvent<HTMLInputElement>) => {
    // Uppercase in place, keeping the caret where the operator is typing.
    const input = e.target;
    const { selectionStart, selectionEnd } = input;
    const upper = input.value.toUpperCase();
    if (upper !== input.value) {
      input.value = upper;
      input.setSelectionRange(selectionStart, selectionEnd);
    }
    set('promo_code')(upper);
  };

  const save = () => {
    if (submit()) onSave(form);
  };

  const editing = editor.mode === 'edit';
  const optional = <span className="opt">optional</span>;
  const placementsError = fieldError('placements');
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
          <BusyButton busy={busy} busyLabel="Saving…" onClick={save}>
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
        error={fieldError('slug')}
      >
        {(props) => (
          <input
            {...props}
            {...control('slug', 'input mono')}
            readOnly={editing}
            autoFocus={!editing}
            spellCheck={false}
            autoComplete="off"
            placeholder="sportsbet-au"
          />
        )}
      </Field>
      <Field id="betting-link-partner" label="Partner name" error={fieldError('partner_name')}>
        {(props) => <input {...props} {...control('partner_name')} autoFocus={editing} placeholder="Sportsbet" />}
      </Field>
      <Field id="betting-link-url" label="Destination URL" error={fieldError('default_url')}>
        {(props) => (
          <input
            {...props}
            {...control('default_url', 'input mono')}
            type="url"
            spellCheck={false}
            autoComplete="off"
            placeholder="https://"
          />
        )}
      </Field>
      <Field id="betting-link-edition" label="Edition" error={fieldError('edition_id')}>
        {(props) => (
          <select
            {...props}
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

      <div className="bl-offer-fields">
        <Field id="betting-link-offer" label={<>Offer {optional}</>} error={fieldError('offer_title')}>
          {(props) => <input {...props} {...control('offer_title')} />}
        </Field>
        <Field id="betting-link-promo" label={<>Promo code {optional}</>} error={fieldError('promo_code')}>
          {(props) => (
            <input
              {...props}
              {...control('promo_code', 'input promo-input')}
              onChange={setPromoCode}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="characters"
            />
          )}
        </Field>
        <Field id="betting-link-terms" label={<>T&amp;Cs line {optional}</>} error={fieldError('terms')}>
          {(props) => <input {...props} {...control('terms')} placeholder="T&Cs apply" />}
        </Field>
        <Field id="betting-link-ends" label={<>Ends {optional}</>} error={fieldError('ends_on')}>
          {(props) => <input {...props} {...control('ends_on', 'input date-input')} type="date" max={LATEST_ENDS_ON} />}
        </Field>
        <FieldGroup id="betting-link-spaces" legend={<>Shows on {optional}</>} error={placementsError}>
          <div className="placement-options">
            {OFFER_PLACEMENTS.map((placement) => (
              <PlacementOption
                key={placement}
                placement={placement}
                checked={form.placements.includes(placement)}
                disabled={busy}
                onChange={(on) => update({ placements: togglePlacement(form.placements, placement, on) })}
              />
            ))}
          </div>
        </FieldGroup>
      </div>
    </Drawer>
  );
}

function PlacementOption({
  placement,
  checked,
  disabled,
  onChange,
}: {
  placement: OfferPlacement;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className={`placement-option space-option${checked ? ' on' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{OFFER_PLACEMENT_LABELS[placement]}</span>
    </label>
  );
}
