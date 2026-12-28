import { useId, useState, type ReactNode } from 'react';
import { ACTIONS, CLAUDE_POOL_TOKEN_ACTIONS, EVENTS, SURFACES, captureError, track } from '../analytics';
import {
  api,
  CLAUDE_POOL_PATH,
  CLAUDE_POOL_ROTATION_PATH,
  CLAUDE_POOL_TOKENS_PATH,
  claudePoolTokenCheckPath,
  claudePoolTokenEnabledPath,
  claudePoolTokenPath,
  type ClaudePool,
  type ClaudePoolReply,
  type ClaudePoolToken,
} from '../api';
import { agentRefusalText, toApiError } from '../api-error';
import {
  poolAddBlocker,
  poolHeldLine,
  poolMeters,
  poolSummary,
  poolTokenBadge,
  poolTokenInUse,
  poolTokenNote,
  poolUnavailableLine,
  POOL_UNAVAILABLE_BADGE,
  rollbackState,
  rotationSwitch,
  type RollbackState,
} from '../claude-pool';
import { claudeUsageOutcome, type UsageClock } from '../claude-usage';
import { ApiErrorBanner, BusyButton, ConfirmDialog, Field, StaleNote, Switch, ToneBadge } from '../components';
import { useAction, useFieldErrors, usePlatform, usePoll } from '../hooks';
import '../claude-pool.css';

type PoolAction = ReturnType<typeof useAction>;

/** The one overlay this section opens. */
type Overlay = { kind: 'remove'; token: ClaudePoolToken } | null;

const POOL_POLL_MS = 30_000;

/**
 * The Claude token pool inside the Claude engine panel: the site's rotation
 * switch, the single token's row as the rollback (drawn by `rollbackRow`, which
 * is told whether it is in use), each pool token's card and the Add form.
 * Removing a token asks first; every other change runs at once.
 */
export function ClaudeTokenPool({ rollbackRow }: { rollbackRow: (state: RollbackState | null) => ReactNode }) {
  const platform = usePlatform();
  const { data, error, refresh } = usePoll<ClaudePoolReply>(CLAUDE_POOL_PATH, POOL_POLL_MS);
  const action = useAction(refresh);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const pool = data?.claude_pool ?? null;

  if (!pool) {
    return (
      <>
        {rollbackRow(null)}
        {error ? (
          <div className="panel-error">
            <ApiErrorBanner error={error} onRetry={refresh} />
          </div>
        ) : (
          <p className="muted panel-loading" role="status">
            Loading the token pool…
          </p>
        )}
      </>
    );
  }

  const clock: UsageClock = { now: new Date() };
  const rotation = rotationSwitch(pool, platform.name);
  const switchRotation = (on: boolean) =>
    void action.run(
      'rotation',
      () => api<ClaudePoolReply>(CLAUDE_POOL_ROTATION_PATH, { method: 'PUT', body: JSON.stringify({ rotation: on }) }),
      {
        action: ACTIONS.claudePoolRotationSwitch,
        event: EVENTS.claudePoolRotationSwitched,
        props: { rotation: on, surface: SURFACES.settings },
      },
    );

  return (
    <>
      <div className="pool-rotation">
        <Switch
          checked={rotation.checked}
          disabled={rotation.disabled}
          busy={action.busy === 'rotation'}
          onChange={switchRotation}
        >
          Rotate across the token pool for {platform.name}
        </Switch>
        {rotation.note && <p className="pool-note">{rotation.note}</p>}
      </div>
      {rollbackRow(rollbackState(pool))}
      {action.error && !overlay && (
        <div className="panel-error">
          <ApiErrorBanner error={action.error} />
        </div>
      )}
      {error && (
        <div className="panel-error">
          <ApiErrorBanner error={error} onRetry={refresh} />
        </div>
      )}
      {pool.readable ? (
        <PoolTokens
          pool={pool}
          clock={clock}
          action={action}
          stale={error !== null}
          onRemove={(token) => {
            action.clearError();
            setOverlay({ kind: 'remove', token });
          }}
          onChanged={refresh}
        />
      ) : (
        <>
          <h3 className="pool-sub-h">Claude subscription tokens</h3>
          <div className="usage-row">
            <ToneBadge value={POOL_UNAVAILABLE_BADGE} />
            <span role="alert" className="usage-line">
              {poolUnavailableLine(pool)}
            </span>
            <button type="button" className="btn secondary small" onClick={refresh}>
              Try again
            </button>
          </div>
        </>
      )}
      {overlay?.kind === 'remove' && (
        <RemoveConfirm token={overlay.token} action={action} onClose={() => setOverlay(null)} />
      )}
    </>
  );
}

/** The list of pool tokens and the Add form under it. */
function PoolTokens({
  pool,
  clock,
  action,
  stale,
  onRemove,
  onChanged,
}: {
  pool: ClaudePool;
  clock: UsageClock;
  action: PoolAction;
  /** The list is the last one the agent returned, and the poll is failing. */
  stale: boolean;
  onRemove: (token: ClaudePoolToken) => void;
  onChanged: () => void;
}) {
  const held = poolHeldLine(pool, clock);
  // A fresh form after each add, so the emptied fields do not show as missing.
  const [addForm, setAddForm] = useState(0);
  return (
    <>
      {held && (
        <div className="usage-row">
          <span role="status" className="usage-line held">
            {held}
          </span>
        </div>
      )}
      <h3 className="pool-sub-h">
        Claude subscription tokens <span className="sum-meta">{poolSummary(pool)}</span>
      </h3>
      {pool.tokens.length > 0 && (
        <ul className={stale ? 'pool-list stale' : 'pool-list'} aria-label="Claude subscription tokens">
          {pool.tokens.map((token) => (
            <TokenCard
              key={token.id}
              token={token}
              pool={pool}
              clock={clock}
              action={action}
              onRemove={() => onRemove(token)}
              onChanged={onChanged}
            />
          ))}
        </ul>
      )}
      <StaleNote stale={stale && pool.tokens.length > 0} />
      <AddTokenForm
        key={addForm}
        blocker={poolAddBlocker(pool)}
        action={action}
        onAdded={() => {
          setAddForm((n) => n + 1);
          onChanged();
        }}
      />
    </>
  );
}

/** One pool token: its state, its two windows, and Enabled, Check usage now, Replace token and Remove. */
function TokenCard({
  token,
  pool,
  clock,
  action,
  onRemove,
  onChanged,
}: {
  token: ClaudePoolToken;
  pool: ClaudePool;
  clock: UsageClock;
  action: PoolAction;
  onRemove: () => void;
  onChanged: () => void;
}) {
  const replaceId = useId();
  const [replacing, setReplacing] = useState(false);
  const badge = poolTokenBadge(token, pool, clock);
  const note = poolTokenNote(token, clock);
  const meters = poolMeters(token.usage, clock);

  const switchEnabled = (enabled: boolean) =>
    void action.run(
      `enabled:${token.id}`,
      () =>
        api<ClaudePoolReply>(claudePoolTokenEnabledPath(token.id), { method: 'PUT', body: JSON.stringify({ enabled }) }),
      {
        action: ACTIONS.claudePoolTokenSwitch,
        event: EVENTS.claudePoolTokenActioned,
        props: {
          action: enabled ? CLAUDE_POOL_TOKEN_ACTIONS.enable : CLAUDE_POOL_TOKEN_ACTIONS.disable,
          surface: SURFACES.settings,
        },
      },
    );
  const check = () =>
    void action.run(`check:${token.id}`, () => api<ClaudePoolReply>(claudePoolTokenCheckPath(token.id), { method: 'POST' }), {
      action: ACTIONS.claudePoolTokenCheck,
      event: EVENTS.claudePoolTokenActioned,
      props: (reply) => {
        const checked = reply.claude_pool.tokens.find((candidate) => candidate.id === token.id);
        return {
          action: CLAUDE_POOL_TOKEN_ACTIONS.check,
          ...(checked ? { status: claudeUsageOutcome(checked.usage) } : {}),
          surface: SURFACES.settings,
        };
      },
    });

  return (
    <li className={poolTokenInUse(token, pool) ? 'pool-card in-use' : 'pool-card'}>
      <div className="pool-head">
        <div className="pool-id">
          <h4 className="pool-name">{token.name}</h4>
          {badge && <ToneBadge value={badge} />}
        </div>
        <div className="pool-acts">
          <Switch
            small
            checked={token.enabled}
            label={`Enabled, ${token.name}`}
            busy={action.busy === `enabled:${token.id}`}
            onChange={switchEnabled}
          >
            Enabled
          </Switch>
          <BusyButton
            className="btn secondary small"
            busy={action.busy === `check:${token.id}`}
            busyLabel="Checking…"
            disabled={token.refusal !== null}
            aria-label={`Check usage now, ${token.name}`}
            onClick={check}
          >
            Check usage now
          </BusyButton>
          <button
            type="button"
            className={token.unavailable ? 'btn secondary small' : 'btn ghost small'}
            aria-label={`Replace ${token.name}`}
            aria-expanded={replacing}
            aria-controls={replaceId}
            onClick={() => setReplacing((open) => !open)}
          >
            Replace token
          </button>
          <button type="button" className="btn ghost small" aria-label={`Remove ${token.name}`} onClick={onRemove}>
            Remove
          </button>
        </div>
      </div>
      <div className="pool-meters">
        {meters.map((meter) => (
          <div key={meter.label} className="pool-meter">
            <div className="pool-meter-top">
              <span className="pool-meter-label">{meter.label}</span>
              <b>{meter.shown}</b>
            </div>
            <div className="pool-bar" role="img" aria-label={meter.ariaLabel}>
              <i className={meter.tone === 'ok' ? undefined : meter.tone} style={{ width: `${meter.fill}%` }} />
            </div>
            {meter.reset && <span className="pool-meter-reset">{meter.reset}</span>}
          </div>
        ))}
      </div>
      <p className={note.tone === 'plain' ? 'pool-note' : `pool-note ${note.tone}`}>{note.text}</p>
      {replacing && (
        <ReplaceTokenForm
          id={replaceId}
          token={token}
          action={action}
          onDone={() => {
            setReplacing(false);
            onChanged();
          }}
          onCancel={() => setReplacing(false)}
        />
      )}
    </li>
  );
}

/** What a token form shows beside its token field: the agent's refusal, or nothing. */
function useTokenRefusal(): {
  refusal: string | null;
  outage: ReturnType<typeof toApiError> | null;
  report: (e: unknown) => void;
  clear: () => void;
} {
  const [refusal, setRefusal] = useState<string | null>(null);
  const [outage, setOutage] = useState<ReturnType<typeof toApiError> | null>(null);
  return {
    refusal,
    outage,
    // A token the agent refused is the field's fault; an outage is not.
    report: (e) => {
      const error = toApiError(e);
      if (error.kind === 'request') setRefusal(agentRefusalText(error));
      else setOutage(error);
    },
    clear: () => {
      setRefusal(null);
      setOutage(null);
    },
  };
}

/** Add a token: its name and its value, checked with Anthropic by the agent before anything is saved. */
function AddTokenForm({ blocker, action, onAdded }: { blocker: string | null; action: PoolAction; onAdded: () => void }) {
  const nameId = useId();
  const tokenId = useId();
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const server = useTokenRefusal();
  const fields = useFieldErrors<'name' | 'token'>({
    name: name.trim() === '' ? 'Give the token a name.' : undefined,
    token: value.trim() === '' ? 'Paste a token.' : undefined,
  });
  const full = blocker !== null;

  const add = () =>
    void action.runExclusive('add', async () => {
      server.clear();
      if (!fields.submit()) return;
      try {
        await api<ClaudePoolReply>(CLAUDE_POOL_TOKENS_PATH, {
          method: 'POST',
          body: JSON.stringify({ name: name.trim(), token: value }),
        });
      } catch (e) {
        captureError(e, { action: ACTIONS.claudePoolTokenAdd, surface: SURFACES.settings });
        server.report(e);
        return;
      }
      track(EVENTS.claudePoolTokenActioned, { action: CLAUDE_POOL_TOKEN_ACTIONS.add, surface: SURFACES.settings });
      onAdded();
    });

  return (
    <>
      <h3 className="pool-sub-h">Add a token</h3>
      <div className="fields">
        <Field id={nameId} label="Token name" error={full ? undefined : fields.shown('name')}>
          {(control) => (
            <input
              {...control}
              className="input"
              autoComplete="off"
              maxLength={60}
              disabled={full}
              placeholder="Shown in this list, for example Team account"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => fields.touch('name')}
            />
          )}
        </Field>
        <Field
          id={tokenId}
          label={
            <>
              Claude subscription token <span className="opt">(all sites)</span>
            </>
          }
          error={full ? undefined : (server.refusal ?? fields.shown('token'))}
        >
          {(control) => (
            <input
              {...control}
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              disabled={full}
              placeholder="Paste the token from claude setup-token"
              value={value}
              onChange={(e) => {
                server.clear();
                setValue(e.target.value);
              }}
              onBlur={() => fields.touch('token')}
            />
          )}
        </Field>
      </div>
      {server.outage && (
        <div className="panel-error">
          <ApiErrorBanner error={server.outage} />
        </div>
      )}
      <div className="pool-actions">
        <BusyButton
          className="btn secondary"
          busy={action.busy === 'add'}
          busyLabel="Checking the token…"
          disabled={full}
          onClick={add}
        >
          Add token
        </BusyButton>
        {blocker && <span className="why">{blocker}</span>}
      </div>
    </>
  );
}

/** A new value for one token, checked with Anthropic by the agent; a refused one changes nothing. */
function ReplaceTokenForm({
  id,
  token,
  action,
  onDone,
  onCancel,
}: {
  id: string;
  token: ClaudePoolToken;
  action: PoolAction;
  onDone: () => void;
  onCancel: () => void;
}) {
  const fieldId = useId();
  const [value, setValue] = useState('');
  const server = useTokenRefusal();
  const fields = useFieldErrors<'token'>({ token: value.trim() === '' ? 'Paste a token.' : undefined });
  const busy = action.busy === `replace:${token.id}`;

  const save = () =>
    void action.runExclusive(`replace:${token.id}`, async () => {
      server.clear();
      if (!fields.submit()) return;
      try {
        await api<ClaudePoolReply>(claudePoolTokenPath(token.id), { method: 'PUT', body: JSON.stringify({ token: value }) });
      } catch (e) {
        captureError(e, { action: ACTIONS.claudePoolTokenReplace, surface: SURFACES.settings });
        server.report(e);
        return;
      }
      track(EVENTS.claudePoolTokenActioned, { action: CLAUDE_POOL_TOKEN_ACTIONS.replace, surface: SURFACES.settings });
      onDone();
    });

  return (
    <div className="pool-replace" id={id}>
      <div className="fields">
        <Field id={fieldId} label="New Claude subscription token" error={server.refusal ?? fields.shown('token')}>
          {(control) => (
            <input
              {...control}
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste the token from claude setup-token"
              value={value}
              onChange={(e) => {
                server.clear();
                setValue(e.target.value);
              }}
              onBlur={() => fields.touch('token')}
            />
          )}
        </Field>
      </div>
      {server.outage && <ApiErrorBanner error={server.outage} />}
      <div className="pool-actions">
        <BusyButton busy={busy} busyLabel="Checking the token…" onClick={save}>
          Save new token
        </BusyButton>
        <button type="button" className="btn secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Remove asks first: the token is deleted for every site and cannot be read back. */
function RemoveConfirm({ token, action, onClose }: { token: ClaudePoolToken; action: PoolAction; onClose: () => void }) {
  const busy = action.busy === `remove:${token.id}`;
  const remove = async () => {
    const done = await action.run(
      `remove:${token.id}`,
      () => api<ClaudePoolReply>(claudePoolTokenPath(token.id), { method: 'DELETE' }),
      {
        action: ACTIONS.claudePoolTokenRemove,
        event: EVENTS.claudePoolTokenActioned,
        props: { action: CLAUDE_POOL_TOKEN_ACTIONS.remove, surface: SURFACES.settings },
      },
    );
    if (done) onClose();
  };
  return (
    <ConfirmDialog
      title={`Remove ${token.name}?`}
      busy={busy}
      onCancel={onClose}
      actions={
        <>
          <button type="button" className="btn secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <BusyButton className="btn danger" busy={busy} busyLabel="Removing…" onClick={() => void remove()}>
            Remove token
          </BusyButton>
        </>
      }
    >
      <p>Its token is deleted for every site and cannot be read back. Claude work carries on with the other tokens.</p>
      {action.error && <ApiErrorBanner error={action.error} />}
    </ConfirmDialog>
  );
}
