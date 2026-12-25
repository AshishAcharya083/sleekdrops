import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  ACTIONS,
  EVENTS,
  LIVE_LINK_TARGETS,
  META_SIGN_IN_OUTCOMES,
  SURFACES,
  captureError,
  track,
  type ErrorAction,
} from '../analytics';
import type {
  Channel,
  ChannelNetwork,
  DistributionOverview,
  LinkPlacement,
  MetaSignInConnection,
  MetaSignInExchange,
  MetaSignInStart,
  MetaSignInStatus,
  QueueFilter,
  QueueItem,
  QueueItemDetail,
  QueueRecovery,
  RecoveryOutcome,
  SignInCandidate,
} from '../api';
import {
  api,
  channelCredentialPath,
  channelPath,
  channelQueuePath,
  DISTRIBUTION_CHANNELS_PATH,
  DISTRIBUTION_PATH,
  fmtTime,
  META_SIGN_IN_EXCHANGE_PATH,
  META_SIGN_INS_PATH,
  metaSignInConnectPath,
  metaSignInStatusPath,
  QUEUE_BULK_PATH,
  queueItemPath,
  queueItemPlacementPath,
  queueItemRecoveryPath,
  SETTINGS_PATH,
  siteArticleUrl,
} from '../api';
import { agentRefusalText, toApiError, type ApiError } from '../api-error';
import {
  BULK_OUTCOME_TONE,
  bulkOutcomeMessage,
  candidateBadge,
  candidateCheckboxLabel,
  candidatePickable,
  captionLength,
  channelBadge,
  channelName,
  channelTitle,
  credentialBadge,
  credentialLine,
  disconnectQueueNote,
  drawerReasonDetail,
  FILTERS,
  holdReasonCopy,
  initialPicks,
  insightColumns,
  instagramDeclinedNote,
  linkFact,
  metaMissingNote,
  networkLinkNote,
  NO_LINKED_ACCOUNT,
  offersMetaSignIn,
  PLACEMENT_HINT,
  PLACEMENT_LABEL,
  placementCell,
  placementEditable,
  providerLabel,
  pruneSelection,
  queueStatusBadge,
  RECOVERY_BUSY_LABEL,
  RECOVERY_LABEL,
  recoveryAction,
  recoveryItems,
  rowReason,
  selectableIds,
  SIGN_IN_CANCELLED,
  signInConnectedNotice,
  signInPages,
  stalenessBanners,
  summariseSelection,
  tokenBadge,
  type MetaCallback,
  type Tone,
} from '../channels';
import {
  ApiErrorBanner,
  BusyButton,
  ConfirmDialog,
  Drawer,
  EmptyState,
  FieldGroup,
  Notice,
  ScrollTable,
  type NoticeTone,
  Skeleton,
  StaleNote,
  ToggleGroup,
  ToneBadge,
} from '../components';
import { useAction, useFlash, usePlatform, usePoll } from '../hooks';

const BANNER_CLASS: Record<Tone, string> = {
  info: 'info-banner',
  warn: 'warn-banner',
  error: 'error-banner',
};

/** The widths of the queue's three loading rows: a title line and a slug line each. */
const QUEUE_SKELETON_ROWS: ReadonlyArray<readonly string[]> = [
  ['60%', '35%'],
  ['48%', '30%'],
  ['55%', '25%'],
];

const SAVED_FLASH_MS = 2500;

/** How often an open drawer re-reads whether Continue with Facebook is available. */
const META_STATUS_POLL_MS = 60_000;

type Overlay =
  | { kind: 'connect'; provider: string | null }
  | { kind: 'replace'; channel: Channel }
  | { kind: 'disconnect'; channel: Channel }
  | { kind: 'meta'; callback: MetaCallback }
  | null;

const NOTICE_GLYPH: Record<NoticeTone, string> = { ok: '✓', warn: '▲' };

/**
 * Channels - every social account the platform posts to, whether its token is
 * about to lapse, and what its queue is doing. A list rather than a tab per
 * network: a second network is one more row, and everything below the list is
 * the selected channel's.
 */
export function Channels({
  metaCallback = null,
  onMetaCallbackTaken,
}: {
  /** A Meta sign-in the operator just came back from, to finish here. */
  metaCallback?: MetaCallback | null;
  onMetaCallbackTaken?: () => void;
}) {
  const { data, error, refresh } = usePoll<DistributionOverview>(DISTRIBUTION_PATH, 15_000);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<Overlay>(() => (metaCallback ? { kind: 'meta', callback: metaCallback } : null));
  const [notice, setNotice] = useState<{ tone: NoticeTone; text: string } | null>(null);

  // The sign-in is this mount's now: a remount, such as a site switch, must not finish it twice.
  useEffect(() => {
    if (metaCallback) onMetaCallbackTaken?.();
  }, [metaCallback, onMetaCallbackTaken]);

  const channels = data?.channels ?? [];
  const selected =
    channels.find((channel) => channel.id === selectedId) ??
    channels.find((channel) => channel.status !== 'disabled') ??
    channels[0] ??
    null;
  const connectable = data?.connectable ?? [];
  // The poll failed but an earlier one succeeded: what is on screen is the
  // last known good list, and it is marked as such rather than faded.
  const stale = error !== null && data !== null;

  const onConnected = (channel: Channel, verb: string) => {
    setOverlay(null);
    setSelectedId(channel.id);
    setNotice({ tone: 'ok', text: `${verb} ${channelTitle(channel)}.` });
  };

  const onSignInConnected = (outcome: MetaSignInConnection) => {
    setOverlay(null);
    if (outcome.channels[0]) setSelectedId(outcome.channels[0].id);
    setNotice(signInConnectedNotice(outcome));
  };

  return (
    <>
      <ApiErrorBanner error={error} onRetry={refresh} />
      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          <span className="glyph" aria-hidden="true">
            {NOTICE_GLYPH[notice.tone]}
          </span>
          {notice.text}
        </Notice>
      )}

      {stalenessBanners(channels).map(({ channel, banner }) => (
        <div key={channel.id} className={`${BANNER_CLASS[banner.tone]} banner-row`} role={banner.tone === 'info' ? 'status' : 'alert'}>
          <span className="banner-text">
            <strong>
              <span aria-hidden="true">{banner.glyph}</span> {banner.word}.
            </strong>{' '}
            {banner.headline}
            <span className="banner-sub">{banner.sub}</span>
          </span>
          <button
            className="btn secondary small"
            aria-label={`Replace token for ${channelTitle(channel)}`}
            onClick={() => setOverlay({ kind: 'replace', channel })}
          >
            Replace token
          </button>
        </div>
      ))}

      <div className="section flush">
        <div className="section-head">
          <h2>Channels</h2>
          {connectable.length > 0 && channels.length > 0 && (
            <button className="btn small" onClick={() => setOverlay({ kind: 'connect', provider: null })}>
              + Connect a channel
            </button>
          )}
        </div>

        {!data && !error && (
          <div className="chan-list" role="status" aria-busy="true" aria-label="Loading channels">
            {[0, 1].map((n) => (
              <div key={n} className="chan-row">
                <span className="chan-glyph blank" aria-hidden="true" />
                <Skeleton widths={['40%', '65%']} />
              </div>
            ))}
          </div>
        )}

        {!data && error && (
          <EmptyState status="failed">
            <p className="muted">The channel list could not be loaded. Nothing here has changed.</p>
          </EmptyState>
        )}

        {data && channels.length === 0 && (
          <EmptyState status="empty" title="No channels connected">
            <p className="muted">
              Published articles are queued for every connected channel. Until one is connected, nothing
              is posted anywhere and nothing waits in a queue.
            </p>
            {connectable.length === 0 ? (
              <p className="muted">No network adapter is installed on the agent, so there is nothing to connect yet.</p>
            ) : (
              <div className="row">
                {connectable.map(({ provider }) => (
                  <button
                    key={provider}
                    className="btn"
                    onClick={() => setOverlay({ kind: 'connect', provider })}
                  >
                    Connect {providerLabel(provider)}
                  </button>
                ))}
              </div>
            )}
          </EmptyState>
        )}

        {channels.length > 0 && (
          <div className={`chan-list${stale ? ' stale' : ''}`} role="list" aria-label="Connected channels">
            {channels.map((channel) => (
              <ChannelRow
                key={channel.id}
                channel={channel}
                selected={channel.id === selected?.id}
                onSelect={() => setSelectedId(channel.id)}
                onReplace={() => setOverlay({ kind: 'replace', channel })}
                onDisconnect={() => setOverlay({ kind: 'disconnect', channel })}
              />
            ))}
          </div>
        )}
        <StaleNote stale={stale} />
      </div>

      {selected && (
        <>
          <ChannelSettings key={`settings-${selected.id}`} channel={selected} onSaved={refresh} />
          <QueuePanel key={`queue-${selected.id}`} channel={selected} onChanged={refresh} />
        </>
      )}

      {overlay?.kind === 'connect' && (
        <CredentialDrawer
          mode="connect"
          connectable={connectable}
          initialProvider={overlay.provider}
          onClose={() => setOverlay(null)}
          onChanged={refresh}
          onDone={(channel) => onConnected(channel, 'Connected')}
        />
      )}
      {overlay?.kind === 'replace' && (
        <CredentialDrawer
          mode="replace"
          channel={overlay.channel}
          connectable={connectable}
          initialProvider={overlay.channel.provider}
          onClose={() => setOverlay(null)}
          onChanged={refresh}
          onDone={(channel) => onConnected(channel, 'Token replaced for')}
        />
      )}
      {overlay?.kind === 'disconnect' && (
        <DisconnectDialog
          channel={overlay.channel}
          onCancel={() => setOverlay(null)}
          onChanged={refresh}
          onDone={(message) => {
            setOverlay(null);
            setNotice({ tone: 'ok', text: message });
          }}
        />
      )}
      {overlay?.kind === 'meta' && (
        <MetaSignInDrawer
          callback={overlay.callback}
          onClose={() => setOverlay(null)}
          onChanged={refresh}
          onDone={onSignInConnected}
        />
      )}
    </>
  );
}

function ChannelRow({
  channel,
  selected,
  onSelect,
  onReplace,
  onDisconnect,
}: {
  channel: Channel;
  selected: boolean;
  onSelect: () => void;
  onReplace: () => void;
  onDisconnect: () => void;
}) {
  const credential = credentialLine(channel);
  const expiry = tokenBadge(channel, fmtTime);
  const label = providerLabel(channel.provider);
  const title = channelTitle(channel);
  const waiting = channel.counts.held + channel.counts.failed;
  return (
    <div role="listitem" className={`chan-row${selected ? ' selected' : ''}`}>
      <span className="chan-glyph" aria-hidden="true">
        {label.charAt(0)}
      </span>
      <div className="chan-main">
        <button
          className="chan-name"
          aria-pressed={selected}
          aria-label={`Show ${title} settings and queue`}
          onClick={onSelect}
        >
          {channelName(channel)}
        </button>
        <div className="chan-meta">
          <span>{label}</span>
          <span className="mono">{channel.externalAccountId}</span>
          <ToneBadge value={channelBadge(channel)} />
          {expiry && <ToneBadge value={expiry} />}
          {waiting > 0 && (
            <span className="chan-waiting">
              {channel.counts.held} held · {channel.counts.failed} failed
            </span>
          )}
        </div>
        <div className="secret">
          <ToneBadge value={credentialBadge(channel)} />
          <span className="ref">{channel.tokenRef}</span>
          {(credential.when || credential.alert) && (
            <span className="when">
              {credential.when}
              {credential.when && credential.alert ? ' · ' : ''}
              {credential.alert && <span className="alert">{credential.alert}</span>}
            </span>
          )}
        </div>
        {!channel.adapterInstalled && (
          <p className="chan-note">
            This agent has no {label} adapter installed, so its queue waits rather than posting.
          </p>
        )}
      </div>
      <div className="chan-actions">
        {channel.status === 'disabled' ? (
          <button
            className="btn secondary small"
            aria-label={`Reconnect ${title}`}
            onClick={onReplace}
            disabled={!channel.adapterInstalled}
          >
            Reconnect
          </button>
        ) : (
          <>
            <button
              className="btn secondary small"
              aria-label={`Replace token for ${title}`}
              onClick={onReplace}
              disabled={!channel.adapterInstalled}
            >
              Replace token
            </button>
            <button className="btn danger small" aria-label={`Disconnect ${title}`} onClick={onDisconnect}>
              Disconnect
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The selected channel's placement. Written to the network's own setting
 * (`<provider>_link_placement`), which the Settings tab exposes as well.
 */
function ChannelSettings({ channel, onSaved }: { channel: Channel; onSaved: () => void }) {
  const action = useAction(onSaved);
  const saved = useFlash(SAVED_FLASH_MS);
  const label = providerLabel(channel.provider);
  const key = `${channel.provider}_link_placement`;
  const inherited = channel.placement.setting !== key;
  const selectId = `placement-${channel.id}`;

  const save = async (placement: LinkPlacement) => {
    saved.hide();
    const done = await action.run(
      'placement',
      () => api(SETTINGS_PATH, { method: 'PUT', body: JSON.stringify({ [key]: placement }) }),
      {
        action: ACTIONS.placementDefaultSave,
        event: EVENTS.channelActioned,
        props: { action: 'placement_default', provider: channel.provider, placement },
        context: { provider: channel.provider, surface: SURFACES.channels },
      },
    );
    if (done) saved.flash();
  };

  const budget = channel.linkBudget;
  return (
    <div className="section">
      <h2>Distribution settings · {label}</h2>
      <div className="card">
        <div className="settings-grid">
          {channel.network.firstComment ? (
            <>
              <label htmlFor={selectId}>Link placement for new {label} posts</label>
              <select
                id={selectId}
                className="select"
                value={channel.placement.value}
                disabled={action.busy !== null}
                onChange={(e) => void save(e.target.value as LinkPlacement)}
              >
                <option value="first_comment">first comment - no link in the caption (recommended)</option>
                <option value="in_body">in body - link preview card, spends body-link budget</option>
              </select>
            </>
          ) : (
            <>
              <span className="settings-label">Link in new {label} posts</span>
              <span>{linkFact(channel.network)}</span>
            </>
          )}
          {budget && (
            <>
              <span className="settings-label">Body links this month</span>
              <span className="budget-line">
                <span className="mono">
                  {budget.used} of {budget.cap}
                </span>{' '}
                {budget.exhausted ? (
                  <span className="budget-spent">
                    <span aria-hidden="true">▲</span> spent - in-body posts go to the first comment until next month
                  </span>
                ) : (
                  <span className="muted">used</span>
                )}
              </span>
            </>
          )}
        </div>
        {channel.network.firstComment ? (
          <p className="settings-note">
            {PLACEMENT_HINT[channel.placement.value]}{' '}
            {inherited
              ? 'Currently inherited from the default placement in Settings → Distribution.'
              : 'Also under Settings → Distribution.'}{' '}
            Queued items keep the placement they were queued with; change one from its row.
            {saved.shown && <span className="saved"> Saved ✓</span>}
          </p>
        ) : (
          <p className="settings-note">{networkLinkNote(channel.provider, channel.network)}</p>
        )}
        {action.error && (
          <p className="field-error" role="alert">
            {agentRefusalText(action.error)}
          </p>
        )}
      </div>
    </div>
  );
}

/** The failure action of each queue recovery. */
const RECOVERY_ACTIONS: Record<QueueRecovery, ErrorAction> = {
  retry: ACTIONS.distributionItemRetry,
  release: ACTIONS.distributionItemRelease,
};

/** The busy key of a move confirmed from the bulk bar, however many items it moves. */
const BULK_MOVE = 'bulk';

/** Move queue items back into the queue: one through its own route, several in one bulk request. */
function moveQueueItems(action: QueueRecovery, ids: string[]): Promise<RecoveryOutcome> {
  if (ids.length === 1) {
    return api<{ item: QueueItem }>(queueItemRecoveryPath(ids[0], action), { method: 'POST' }).then(
      (): RecoveryOutcome => ({ updated: ids, skipped: [] }),
    );
  }
  return api<RecoveryOutcome>(QUEUE_BULK_PATH, { method: 'POST', body: JSON.stringify({ action, ids }) });
}

/** The Open button of the queue row for `itemId`, found under `root`. */
function openButtonOf(root: RefObject<HTMLElement | null>, itemId: string): HTMLElement | null {
  return root.current?.querySelector<HTMLElement>(`[data-open-item="${CSS.escape(itemId)}"]`) ?? null;
}

function QueuePanel({ channel, onChanged }: { channel: Channel; onChanged: () => void }) {
  const [filter, setFilter] = useState<QueueFilter>('all');
  const { data, error, refresh } = usePoll<{ items: QueueItem[] }>(channelQueuePath(channel.id, filter), 10_000);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState<{ action: QueueRecovery; ids: string[] } | null>(null);
  const [openItem, setOpenItem] = useState<string | null>(null);
  const [toast, setToast] = useState<ReturnType<typeof bulkOutcomeMessage> | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const sectionRef = useRef<HTMLDivElement>(null);

  const items = data?.items ?? [];
  const label = providerLabel(channel.provider);
  const eligible = selectableIds(items);
  const summary = summariseSelection(items, selected);
  const allSelected = eligible.length > 0 && eligible.every((id) => selected.has(id));
  const someSelected = summary.total > 0 && !allSelected;
  const stale = error !== null && data !== null;

  // A tick on a row the latest poll no longer shows as held or failed would
  // make the bar's count a lie.
  useEffect(() => {
    setSelected((current) => {
      const next = pruneSelection(data?.items ?? [], current);
      return next.size === current.size ? current : next;
    });
  }, [data]);

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const changeFilter = (next: QueueFilter) => {
    setFilter(next);
    setSelected(new Set());
  };

  const toggle = (id: string, on: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const afterMove = () => {
    refresh();
    onChanged();
  };
  const moves = useAction(afterMove);

  /** `busyKey` is the row's id for a row button, or BULK_MOVE for a confirmed move. */
  const recover = async (action: QueueRecovery, ids: string[], busyKey: string) => {
    setToast(null);
    const done = await moves.run(busyKey, () => moveQueueItems(action, ids), {
      action: RECOVERY_ACTIONS[action],
      event: EVENTS.distributionItemActioned,
      props: (outcome) => ({
        action: ids.length === 1 ? action : `bulk_${action}`,
        provider: channel.provider,
        count: outcome.updated.length,
      }),
      context: { provider: channel.provider, surface: SURFACES.channels },
    });
    setConfirming(null);
    if (!done) {
      refresh();
      return;
    }
    setToast(bulkOutcomeMessage(action, done.result));
    setSelected(new Set());
  };

  const regionLabel = `${channelTitle(channel)} distribution queue`;
  const emptyFilterLabel = FILTERS.find((f) => f.value === filter)?.label.toLowerCase();
  return (
    <div className="section" ref={sectionRef}>
      <h2>Distribution queue · {label}</h2>
      <ApiErrorBanner error={error} onRetry={refresh} />
      <ApiErrorBanner error={moves.error} />
      {toast && (
        <Notice tone={BULK_OUTCOME_TONE[toast.tone]} onDismiss={() => setToast(null)}>
          <span className="glyph" aria-hidden="true">
            {toast.glyph}
          </span>
          {toast.text}
        </Notice>
      )}

      <ToggleGroup
        label="Filter the queue by status"
        options={FILTERS.map((option) => ({ ...option, trailing: channel.counts[option.value] }))}
        value={filter}
        onChange={changeFilter}
      />

      <div className="queue-tools">
        <label className="select-all">
          <span className="box">
            <input
              ref={selectAllRef}
              type="checkbox"
              className="row-check"
              aria-label="Select all held and failed items shown by the current filter"
              checked={allSelected}
              disabled={eligible.length === 0}
              onChange={(e) => setSelected(e.target.checked ? new Set(eligible) : new Set())}
            />
          </span>
          Select all held and failed
        </label>
      </div>

      {summary.total > 0 && (
        <div className="bulkbar" role="toolbar" aria-label="Bulk actions for the selected items">
          <span className="bb-count">
            <strong>{summary.total} selected</strong>
            <span className="muted">
              {' '}
              · {summary.failed.length} failed, {summary.held.length} held
            </span>
          </span>
          <div className="bb-actions">
            <button
              className="btn small"
              disabled={summary.failed.length === 0 || moves.busy !== null}
              onClick={() => setConfirming({ action: 'retry', ids: summary.failed })}
            >
              Retry failed ({summary.failed.length})
            </button>
            <button
              className="btn secondary small"
              disabled={summary.held.length === 0 || moves.busy !== null}
              onClick={() => setConfirming({ action: 'release', ids: summary.held })}
            >
              Release held ({summary.held.length})
            </button>
            <button className="btn ghost small" onClick={() => setSelected(new Set())}>
              Clear selection
            </button>
          </div>
        </div>
      )}

      {data && items.length === 0 && (
        <EmptyState status="empty">
          <p className="muted">
            {filter === 'all'
              ? 'nothing queued for this channel yet - published articles appear here'
              : `no ${emptyFilterLabel} items`}
          </p>
        </EmptyState>
      )}

      {(items.length > 0 || (!data && !error)) && (
        <ScrollTable label={regionLabel} stack>
          <table className={stale ? 'queue-table stale' : 'queue-table'}>
            <thead>
              <tr>
                <th className="chk" scope="col">
                  <span className="sr">Select</span>
                </th>
                <th scope="col">Article</th>
                <th scope="col">Status</th>
                <th scope="col">Placement</th>
                <th scope="col">Attempts</th>
                <th scope="col">Reason / last error</th>
                <th scope="col">Post</th>
                <th scope="col" className="acts-h">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody aria-busy={data ? undefined : true}>
              {!data &&
                QUEUE_SKELETON_ROWS.map((widths) => (
                  <tr key={widths.join()}>
                    <td className="stack-lead" data-label="Article" colSpan={8}>
                      <Skeleton widths={widths} />
                    </td>
                  </tr>
                ))}
              {items.map((item) => (
                <QueueRow
                  key={item.id}
                  item={item}
                  network={channel.network}
                  checked={selected.has(item.id)}
                  busy={moves.busy === item.id || moves.busy === BULK_MOVE}
                  onToggle={(on) => toggle(item.id, on)}
                  onRecover={(action) => void recover(action, [item.id], item.id)}
                  onOpen={() => setOpenItem(item.id)}
                />
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
      <StaleNote stale={stale && items.length > 0} />

      {confirming && (
        <BulkConfirm
          action={confirming.action}
          count={confirming.ids.length}
          channel={channel}
          busy={moves.busy === BULK_MOVE}
          onCancel={() => setConfirming(null)}
          onConfirm={() => void recover(confirming.action, confirming.ids, BULK_MOVE)}
          returnFocus={() => selectAllRef.current}
        />
      )}
      {openItem && (
        <ItemDrawer
          id={openItem}
          channel={channel}
          onClose={() => setOpenItem(null)}
          onChanged={afterMove}
          returnFocus={() => openButtonOf(sectionRef, openItem)}
        />
      )}
    </div>
  );
}

function QueueRow({
  item,
  network,
  checked,
  busy,
  onToggle,
  onRecover,
  onOpen,
}: {
  item: QueueItem;
  network: ChannelNetwork;
  checked: boolean;
  busy: boolean;
  onToggle: (on: boolean) => void;
  onRecover: (action: QueueRecovery) => void;
  onOpen: () => void;
}) {
  const platform = usePlatform();
  const action = recoveryAction(item);
  const reason = rowReason(item);
  const title = item.title ?? item.slug;
  const url = siteArticleUrl(platform, item.slug, item.editionId);
  const resolvedAway = network.firstComment && item.payload.renderedAt && item.payload.placement !== item.placement;
  return (
    <tr>
      <td className="chk stack-media" data-label="Select">
        <label className="chk-hit">
          <input
            type="checkbox"
            className="row-check"
            aria-label={
              action
                ? `Select ${title}`
                : `${title} - nothing to retry or release${item.holdReason === 'site_not_ready' ? ', it retries by itself' : ''}`
            }
            checked={checked}
            disabled={!action}
            onChange={(e) => onToggle(e.target.checked)}
          />
        </label>
      </td>
      <td className="stack-lead" data-label="Article">
        <span className="q-title">{title}</span>
        <span className="q-slug">
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              onClick={() => track(EVENTS.liveLinkOpened, { target: LIVE_LINK_TARGETS.siteArticle, slug: item.slug, surface: SURFACES.channels })}
            >
              {item.slug}
              <span className="sr"> (opens the live article in a new tab)</span>
            </a>
          ) : (
            item.slug
          )}
        </span>
      </td>
      <td data-label="Status">
        <ToneBadge value={queueStatusBadge(item)} live={item.status === 'posting'} />
      </td>
      <td data-label="Placement">
        <span className="q-placement">{placementCell(item, network)}</span>
        {resolvedAway && (
          <span className="q-sub">composed {PLACEMENT_LABEL[item.payload.placement].toLowerCase()}</span>
        )}
      </td>
      <td className="mono" data-label="Attempts">
        {item.attempts}
      </td>
      <td className="q-reason" data-label="Reason / last error">
        {reason.heading && (
          <span className={`reason-head ${reason.kind}`}>
            <span aria-hidden="true">{reason.glyph}</span> {reason.heading}
          </span>
        )}
        {reason.detail && <span className={`reason-detail${reason.kind === 'error' ? ' mono' : ''}`}>{reason.detail}</span>}
      </td>
      <td className="q-post" data-label="Post">
        {item.remoteUrl ? (
          <a
            href={item.remoteUrl}
            target="_blank"
            rel="noreferrer"
            onClick={() => track(EVENTS.liveLinkOpened, { target: LIVE_LINK_TARGETS.socialPost, provider: item.provider, surface: SURFACES.channels })}
          >
            View post <span aria-hidden="true">↗</span>
            <span className="sr"> (opens on {providerLabel(item.provider)})</span>
          </a>
        ) : (
          item.postedAt !== null && <span className="muted">{fmtTime(item.postedAt)}</span>
        )}
      </td>
      <td className="stack-actions" data-label="Actions">
        <div className="acts">
          {action && (
            <BusyButton
              className="btn secondary small"
              busy={busy}
              busyLabel={RECOVERY_BUSY_LABEL[action]}
              aria-label={`${RECOVERY_LABEL[action]} ${title}`}
              onClick={() => onRecover(action)}
            >
              {RECOVERY_LABEL[action]}
            </BusyButton>
          )}
          <button className="btn ghost small" data-open-item={item.id} onClick={onOpen} aria-label={`Open ${title}`}>
            Open
          </button>
        </div>
      </td>
    </tr>
  );
}

function BulkConfirm({
  action,
  count,
  channel,
  busy,
  onCancel,
  onConfirm,
  returnFocus,
}: {
  action: QueueRecovery;
  count: number;
  channel: Channel;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  returnFocus: () => HTMLElement | null;
}) {
  const blocked = channel.status !== 'active' || channel.tokenTier === 'expired';
  return (
    <ConfirmDialog
      wide
      title={`${RECOVERY_LABEL[action]} ${recoveryItems(action, count)}?`}
      busy={busy}
      onCancel={onCancel}
      returnFocus={returnFocus}
      actions={
        <>
          <button className="btn secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <BusyButton className="btn" busy={busy} busyLabel="Working…" onClick={onConfirm}>
            {RECOVERY_LABEL[action]} {count}
          </BusyButton>
        </>
      }
    >
      <p>
        {action === 'retry'
          ? 'Each goes back in the queue now with a fresh round of five attempts and a fresh wait for the live page. The last error stays on the row until the next attempt replaces it.'
          : 'Each goes back in the queue now. If nothing has changed - no new image, the same spent budget - the network ladder will hold it again on its next attempt.'}
      </p>
      {blocked && (
        <p className="budget-spent">
          <span aria-hidden="true">▲</span> This channel cannot post until its token is replaced, so these wait in
          the queue until then.
        </p>
      )}
    </ConfirmDialog>
  );
}

type ItemMove = 'placement' | QueueRecovery;

/** What the drawer's status line says once a move lands. */
function itemMovedText(move: ItemMove, placement: LinkPlacement): string {
  if (move === 'placement') {
    return `Placement set to ${PLACEMENT_LABEL[placement].toLowerCase()} - the post is composed afresh on its next attempt.`;
  }
  return move === 'retry' ? 'Back in the queue with a fresh round of attempts.' : 'Released - back in the queue.';
}

function ItemDrawer({
  id,
  channel,
  onClose,
  onChanged,
  returnFocus,
}: {
  id: string;
  channel: Channel;
  onClose: () => void;
  onChanged: () => void;
  returnFocus: () => HTMLElement | null;
}) {
  const [detail, setDetail] = useState<QueueItemDetail | null>(null);
  const [placement, setPlacement] = useState<LinkPlacement | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);

  const load = useCallback(() => {
    setLoadError(null);
    api<QueueItemDetail>(queueItemPath(id))
      .then((next) => {
        setDetail(next);
        setPlacement(next.item.placement);
      })
      .catch((e: unknown) => {
        captureError(e, { action: ACTIONS.distributionItemLoad, surface: SURFACES.channels });
        setLoadError(toApiError(e));
      });
  }, [id]);

  useEffect(load, [load]);

  const moves = useAction(() => {
    load();
    onChanged();
  });
  const busy = moves.busy;

  const item = detail?.item ?? null;
  const metrics = detail?.metrics ?? [];
  const counters = insightColumns(metrics, channel.network);
  const action = item ? recoveryAction(item) : null;
  const network = channel.network;
  const editable = item ? network.firstComment && placementEditable(item) : false;
  const title = item ? (item.title ?? item.slug) : 'Queue item';

  const move = async (what: ItemMove) => {
    if (!item || !placement) return;
    setStatus(null);
    const done = await moves.run(
      what,
      () =>
        what === 'placement'
          ? api(queueItemPlacementPath(item.id), { method: 'PUT', body: JSON.stringify({ placement }) })
          : api(queueItemRecoveryPath(item.id, what), { method: 'POST' }),
      {
        action: what === 'placement' ? ACTIONS.distributionPlacementSave : RECOVERY_ACTIONS[what],
        event: EVENTS.distributionItemActioned,
        props: {
          action: what,
          provider: channel.provider,
          count: 1,
          placement: what === 'placement' ? placement : undefined,
        },
        context: { provider: channel.provider, surface: SURFACES.channels },
      },
    );
    if (done) setStatus(itemMovedText(what, placement));
  };

  const reason = item ? rowReason(item) : null;
  const reasonDetail = item && reason ? drawerReasonDetail(item, reason) : null;
  return (
    <Drawer
      title={title}
      intro={
        <>
          {item && (
            <>
              <ToneBadge value={queueStatusBadge(item)} live={item.status === 'posting'} />{' '}
            </>
          )}
          {channelTitle(channel)}
          {item && (
            <>
              {' · '}
              <span className="mono">{item.slug}</span>
            </>
          )}
        </>
      }
      busy={busy !== null}
      onClose={onClose}
      returnFocus={returnFocus}
      footer={
        <>
          <span className="foot-status muted" role="status">
            {status}
          </span>
          <div className="action-group push-end">
            <button className="btn secondary" onClick={onClose} disabled={busy !== null}>
              Close
            </button>
            {item && editable && placement !== item.placement && (
              <BusyButton
                className="btn secondary"
                busy={busy === 'placement'}
                busyLabel="Saving…"
                disabled={busy !== null}
                onClick={() => void move('placement')}
              >
                Save placement
              </BusyButton>
            )}
            {action && (
              <BusyButton
                className="btn"
                busy={busy === action}
                busyLabel={RECOVERY_BUSY_LABEL[action]}
                disabled={busy !== null}
                onClick={() => void move(action)}
              >
                {RECOVERY_LABEL[action]} now
              </BusyButton>
            )}
          </div>
        </>
      }
    >
      {!detail && !loadError && <Skeleton widths={['70%']} label="Loading the queue item" />}
      <ApiErrorBanner error={loadError} onRetry={load} />
      <ApiErrorBanner error={moves.error} />
      {item && reason && reason.kind !== 'none' && (
        <div className={`reason-card ${reason.kind}`}>
          {reason.heading && (
            <strong>
              <span aria-hidden="true">{reason.glyph}</span> {reason.heading}
            </strong>
          )}
          {item.holdReason && <p>{holdReasonCopy(item.holdReason, channel).detail}</p>}
          {reasonDetail && <pre>{reasonDetail}</pre>}
        </div>
      )}

      {item && (
        <>
          {network.firstComment && (
            <div className="field">
              <span className="field-label" id={`placement-label-${item.id}`}>
                Placement <span className="opt">{editable ? 'change before it is sent' : 'fixed - already sent or sending'}</span>
              </span>
              <div className="placement-options" role="radiogroup" aria-labelledby={`placement-label-${item.id}`}>
                {(['first_comment', 'in_body'] as const).map((value) => (
                  <label key={value} className="placement-option">
                    <input
                      type="radio"
                      name={`placement-${item.id}`}
                      value={value}
                      checked={placement === value}
                      disabled={!editable || busy !== null}
                      onChange={() => setPlacement(value)}
                    />
                    <span>
                      <b>{PLACEMENT_LABEL[value]}</b>
                      <span className="hint">{PLACEMENT_HINT[value]}</span>
                    </span>
                  </label>
                ))}
              </div>
              {item.payload.renderedAt && item.payload.placement !== item.placement && (
                <p className="hint">
                  Composed as {PLACEMENT_LABEL[item.payload.placement].toLowerCase()}: the renderer could not keep the
                  placement it was queued with.
                </p>
              )}
            </div>
          )}

          <dl className="item-facts">
            <dt>Attempts</dt>
            <dd className="mono">{item.attempts} of 5</dd>
            <dt>{item.status === 'posted' ? 'Posted' : 'Due'}</dt>
            <dd>{fmtTime(item.status === 'posted' ? item.postedAt : item.scheduledAt)}</dd>
            <dt>Image</dt>
            <dd>
              {item.payload.imageUrl
                ? 'an image we may upload natively'
                : item.payload.imageSource
                  ? `none we may upload (the hero is ${item.payload.imageSource === 'found' ? 'a found photograph' : 'an operator upload'})`
                  : 'no hero image'}
            </dd>
            <dt>Post</dt>
            <dd>
              {item.remoteUrl ? (
                <a
                  href={item.remoteUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() =>
                    track(EVENTS.liveLinkOpened, {
                      target: LIVE_LINK_TARGETS.socialPost,
                      provider: channel.provider,
                      surface: SURFACES.channels,
                    })
                  }
                >
                  View on {providerLabel(channel.provider)} <span aria-hidden="true">↗</span>
                  <span className="sr"> (opens on {providerLabel(channel.provider)})</span>
                </a>
              ) : (
                <span className="muted">not posted yet</span>
              )}
            </dd>
            {!network.firstComment && (
              <>
                <dt>Link</dt>
                <dd>{linkFact(network)}</dd>
              </>
            )}
          </dl>

          <div className="field">
            <span className="field-label">
              Caption{' '}
              <span className="opt">
                {item.payload.renderedAt ? 'as it will be sent' : 'baseline - composed on the first attempt'} ·{' '}
                {captionLength(item.payload.caption, network.captionLimit)}
              </span>
            </span>
            <pre>{item.payload.caption}</pre>
          </div>

          <div className="field">
            <span className="field-label">Insights</span>
            {metrics.length === 0 ? (
              <EmptyState status="empty">
                <p className="muted">no readings yet - the first is taken an hour after the post lands</p>
              </EmptyState>
            ) : (
              <ScrollTable label="Insights readings for this post" stack>
                <table className="insights">
                  <thead>
                    <tr>
                      <th scope="col">Read at</th>
                      {counters.map((counter) => (
                        <th key={counter.key} scope="col">
                          {counter.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.map((m) => (
                      <tr key={m.fetched_at}>
                        <td className="stack-lead" data-label="Read at">
                          {fmtTime(m.fetched_at)}
                        </td>
                        {counters.map((counter) => (
                          <td key={counter.key} className="mono" data-label={counter.label}>
                            {m[counter.key] ?? '—'}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollTable>
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}

/**
 * Connect a channel, or replace the token behind one. The token field is a
 * password input, it is cleared the moment the request settles, and nothing the
 * agent answers with can contain it: the readback is presence only.
 */
function CredentialDrawer({
  mode,
  channel,
  connectable,
  initialProvider,
  onClose,
  onChanged,
  onDone,
}: {
  mode: 'connect' | 'replace';
  channel?: Channel;
  connectable: DistributionOverview['connectable'];
  initialProvider: string | null;
  onClose: () => void;
  onChanged: () => void;
  onDone: (channel: Channel) => void;
}) {
  const [provider, setProvider] = useState(initialProvider ?? connectable[0]?.provider ?? '');
  const [token, setToken] = useState('');
  const [tokenRef, setTokenRef] = useState('');
  const action = useAction(onChanged);
  const busy = action.busy !== null;
  const label = providerLabel(provider);
  const defaultRef = connectable.find((entry) => entry.provider === provider)?.defaultTokenRef ?? `${provider}-token`;
  const reconnecting = mode === 'replace' && channel?.status === 'disabled';
  // Without a pasted token the agent needs a secret it can already read: a
  // name typed here, or - reconnecting - the one the deployment still mounts.
  const namedSecret =
    mode === 'connect' ? tokenRef.trim() !== '' : reconnecting && channel?.credential.source === 'environment';
  const canSubmit = provider !== '' && (token.trim() !== '' || namedSecret);

  const save = (): Promise<{ channel: Channel }> => {
    // A pasted token for an existing channel always goes through the replace
    // route, which refuses a token for a different account and brings a
    // disconnected channel back. Only a reconnect with nothing pasted - the
    // deployment still mounts the secret - is a connect by name.
    const byName = mode === 'connect' || token.trim() === '' || !channel;
    return byName
      ? api<{ channel: Channel }>(DISTRIBUTION_CHANNELS_PATH, {
          method: 'POST',
          body: JSON.stringify({
            provider,
            token: token.trim() || undefined,
            tokenRef: (mode === 'connect' ? tokenRef.trim() : channel?.tokenRef) || undefined,
          }),
        })
      : api<{ channel: Channel }>(channelCredentialPath(channel.id), {
          method: 'PUT',
          body: JSON.stringify({ token: token.trim() }),
        });
  };

  const submit = async () => {
    const done = await action.run('save', save, {
      action: mode === 'connect' ? ACTIONS.channelConnect : ACTIONS.channelTokenReplace,
      event: EVENTS.channelActioned,
      props: (res) => ({
        action: mode === 'connect' ? 'connect' : reconnecting ? 'reconnect' : 'replace_token',
        provider,
        status: res.channel.status,
        value_present: token.trim() !== '',
      }),
      context: { provider, surface: SURFACES.channels },
    });
    // Never keep the pasted value around longer than the request that needed it.
    setToken('');
    if (done) onDone(done.result.channel);
  };

  const heading =
    mode === 'connect'
      ? `Connect ${label || 'a channel'}`
      : reconnecting && channel
        ? `Reconnect ${channelTitle(channel)}`
        : `Replace the ${label} token`;
  const metaSignIn = offersMetaSignIn(provider);
  const pasteIntro =
    mode === 'connect'
      ? 'paste an access token for the account to post as. A token is checked with the network before anything is saved, so a wrong or under-scoped one is refused here rather than failing every post.'
      : `paste the new token for ${channel ? channelName(channel) : 'this channel'}. It must post as the same account (${channel?.externalAccountId}); a token for a different account is a new channel.`;

  return (
    <Drawer
      title={heading}
      intro={metaSignIn ? `Sign in with Meta, or ${pasteIntro}` : pasteIntro.charAt(0).toUpperCase() + pasteIntro.slice(1)}
      busy={busy}
      onClose={onClose}
      footer={
        <div className="action-group push-end">
          <button className="btn secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <BusyButton className="btn" busy={busy} busyLabel="Checking…" disabled={!canSubmit} onClick={() => void submit()}>
            {mode === 'connect' ? 'Connect' : reconnecting ? 'Reconnect' : 'Replace token'}
          </BusyButton>
        </div>
      }
    >
      {metaSignIn && (
        <div className="meta-signin">
          <MetaSignInButton provider={provider} disabled={busy} />
          <div className="or-rule">or paste a token</div>
        </div>
      )}

      {mode === 'connect' && connectable.length > 1 && (
        <div className="field">
          <label htmlFor="connect-provider">Network</label>
          <select
            id="connect-provider"
            className="select"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            disabled={busy}
          >
            {connectable.map((entry) => (
              <option key={entry.provider} value={entry.provider}>
                {providerLabel(entry.provider)}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="field">
        <label htmlFor="connect-token">
          Access token {mode === 'connect' ? <span className="opt">or name a mounted secret below</span> : <span className="req">required</span>}
        </label>
        <input
          id="connect-token"
          className="input mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="paste the token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          disabled={busy}
        />
        <p className="hint">
          Never shown again: the panel only ever reads back whether a token is stored and where it came from.
        </p>
      </div>

      {mode === 'connect' && (
        <div className="field">
          <label htmlFor="connect-ref">
            Secret name <span className="opt">optional</span>
          </label>
          <input
            id="connect-ref"
            className="input mono"
            placeholder={defaultRef}
            value={tokenRef}
            onChange={(e) => setTokenRef(e.target.value)}
            disabled={busy}
          />
          <p className="hint">
            The name the token is stored under. It starts with <span className="mono">{provider}-</span> or{' '}
            <span className="mono">channel-</span>, and each account needs its own - a name another channel
            already uses is refused. Leave the token empty and name a secret the deployment already
            mounts (for example <span className="mono">{defaultRef}</span> → <span className="mono">{defaultRef.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}</span>)
            to connect without pasting it here.
          </p>
        </div>
      )}

      <div className="callout">
        <span className="ci" aria-hidden="true">
          ⓘ
        </span>
        <span>
          Pasted tokens are kept in the platform database under the secret name, never in a log, a queue error
          or anything this panel receives. Disconnecting deletes a pasted token.
        </span>
      </div>
      {action.error && (
        <div className="field-error" role="alert">
          <span aria-hidden="true">✕</span> {agentRefusalText(action.error)}
        </div>
      )}
    </Drawer>
  );
}

function DisconnectDialog({
  channel,
  onCancel,
  onChanged,
  onDone,
}: {
  channel: Channel;
  onCancel: () => void;
  onChanged: () => void;
  onDone: (message: string) => void;
}) {
  const action = useAction(onChanged);
  const busy = action.busy !== null;
  const label = channelTitle(channel);
  const queueNote = disconnectQueueNote(channel.counts);

  const disconnect = async () => {
    const done = await action.run(
      'disconnect',
      () =>
        api<{ credentialRemoved: boolean; environmentSecret: boolean }>(channelPath(channel.id), {
          method: 'DELETE',
        }),
      {
        action: ACTIONS.channelDisconnect,
        event: EVENTS.channelActioned,
        props: { action: 'disconnect', provider: channel.provider, status: 'disabled' },
        context: { provider: channel.provider, surface: SURFACES.channels },
      },
    );
    if (!done) return;
    const res = done.result;
    onDone(
      `Disconnected ${label}.` +
        (res.credentialRemoved ? ' The pasted token was deleted.' : '') +
        (res.environmentSecret
          ? ` The token still comes from the deployment's secret store (${channel.tokenRef}) - remove it there if it should go too.`
          : ''),
    );
  };

  return (
    <ConfirmDialog
      title={`Disconnect ${label}?`}
      busy={busy}
      onCancel={onCancel}
      actions={
        <>
          <button className="btn secondary" onClick={onCancel} disabled={busy}>
            Keep connected
          </button>
          <BusyButton className="btn danger" busy={busy} busyLabel="Disconnecting…" onClick={() => void disconnect()}>
            Disconnect
          </BusyButton>
        </>
      }
    >
      <p>Nothing more is posted to this account, and new articles are not queued for it.</p>
      <p className="muted">
        {queueNote && `${queueNote} `}
        Posting history and insights are kept.
        {channel.credential.source === 'panel' ? ' The pasted token is deleted.' : ''}
      </p>
      {action.error && (
        <div className="field-error" role="alert">
          <span aria-hidden="true">✕</span> {agentRefusalText(action.error)}
        </div>
      )}
    </ConfirmDialog>
  );
}

/** Meta's "f" mark: the circle in the button's text colour, the letter in its fill. */
function FacebookMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="currentColor" />
      <path
        className="fb-f"
        d="M13.3 20v-7h2.4l.4-2.8h-2.8V8.4c0-.8.3-1.3 1.4-1.3h1.5V4.6c-.3 0-1.1-.1-2.1-.1-2.2 0-3.6 1.3-3.6 3.7v2H8.1V13h2.4v7z"
      />
    </svg>
  );
}

/**
 * Continue with Facebook: starts a sign-in on the agent and sends the operator
 * to Meta's dialog. Disabled, with the settings it waits for and the redirect
 * address to register, while the agent has no Meta app.
 */
function MetaSignInButton({ provider, disabled }: { provider: string; disabled: boolean }) {
  const origin = window.location.origin;
  const { data: status, error } = usePoll<{ meta_sign_in: MetaSignInStatus }>(metaSignInStatusPath(origin), META_STATUS_POLL_MS);
  const noop = useCallback(() => {}, []);
  const action = useAction(noop);
  const meta = status?.meta_sign_in ?? null;
  const missingId = 'meta-signin-missing';

  const start = async () => {
    const done = await action.run(
      'start',
      () =>
        api<{ sign_in: MetaSignInStart }>(META_SIGN_INS_PATH, { method: 'POST', body: JSON.stringify({ origin }) }),
      {
        action: ACTIONS.metaSignInStart,
        event: EVENTS.metaSignInStarted,
        props: { provider },
        context: { provider, surface: SURFACES.channels },
      },
    );
    if (done) window.location.assign(done.result.sign_in.authorizeUrl);
  };

  return (
    <>
      <BusyButton
        className="btn btn-meta"
        busy={action.busy !== null}
        busyLabel="Opening Meta…"
        disabled={disabled || !meta?.available}
        aria-describedby={meta && !meta.available ? missingId : undefined}
        onClick={() => void start()}
      >
        <FacebookMark />
        Continue with Facebook
      </BusyButton>
      {meta && !meta.available && (
        <p className="signin-note budget-spent" id={missingId}>
          <span aria-hidden="true">▲</span>
          <span>
            {metaMissingNote(meta.missing)} Register <span className="mono">{meta.redirectUri}</span> as a valid
            OAuth redirect URI in the Meta app.
          </span>
        </p>
      )}
      {!meta && error && <ApiErrorBanner error={error} />}
      {action.error && (
        <div className="field-error" role="alert">
          <span aria-hidden="true">✕</span> {agentRefusalText(action.error)}
        </div>
      )}
    </>
  );
}

/**
 * Finishing a Meta sign-in: the code Meta sent back goes to the agent once,
 * the Pages it lists are ticked here, and the ticked ones connect. A cancelled
 * or refused sign-in says so, connects nothing and offers another try.
 */
function MetaSignInDrawer({
  callback,
  onClose,
  onChanged,
  onDone,
}: {
  callback: MetaCallback;
  onClose: () => void;
  onChanged: () => void;
  onDone: (outcome: MetaSignInConnection) => void;
}) {
  const noop = useCallback(() => {}, []);
  const exchange = useAction(noop);
  const connect = useAction(onChanged);
  const [signIn, setSignIn] = useState<MetaSignInExchange | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // The code works once: a second effect run, as StrictMode makes, must not send it again.
  const handled = useRef(false);
  const runExchange = exchange.run;

  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    if (callback.kind !== 'code') {
      track(EVENTS.metaSignInCompleted, {
        outcome: callback.kind === 'cancelled' ? META_SIGN_IN_OUTCOMES.cancelled : META_SIGN_IN_OUTCOMES.refused,
        count: 0,
      });
      return;
    }
    void runExchange(
      'exchange',
      () =>
        api<{ sign_in: MetaSignInExchange }>(META_SIGN_IN_EXCHANGE_PATH, {
          method: 'POST',
          body: JSON.stringify({ code: callback.code, state: callback.state }),
        }),
      {
        action: ACTIONS.metaSignInExchange,
        event: EVENTS.metaSignInCompleted,
        props: (res) => ({ outcome: META_SIGN_IN_OUTCOMES.listed, count: res.sign_in.candidates.length }),
        context: { surface: SURFACES.channels },
      },
    ).then((done) => {
      if (!done) {
        track(EVENTS.metaSignInCompleted, { outcome: META_SIGN_IN_OUTCOMES.refused, count: 0 });
        return;
      }
      setSignIn(done.result.sign_in);
      setPicked(initialPicks(done.result.sign_in.candidates));
    });
  }, [callback, runExchange]);

  const busy = connect.busy !== null;
  const candidates = signIn?.candidates ?? [];
  const declinedNote = instagramDeclinedNote(signIn?.instagramDeclined ?? []);

  const toggle = (id: string, on: boolean) => {
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const submit = async () => {
    if (!signIn) return;
    const candidateIds = [...picked];
    const done = await connect.run(
      'connect',
      () =>
        api<{ sign_in: MetaSignInConnection }>(metaSignInConnectPath(signIn.id), {
          method: 'POST',
          body: JSON.stringify({ candidateIds }),
        }),
      {
        action: ACTIONS.metaAccountsConnect,
        event: EVENTS.metaAccountsConnected,
        props: (res) => ({ count: res.sign_in.channels.length, failed_count: res.sign_in.failures.length }),
        context: { surface: SURFACES.channels },
      },
    );
    if (done) onDone(done.result.sign_in);
  };

  const failure =
    callback.kind === 'cancelled'
      ? SIGN_IN_CANCELLED
      : callback.kind === 'failed'
        ? `Meta did not sign you in: ${callback.message}`
        : exchange.error
          ? agentRefusalText(exchange.error)
          : null;

  return (
    <Drawer
      title={signIn ? 'Choose what to connect' : 'Continue with Facebook'}
      intro={
        signIn && candidates.length > 0
          ? 'Pages you manage on Meta, and the Instagram professional account linked to each.'
          : undefined
      }
      busy={busy}
      onClose={onClose}
      footer={
        <>
          {signIn && candidates.length > 0 && (
            <span className="foot-status muted" role="status">
              {picked.size} selected
            </span>
          )}
          <div className="action-group push-end">
            <button className="btn secondary" onClick={onClose} disabled={busy}>
              {signIn && candidates.length > 0 ? 'Cancel' : 'Close'}
            </button>
            {signIn && candidates.length > 0 && (
              <BusyButton
                className="btn"
                busy={busy}
                busyLabel="Connecting…"
                disabled={picked.size === 0}
                onClick={() => void submit()}
              >
                Connect {picked.size}
              </BusyButton>
            )}
          </div>
        </>
      }
    >
      {exchange.busy !== null && <Skeleton widths={['70%', '55%']} label="Reading your Pages from Meta" />}

      {failure && (
        <>
          <div className="field-error signin-failure" role="alert">
            <span aria-hidden="true">✕</span> {failure}
          </div>
          <p className="muted">Nothing was connected.</p>
          <div className="meta-signin">
            <MetaSignInButton provider="facebook" disabled={false} />
          </div>
        </>
      )}

      {signIn && candidates.length === 0 && (
        <EmptyState status="empty">
          <p className="muted">Meta lists no Pages you manage.</p>
        </EmptyState>
      )}

      {candidates.length > 0 && (
        <FieldGroup
          id="meta-signin-pages"
          legend="Pages and Instagram accounts"
          error={connect.error ? agentRefusalText(connect.error) : undefined}
        >
          {declinedNote && <p className="hint">{declinedNote}</p>}
          <ul className="pick-list">
            {signInPages(candidates).map(({ page, linked }) => (
              <li key={page.id} className="pick-page">
                <CandidateLine candidate={page} picked={picked} busy={busy} onToggle={toggle} />
                {linked.map((account) => (
                  <CandidateLine key={account.id} candidate={account} picked={picked} busy={busy} onToggle={toggle} />
                ))}
                {!page.linkedPageId && linked.length === 0 && !declinedNote && (
                  <div className="pick-none">{NO_LINKED_ACCOUNT}</div>
                )}
              </li>
            ))}
          </ul>
        </FieldGroup>
      )}
    </Drawer>
  );
}

/** One account in the picker: a Page, or the Instagram account linked to it on the line beneath. */
function CandidateLine({
  candidate,
  picked,
  busy,
  onToggle,
}: {
  candidate: SignInCandidate;
  picked: ReadonlySet<string>;
  busy: boolean;
  onToggle: (id: string, on: boolean) => void;
}) {
  const pickable = candidatePickable(candidate);
  const badge = candidateBadge(candidate);
  return (
    <label className={`pick-line${pickable ? '' : ' off'}`}>
      <input
        type="checkbox"
        aria-label={candidateCheckboxLabel(candidate)}
        checked={picked.has(candidate.id)}
        disabled={!pickable || busy}
        onChange={(e) => onToggle(candidate.id, e.target.checked)}
      />
      <span className="chan-glyph" aria-hidden="true">
        {providerLabel(candidate.provider).charAt(0)}
      </span>
      <span>
        <span className="pick-name">{candidate.displayName}</span>
        <span className="pick-id">{candidate.externalAccountId}</span>
      </span>
      {badge && <ToneBadge value={badge} />}
    </label>
  );
}
