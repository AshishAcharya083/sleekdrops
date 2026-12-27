import { useId, useState } from 'react';
import { ACTIONS, EVENTS, LIVE_LINK_TARGETS, REBUILD_STATUSES, SURFACES } from '../analytics';
import {
  api,
  DEALS_LIST_PATH,
  DEALS_SETTINGS_PATH,
  dealTakeDownPath,
  type Deal,
  type DealList,
  type DealsSettings,
  type DealsSettingsReply,
  type DealTakeDownReply,
  type EditionInfo,
  type PlatformInfo,
} from '../api';
import {
  ApiErrorBanner,
  BusyButton,
  ConfirmDialog,
  EmptyState,
  Field,
  LiveLink,
  Notice,
  Panel,
  ScrollTable,
  StaleNote,
  ToneBadge,
  type NoticeTone,
} from '../components';
import {
  canTakeDown,
  dailyTargetError,
  DEALS_LIST_LIMIT,
  dealPrice,
  dealsSettingsBody,
  dealsSettingsForm,
  dealStatusBadge,
  isDealsSettingsDirty,
  lastCheckedText,
  liveDealPageUrl,
  MAX_DEALS_DAILY_TARGET,
  MIN_DEALS_DAILY_TARGET,
  takeDownNotice,
  takeDownReasonText,
  wasPriceProof,
  type DealsSettingsForm,
} from '../deals';
import { useAction, useFieldErrors, useFlash, usePlatform, usePoll } from '../hooks';
import '../deals.css';

type Overlay = { kind: 'take-down'; deal: Deal } | null;

const TAKE_DOWN = 'take-down';
const SAVE = 'save';
const SAVED_FLASH_MS = 2500;

/**
 * Deals - every deal the agent found for the site, with the proof behind its
 * price, the automatic deals switch and daily target, and a take-down that
 * rebuilds the site.
 */
export function Deals() {
  const platform = usePlatform();
  const { data, error, refresh } = usePoll<DealList>(DEALS_LIST_PATH, 30_000);
  const action = useAction(refresh);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [notice, setNotice] = useState<{ tone: NoticeTone; text: string } | null>(null);
  const deals = data?.deals ?? [];
  const stale = data !== null && error !== null;
  const edition = platform.editions[0] ?? null;

  const openTakeDown = (deal: Deal) => {
    action.clearError();
    setOverlay({ kind: 'take-down', deal });
  };

  const takeDown = async (deal: Deal) => {
    setNotice(null);
    const done = await action.run(
      TAKE_DOWN,
      () => api<DealTakeDownReply>(dealTakeDownPath(deal.id), { method: 'POST' }),
      {
        action: ACTIONS.dealTakeDown,
        event: EVENTS.dealTakenDown,
        props: (reply) => ({
          slug: deal.slug,
          status: reply.rebuild.dispatched ? REBUILD_STATUSES.dispatched : REBUILD_STATUSES.failed,
          surface: SURFACES.deals,
        }),
        context: { slug: deal.slug, surface: SURFACES.deals },
      },
    );
    if (!done) return;
    setNotice(takeDownNotice(done.result));
    setOverlay(null);
  };

  return (
    <div className="deals">
      <ApiErrorBanner error={error} onRetry={refresh} />
      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Notice>
      )}

      <DealsSettingsPanel />

      <div className="section">
        <div className="section-head">
          <h2>Deals</h2>
        </div>

        {!data && !error && <EmptyState status="loading" />}

        {!data && error && (
          <EmptyState status="failed">
            <p className="muted">The deals could not be loaded. Nothing here has changed.</p>
          </EmptyState>
        )}

        {data && deals.length === 0 && (
          <EmptyState status="empty" title="No deals yet">
            <p className="muted">Automatic deals will appear here once the agent finds them.</p>
          </EmptyState>
        )}

        {deals.length > 0 && (
          <>
            <ScrollTable label="Deals" stack>
              <table className={stale ? 'stale' : undefined}>
                <thead>
                  <tr>
                    <th>Deal</th>
                    <th>Retailer</th>
                    <th>Price now</th>
                    <th>Was-price</th>
                    <th>Last checked</th>
                    <th>Status</th>
                    <th>
                      <span className="sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {deals.map((deal) => (
                    <DealRow
                      key={deal.id}
                      deal={deal}
                      platform={platform}
                      edition={edition}
                      onTakeDown={() => openTakeDown(deal)}
                    />
                  ))}
                </tbody>
              </table>
            </ScrollTable>
            <StaleNote stale={stale} />
            {data?.has_more && <p className="muted deals-more">Showing the newest {DEALS_LIST_LIMIT} deals.</p>}
          </>
        )}
      </div>

      {overlay?.kind === 'take-down' && (
        <ConfirmDialog
          title={`Take down ${overlay.deal.title}?`}
          busy={action.busy === TAKE_DOWN}
          onCancel={() => setOverlay(null)}
          actions={
            <>
              <button className="btn secondary" onClick={() => setOverlay(null)} disabled={action.busy === TAKE_DOWN}>
                Keep it
              </button>
              <BusyButton
                className="btn danger"
                busy={action.busy === TAKE_DOWN}
                busyLabel="Taking down…"
                onClick={() => void takeDown(overlay.deal)}
              >
                Take down
              </BusyButton>
            </>
          }
        >
          <p className="confirm-topic">
            {overlay.deal.retailer} · {dealPrice(overlay.deal.price_now_cents)}
          </p>
          <p className="muted">The site rebuilds without this deal.</p>
          <ApiErrorBanner error={action.error} />
        </ConfirmDialog>
      )}
    </div>
  );
}

function DealRow({
  deal,
  platform,
  edition,
  onTakeDown,
}: {
  deal: Deal;
  platform: PlatformInfo;
  edition: EditionInfo | null;
  onTakeDown: () => void;
}) {
  const dealUrl = liveDealPageUrl(platform, deal);
  const reason = takeDownReasonText(deal);
  return (
    <tr>
      <td className="stack-lead" data-label="Deal">
        <span className="post-title">{deal.title}</span>
        <span className="post-slug">
          {dealUrl ? (
            <LiveLink
              href={dealUrl}
              opened={{ target: LIVE_LINK_TARGETS.siteDeal, slug: deal.slug, surface: SURFACES.deals }}
            >
              <span className="slug-text">{deal.slug}</span>
            </LiveLink>
          ) : (
            deal.slug
          )}
        </span>
      </td>
      <td data-label="Retailer">
        <LiveLink
          className="deal-retailer"
          href={deal.product_url}
          opened={{ target: LIVE_LINK_TARGETS.retailerPage, slug: deal.slug, surface: SURFACES.deals }}
        >
          {deal.retailer}
        </LiveLink>
      </td>
      <td className="mono deal-price" data-label="Price now">
        {dealPrice(deal.price_now_cents)}
      </td>
      <td className={deal.was_price_cents === null ? 'muted' : undefined} data-label="Was-price">
        {wasPriceProof(deal, edition)}
      </td>
      <td className="deal-checked" data-label="Last checked">
        {lastCheckedText(deal, edition)}
      </td>
      <td data-label="Status">
        <span className="deal-status">
          <ToneBadge value={dealStatusBadge(deal, new Date())} />
          {reason && <span className="muted deal-reason">{reason}</span>}
        </span>
      </td>
      <td className="stack-actions" data-label="Actions">
        {canTakeDown(deal) && (
          <div className="acts">
            <button className="btn danger small" onClick={onTakeDown} aria-label={`Take down ${deal.title}`}>
              Take down
            </button>
          </div>
        )}
      </td>
    </tr>
  );
}

/**
 * The automatic deals switch and daily target. Saving needs no rebuild: the
 * agent reads both the next time it looks for deals.
 */
function DealsSettingsPanel() {
  const { data, error, refresh } = usePoll<DealsSettingsReply>(DEALS_SETTINGS_PATH, 60_000);
  const action = useAction(refresh);
  const saved = useFlash(SAVED_FLASH_MS);
  const enabledId = useId();
  const dailyTargetId = useId();
  // The operator's edits; null shows what is saved.
  const [draft, setDraft] = useState<DealsSettingsForm | null>(null);
  // A save's reply stands in for the poll it made stale until the refresh it
  // asked for lands, so the form does not flick back to the old values.
  const [lastSave, setLastSave] = useState<{ settings: DealsSettings; over: DealsSettingsReply | null } | null>(null);
  const stored = lastSave && lastSave.over === data ? lastSave.settings : data?.deals_settings;
  const form = draft ?? (stored ? dealsSettingsForm(stored) : null);
  const errors = useFieldErrors({ daily_target: form ? dailyTargetError(form.daily_target) : undefined });

  if (!stored || !form) {
    return (
      <div className="settings">
        {error ? <ApiErrorBanner error={error} onRetry={refresh} /> : <EmptyState status="loading" />}
      </div>
    );
  }

  const unsaved = isDealsSettingsDirty(form, stored);
  const edit = (change: Partial<DealsSettingsForm>) => {
    saved.hide();
    setDraft({ ...form, ...change });
  };

  const save = async () => {
    if (!errors.submit()) return;
    const done = await action.run(
      SAVE,
      () => api<DealsSettingsReply>(DEALS_SETTINGS_PATH, { method: 'PUT', body: JSON.stringify(dealsSettingsBody(form)) }),
      {
        action: ACTIONS.dealsSettingsSave,
        event: EVENTS.dealsSettingsSaved,
        props: (reply) => ({ ...reply.deals_settings, surface: SURFACES.deals }),
        context: { surface: SURFACES.deals },
      },
    );
    if (!done) return;
    setLastSave({ settings: done.result.deals_settings, over: data });
    setDraft(null);
    saved.flash();
  };

  const targetError = errors.shown('daily_target');
  return (
    <div className="settings">
      <Panel title="Automatic deals" unsaved={unsaved}>
        <ApiErrorBanner error={error} onRetry={refresh} />
        <ApiErrorBanner error={action.error} />
        <div className="fields">
          <Field id={enabledId} label="Deal finding">
            {(control) => (
              <select
                {...control}
                className="select"
                value={String(form.enabled)}
                disabled={action.busy === SAVE}
                onChange={(e) => edit({ enabled: e.target.value === 'true' })}
              >
                <option value="true">on - the agent finds and checks deals</option>
                <option value="false">off - paused, no new deals</option>
              </select>
            )}
          </Field>
          <Field id={dailyTargetId} label="Deals per day" error={targetError}>
            {(control) => (
              <input
                {...control}
                className={`input num${targetError ? ' invalid' : ''}`}
                type="number"
                inputMode="numeric"
                min={MIN_DEALS_DAILY_TARGET}
                max={MAX_DEALS_DAILY_TARGET}
                step={1}
                value={form.daily_target}
                disabled={action.busy === SAVE}
                onChange={(e) => edit({ daily_target: e.target.value })}
                onBlur={() => errors.touch('daily_target')}
              />
            )}
          </Field>
        </div>
        <div className="deals-save">
          <BusyButton busy={action.busy === SAVE} busyLabel="Saving…" disabled={!unsaved} onClick={() => void save()}>
            Save
          </BusyButton>
          <span role="status">{saved.shown && <span className="saved">Saved ✓</span>}</span>
        </div>
      </Panel>
    </div>
  );
}
