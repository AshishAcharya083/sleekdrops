import { useEffect, useId, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { describeApiError, type ApiError } from './api-error';
import { fmtEventTime, isEventExpired, type EditionInfo } from './platform';
import {
  budgetMinutes,
  elapsedBand,
  fmtSeconds,
  OUT_OF_DATE_LABEL,
  type ElapsedBand,
} from './stages';

const STATUS_COLOR: Record<string, string> = {
  done: 'green',
  published: 'green',
  approved: 'green',
  running: 'blue',
  queued: 'blue',
  suggested: 'blue',
  draft: 'gray',
  waiting_approval: 'amber',
  failed: 'red',
  rejected: 'red',
  cancelled: 'red',
  // A run the budget stopped is not a run that failed: it has partial output
  // saved and a retry that is expected to work, so it never wears the filled
  // red of a failure. Dashed outline plus the clock glyph below.
  timed_out: 'timeout',
};

/**
 * Glyphs for the statuses whose colour is load-bearing, so the difference
 * survives a monochrome screen or a red/green colour deficiency.
 */
const STATUS_GLYPH: Record<string, string> = {
  timed_out: '⏱',
  failed: '✕',
  cancelled: '⊘',
};

export function Badge({ value }: { value: string }) {
  const glyph = STATUS_GLYPH[value];
  return (
    <span className={`badge ${STATUS_COLOR[value] ?? ''}`}>
      {glyph && <span aria-hidden="true">{glyph}</span>}
      {value.replace(/_/g, ' ')}
    </span>
  );
}

/** A pill whose colour its caller has already decided, with an optional glyph the words do not depend on. */
export interface ToneBadgeValue {
  tone: 'green' | 'amber' | 'red' | 'gray';
  label: string;
  glyph?: string;
}

export function ToneBadge({ value }: { value: ToneBadgeValue }) {
  return (
    <span className={`badge ${value.tone}`}>
      {value.glyph && <span aria-hidden="true">{value.glyph}</span>}
      {value.label}
    </span>
  );
}

/** A stage whose stored output a retry has superseded. */
export function OutOfDateBadge() {
  return (
    <span className="badge outline-amber" title="Regenerated when the retry reaches this stage">
      {OUT_OF_DATE_LABEL}
    </span>
  );
}

/**
 * An event-bound piece whose kick-off has passed. A preview of a game already
 * played reads as wrong, not as old, so it is marked rather than left to the
 * date column.
 */
export function ExpiredBadge() {
  return (
    <span className="badge red" title="Kick-off has passed - this preview is out of date">
      <span aria-hidden="true">⌛</span>
      Expired
    </span>
  );
}

/**
 * The edition a piece is written for and, when it is event-bound, its kick-off
 * in that edition's own time zone - plus the Expired mark once it has passed.
 */
export function EditionEvent({
  editionId,
  edition,
  eventStartsAt,
}: {
  editionId: string | null;
  edition: EditionInfo | null;
  eventStartsAt: string | null;
}) {
  return (
    <span className="edition-event">
      {editionId && <span className="badge gray">{edition?.name ?? editionId}</span>}
      {eventStartsAt && (
        <span className="event-time" title="Event start">
          <span aria-hidden="true">🗓</span> {fmtEventTime(eventStartsAt, edition)}
        </span>
      )}
      {isEventExpired(eventStartsAt) && <ExpiredBadge />}
    </span>
  );
}

const BAND_MARK: Record<ElapsedBand, string> = { normal: '·', warn: '▲', over: '⏱' };
const BAND_WORD: Record<ElapsedBand, string> = {
  normal: 'within the stage budget',
  warn: 'past half the stage budget',
  over: 'past the stage budget',
};

/**
 * The band of a run whose own clock is on no payload the panel holds: one the
 * budget stopped is past it by definition, and a live one is only ever shown
 * this way on the triage surface, which it reached by being at least at the
 * soft bound.
 */
const unmeasuredBand = (status?: string | null): ElapsedBand =>
  status === 'timed_out' ? 'over' : 'warn';

/**
 * An elapsed time against the budget its stage runs under. The band carries a
 * glyph and prints the budget next to the figure, so the warning never rests
 * on the colour alone - and a run that has been going for 2702 minutes cannot
 * render as an ordinary duration.
 *
 * A null budget is a run this panel cannot place on a stage - a topic search,
 * or an agent it does not know. That one prints as a plain duration: there is
 * no threshold it is measured against, and printing one would be a claim the
 * panel cannot make. A null elapsed is the same rule for the other figure: the
 * band and the budget still render, the duration itself prints as unknown
 * rather than as a number nothing measured.
 */
export function Elapsed({
  seconds,
  budgetSeconds,
  status,
  meter = false,
}: {
  seconds: number | null;
  budgetSeconds: number | null;
  status?: string | null;
  meter?: boolean;
}) {
  const time = seconds === null ? '—' : fmtSeconds(seconds);
  if (budgetSeconds === null) {
    return (
      <span className="elapsed unbudgeted" title={`${time} - no stage budget applies`}>
        <span className="t">{time}</span>
      </span>
    );
  }
  const band =
    seconds === null ? unmeasuredBand(status) : elapsedBand(seconds, budgetSeconds, status);
  const minutes = budgetMinutes(budgetSeconds);
  const filled =
    seconds === null ? 100 : Math.min(100, Math.round((seconds / Math.max(budgetSeconds, 1)) * 100));
  return (
    <>
      <span className={`elapsed ${band}`} title={`${time} - ${BAND_WORD[band]}`}>
        <span className="mark" aria-hidden="true">
          {BAND_MARK[band]}
        </span>
        <span className="t">{time}</span>
        <span className="cap">/ {minutes}m</span>
      </span>
      {meter && (
        <span className={`meter ${band}`} aria-hidden="true">
          <i style={{ width: `${filled}%` }} />
        </span>
      )}
    </>
  );
}

export function Stat({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="card">
      <h3>{label}</h3>
      <div className="big">{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

/**
 * The banner every polling tab shows when a request fails. It renders above the
 * data the tab is already holding rather than replacing it, and the sentence
 * comes from the failure's kind, so a rejected admin token, a stopped agent and
 * a 5xx never read as the same problem.
 *
 * `onRetry` puts the retry beside the sentence that explains what failed,
 * rather than leaving the operator to wait out the 4s poll. Tabs that pass none
 * render exactly as before.
 */
export function ApiErrorBanner({
  error,
  onRetry,
}: {
  error: ApiError | null;
  onRetry?: () => void;
}) {
  if (!error) return null;
  return (
    <div className="error-banner" role="alert">
      <span className="banner-text">{describeApiError(error)}</span>
      {onRetry && (
        <button className="btn secondary" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

/**
 * A button that starts an operator action: disabled and announced as busy
 * while it runs, with its in-flight label in place of its own.
 */
export function BusyButton({
  busy,
  busyLabel,
  children,
  disabled,
  className = 'btn',
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { busy: boolean; busyLabel: string }) {
  return (
    <button {...rest} type={type} className={className} disabled={busy || disabled} aria-busy={busy || undefined}>
      {busy ? busyLabel : children}
    </button>
  );
}

/** The ids and ARIA state a Field hands to the control it labels. */
export interface FieldControlProps {
  id: string;
  'aria-invalid': true | undefined;
  'aria-describedby': string | undefined;
}

/** A labelled control with its hint and its error, both tied to it for assistive tech. */
export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  children: (control: FieldControlProps) => ReactNode;
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      {hint && (
        <p className="hint" id={hintId}>
          {hint}
        </p>
      )}
      {error && (
        <p className="field-error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Escape closes an overlay, unless it is busy finishing what it started. */
function useEscape(onClose: () => void, busy: boolean): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, busy]);
}

/** A right-docked sheet over the dimmed page. Escape and the overlay close it, except while busy. */
export function Drawer({
  title,
  intro,
  busy,
  onClose,
  children,
  footer,
}: {
  title: string;
  intro?: ReactNode;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  useEscape(onClose, busy);
  return (
    <div className="drawer-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="drawer" role="dialog" aria-modal="true" aria-label={title}>
        <div className="drawer-head">
          <div className="htext">
            <h2>{title}</h2>
            {intro && <p>{intro}</p>}
          </div>
          <button className="close-x" aria-label="Close" onClick={onClose} disabled={busy}>
            ×
          </button>
        </div>
        <div className="drawer-body">{children}</div>
        <div className="drawer-foot">{footer}</div>
      </div>
    </div>
  );
}

export type NoticeTone = 'ok' | 'warn';

const NOTICE_CLASS: Record<NoticeTone, string> = { ok: 'notice-banner', warn: 'warn-banner' };

/** How an operator action went: ok when it fully landed, warn when part of it did not. */
export function Notice({ tone, children }: { tone: NoticeTone; children: ReactNode }) {
  return (
    <div className={NOTICE_CLASS[tone]} role="status">
      <span className="banner-text">{children}</span>
    </div>
  );
}

/** A destructive or costly step asked about first. Escape and the overlay cancel it, except while busy. */
export function ConfirmDialog({
  title,
  busy,
  onCancel,
  children,
  actions,
}: {
  title: string;
  busy: boolean;
  onCancel: () => void;
  children: ReactNode;
  actions: ReactNode;
}) {
  useEscape(onCancel, busy);
  return (
    <div className="confirm-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="confirm-modal" role="alertdialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        {children}
        <div className="confirm-actions">{actions}</div>
      </div>
    </div>
  );
}

/** What a list shows in place of its rows: still loading, could not load, or nothing yet. */
export function EmptyState({
  status,
  title,
  children,
}: {
  status: 'loading' | 'failed' | 'empty';
  title?: string;
  children?: ReactNode;
}) {
  if (status === 'loading') {
    return (
      <div className="card empty-state" aria-busy="true">
        <span className="skel" />
        <span className="skel short" />
      </div>
    );
  }
  return (
    <div className="card empty-state">
      {title && <h3>{title}</h3>}
      {children}
    </div>
  );
}

/**
 * A table that scrolls sideways inside its own card, reachable and named for the keyboard.
 *
 * `stack` turns each row into a card of its own below the tablet breakpoint
 * (the stacked-row family in styles.css), so a table that must stay readable
 * on a phone never scrolls sideways there. Its cells carry `data-label`, the
 * field name the card prints; the `stack-lead`, `stack-media` and
 * `stack-actions` classes mark the heading cell, a thumbnail beside it and the
 * row's buttons.
 */
export function ScrollTable({
  label,
  stack = false,
  children,
}: {
  label: string;
  stack?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`card table-scroll${stack ? ' table-stack' : ''}`} tabIndex={0} role="region" aria-label={label}>
      {children}
    </div>
  );
}

/** Says the rows above are the last good ones while the poll keeps failing. */
export function StaleNote({ stale }: { stale: boolean }) {
  if (!stale) return null;
  return (
    <p className="muted stale-note" role="status">
      Showing the last list the agent returned - it could not be refreshed just now.
    </p>
  );
}

/** The amber mark on a form section that holds edits not saved yet. */
function UnsavedBadge({ unsaved }: { unsaved: boolean }) {
  return unsaved ? <span className="badge amber">Unsaved</span> : null;
}

/** One always-open section of a settings form, headed by its title and its unsaved mark. */
export function Panel({
  title,
  unsaved = false,
  children,
}: {
  title: string;
  unsaved?: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className="settings-panel" aria-labelledby={headingId}>
      <div className="panel-head">
        <h2 id={headingId}>{title}</h2>
        <UnsavedBadge unsaved={unsaved} />
      </div>
      {children}
    </section>
  );
}

/**
 * A settings section that opens and closes. Its summary carries the section's
 * status, so closing it hides no state; whether it is open is the operator's
 * choice alone and survives a save.
 */
export function DisclosurePanel({
  title,
  status,
  unsaved = false,
  defaultOpen = false,
  children,
}: {
  title: string;
  status?: ReactNode;
  unsaved?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details className="settings-panel" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <h2>{title}</h2>
        <UnsavedBadge unsaved={unsaved} />
        {status}
        <svg className="chev" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      {children}
    </details>
  );
}
