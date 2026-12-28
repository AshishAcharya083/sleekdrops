import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { EVENTS, track, type EventProps, type LiveLinkTarget } from './analytics';
import { elapsedSeconds, fmtCost, fmtTime, fmtTokens, type Session } from './api';
import { describeApiError, type ApiError } from './api-error';
import { FOCUSABLE, nextFocusIndex } from './dialog-focus';
import { fmtEventTime, isEventExpired, type EditionInfo } from './platform';
import {
  isTestRun,
  SESSION_COLUMN_LABELS,
  sessionArticleText,
  sessionSummaryText,
  type SessionColumn,
} from './session-columns';
import {
  budgetMinutes,
  elapsedBand,
  fmtSeconds,
  OUT_OF_DATE_LABEL,
  sessionBudgetSeconds,
  type ElapsedBand,
  type StageBudgets,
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
  /** A badge colour class the stylesheet defines; 'neutral' is the plain pill. */
  tone: 'green' | 'amber' | 'red' | 'blue' | 'violet' | 'gray' | 'neutral';
  label: string;
  glyph?: string;
  /** Hover text explaining the pill. */
  title?: string;
}

/** `live` swaps the glyph for the pulsing dot of something happening right now, such as a post being sent. */
export function ToneBadge({ value, live = false }: { value: ToneBadgeValue; live?: boolean }) {
  return (
    <span className={`badge ${value.tone}`} title={value.title}>
      {live ? (
        <span className="live" aria-hidden="true" />
      ) : (
        value.glyph && <span aria-hidden="true">{value.glyph}</span>
      )}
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

/**
 * A stat tile: its label, its figure and a sub-line. Before the figure has
 * loaded it keeps its real label and shows placeholders in the figure and
 * sub-line rows, `wideValue` for a figure as wide as a dollar amount.
 */
export function Stat(
  props:
    | { label: string; value: string | number; sub?: string }
    | { label: string; loading: true; wideValue?: boolean },
) {
  return (
    <div className="card">
      <h3>{props.label}</h3>
      {'loading' in props ? (
        <>
          <span className={props.wideValue ? 'skel num wide' : 'skel num'} />
          <span className="skel line" />
        </>
      ) : (
        <>
          <div className="big">{props.value}</div>
          {props.sub && <div className="sub">{props.sub}</div>}
        </>
      )}
    </div>
  );
}

/**
 * The banner every polling tab shows when a request fails. It renders above the
 * data the tab is already holding rather than replacing it, and the sentence
 * comes from the failure's kind, so a refused sign-in, a stopped agent and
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

/**
 * A link that opens a live page outside the panel in a new tab, says so to
 * assistive tech, and reports the Live Link Opened event with `opened`.
 */
export function LiveLink({
  href,
  opened,
  className,
  children,
}: {
  href: string;
  opened: EventProps & { target: LiveLinkTarget };
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => track(EVENTS.liveLinkOpened, opened)}
    >
      {children}
      {'\u2060'}
      <span className="ext" aria-hidden="true">
        ↗
      </span>
      <span className="sr"> (opens in a new tab)</span>
    </a>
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
  const describedBy = fieldDescribedBy(id, hint, error);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      <FieldMessages id={id} hint={hint} error={error} />
    </div>
  );
}

/**
 * A group of controls, such as checkboxes, under one Field-style legend, with
 * its hint and its error tied to the group for assistive tech.
 */
export function FieldGroup({
  id,
  legend,
  hint,
  error,
  children,
}: {
  id: string;
  legend: ReactNode;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className="field" id={id} aria-describedby={fieldDescribedBy(id, hint, error)}>
      <legend>{legend}</legend>
      {children}
      <FieldMessages id={id} hint={hint} error={error} />
    </fieldset>
  );
}

function fieldDescribedBy(id: string, hint: ReactNode, error: string | undefined): string | undefined {
  const ids = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean);
  return ids.length > 0 ? ids.join(' ') : undefined;
}

function FieldMessages({ id, hint, error }: { id: string; hint?: ReactNode; error?: string }) {
  return (
    <>
      {hint && (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/**
 * A press on the dimmed overlay itself closes it unless busy. The default is
 * prevented so the browser's mousedown focus change does not undo the focus
 * that closing returns to the opener.
 */
function closeOnOverlayPress(e: MouseEvent, busy: boolean, close: () => void): void {
  if (e.target !== e.currentTarget) return;
  e.preventDefault();
  if (!busy) close();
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

/** The visible, enabled controls inside `root`, in document order. */
function focusablesIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => !el.matches(':disabled') && el.getClientRects().length > 0,
  );
}

function canTakeFocus(el: unknown): el is HTMLElement {
  return el instanceof HTMLElement && el !== document.body && el.isConnected && !el.matches(':disabled');
}

// Open overlays, newest last. Only the newest one handles Tab, so a
// ConfirmDialog over a Drawer keeps focus to itself.
const openOverlays: HTMLElement[] = [];

function topOverlay(): HTMLElement | undefined {
  return openOverlays.filter((root) => root.isConnected).at(-1);
}

/**
 * Keyboard focus for an overlay: it moves in when the overlay opens (to
 * `initialFocus`, else the first control, unless a control inside already took
 * it), Tab and Shift+Tab wrap inside it while open - also after the focused
 * control turns disabled and focus fell to the page - and it goes back to the
 * element that opened it on close, or to `returnFocus()` when that element is
 * gone or disabled. Under another open overlay, focus stays in that overlay.
 */
function useDialogFocus(
  ref: RefObject<HTMLElement | null>,
  {
    initialFocus,
    returnFocus,
  }: { initialFocus?: RefObject<HTMLElement | null>; returnFocus?: () => HTMLElement | null } = {},
): void {
  // Read during the first render, before an autoFocus inside the overlay moves it.
  const [opener] = useState(() => document.activeElement);
  const returnFocusRef = useRef(returnFocus);
  useEffect(() => {
    returnFocusRef.current = returnFocus;
  });

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    openOverlays.push(root);
    if (!root.contains(document.activeElement)) {
      (initialFocus?.current ?? focusablesIn(root)[0])?.focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || topOverlay() !== root) return;
      e.preventDefault();
      const focusables = focusablesIn(root);
      const current = focusables.indexOf(document.activeElement as HTMLElement);
      focusables[nextFocusIndex(focusables.length, current, e.shiftKey)]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      openOverlays.splice(openOverlays.indexOf(root), 1);
      // Still on the page means a re-run of this effect, not a close.
      if (root.isConnected) return;
      const below = topOverlay();
      const back = [opener, returnFocusRef.current?.()].find(
        (el): el is HTMLElement => canTakeFocus(el) && (!below || below.contains(el)),
      );
      (back ?? (below && focusablesIn(below)[0]))?.focus();
    };
  }, [ref, initialFocus, opener]);
}

/**
 * A right-docked sheet over the dimmed page. Escape and the overlay close it,
 * except while busy. Focus moves in on open, stays inside while it is open and
 * returns to the opener on close.
 */
export function Drawer({
  title,
  badge,
  intro,
  busy,
  onClose,
  children,
  footer,
  size = 'default',
  className,
  initialFocus,
  returnFocus,
}: {
  title: string;
  /** A pill after the title, inside the heading; the dialog stays named by the title alone. */
  badge?: ReactNode;
  intro?: ReactNode;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'default' | 'wide';
  /** A class for the sheet itself, so one drawer can be styled apart from the others. */
  className?: string;
  /** The control to focus on open; the first focusable one when omitted. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Where focus goes on close when the element that opened the drawer is gone. */
  returnFocus?: () => HTMLElement | null;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  useEscape(onClose, busy);
  useDialogFocus(overlay, { initialFocus, returnFocus });
  return (
    <div
      ref={overlay}
      className="drawer-overlay"
      onMouseDown={(e) => closeOnOverlayPress(e, busy, onClose)}
    >
      <div
        className={`drawer${size === 'wide' ? ' wide' : ''}${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="drawer-head">
          <div className="htext">
            <h2>
              {title}
              {badge}
            </h2>
            {intro && <p>{intro}</p>}
          </div>
          <button className="close-x" aria-label="Close" onClick={onClose} disabled={busy}>
            ×
          </button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </div>
    </div>
  );
}

export type NoticeTone = 'ok' | 'warn';

const NOTICE_CLASS: Record<NoticeTone | 'info', string> = { ok: 'notice-banner', warn: 'warn-banner', info: 'info-banner' };

/**
 * How an operator action went: ok when it fully landed, warn when part of it
 * did not. How things stand is info, or warn when that needs a person.
 * `onDismiss` adds a Dismiss button for a notice that stays until read.
 */
export function Notice({
  tone,
  onDismiss,
  children,
}: {
  tone: NoticeTone | 'info';
  onDismiss?: () => void;
  children: ReactNode;
}) {
  return (
    <div className={NOTICE_CLASS[tone]} role="status">
      <span className="banner-text">{children}</span>
      {onDismiss && (
        <button type="button" className="btn ghost small" onClick={onDismiss}>
          Dismiss
        </button>
      )}
    </div>
  );
}

/**
 * A destructive or costly step asked about first. Escape and the overlay
 * cancel it, except while busy. Focus moves in, stays inside and returns to
 * the opener like the Drawer's.
 */
export function ConfirmDialog({
  title,
  busy,
  onCancel,
  children,
  actions,
  wide = false,
  initialFocus,
  returnFocus,
}: {
  title: string;
  busy: boolean;
  onCancel: () => void;
  children: ReactNode;
  actions: ReactNode;
  wide?: boolean;
  /** The control to focus on open; the first focusable one when omitted. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Where focus goes on close when the element that opened the dialog is gone. */
  returnFocus?: () => HTMLElement | null;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  useEscape(onCancel, busy);
  useDialogFocus(overlay, { initialFocus, returnFocus });
  return (
    <div
      ref={overlay}
      className="confirm-overlay"
      onMouseDown={(e) => closeOnOverlayPress(e, busy, onCancel)}
    >
      <div className={`confirm-modal${wide ? ' wide' : ''}`} role="alertdialog" aria-modal="true" aria-label={title}>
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
 * Placeholder bars where content is still loading, one per width. With a
 * `label` it announces itself as a status; without one it is decoration
 * inside something that already does.
 */
export function Skeleton({ widths, label }: { widths: readonly string[]; label?: string }) {
  return (
    <div
      className="skeleton"
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {widths.map((width, index) => (
        <span key={`${index}-${width}`} className="skel" style={{ width }} />
      ))}
    </div>
  );
}

/** The class each stacked layout adds to a ScrollTable's card (the stacked-row rules in styles.css). */
const STACK_LAYOUT_CLASS = { flow: '', grid: ' stack-grid', list: ' stack-list' } as const;
export type StackLayout = keyof typeof STACK_LAYOUT_CLASS;

/**
 * A table that scrolls sideways inside its own card, reachable and named for the keyboard.
 *
 * `stack` turns each row into a card of its own below the tablet breakpoint
 * (the stacked-row family in styles.css), so a table that must stay readable
 * on a phone never scrolls sideways there; `stack="wide"` stacks from the wide
 * breakpoint down instead, for a table whose columns stop fitting sooner. Its cells carry `data-label`, the
 * field name the card prints; the `stack-lead`, `stack-media` and
 * `stack-actions` classes mark the heading cell, a thumbnail beside it and the
 * row's buttons.
 *
 * `stackLayout` picks the card: `'flow'` wraps the cells in a row, `'grid'`
 * lays them on a labelled grid, where `stack-lead` and `stack-end` cells share
 * the head row and `stack-wide` cells take a full row. `'list'` keeps one card
 * of compact rows that never scrolls sideways and stacks from the wide
 * breakpoint down: `stack-lead` and `stack-end` share the first line, each
 * `stack-wide` cell takes a line, and the rest follow as label-value pairs.
 */
export function ScrollTable({
  label,
  stack = false,
  stackLayout = 'flow',
  children,
}: {
  label: string;
  stack?: boolean | 'wide';
  stackLayout?: StackLayout;
  children: ReactNode;
}) {
  const stackClass = stack
    ? ` table-stack${stack === 'wide' ? ' stack-from-wide' : ''}${STACK_LAYOUT_CLASS[stackLayout]}`
    : '';
  return (
    <div className={`card table-scroll${stackClass}`} tabIndex={0} role="region" aria-label={label}>
      {children}
    </div>
  );
}

/**
 * An on/off control that acts at once, such as a site's rotation: a checkbox
 * with the switch role, so its state is announced as on or off. Disabled and
 * announced as busy while its change is in flight.
 */
export function Switch({
  checked,
  onChange,
  children,
  label,
  disabled = false,
  busy = false,
  small = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The words beside the switch. */
  children: ReactNode;
  /** A name naming the row it belongs to, where the words beside it do not. */
  label?: string;
  disabled?: boolean;
  busy?: boolean;
  small?: boolean;
}) {
  return (
    <label className={small ? 'switch small' : 'switch'}>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        aria-label={label}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="track" aria-hidden="true" />
      {children}
    </label>
  );
}

/** One choice of a ToggleGroup; `trailing` renders after its label, such as a count. */
export interface ToggleOption<T extends string> {
  value: T;
  label: string;
  trailing?: ReactNode;
}

/**
 * A row of chips choosing one value, such as a list filter. The chosen chip is
 * aria-pressed, so the selection is announced, not only drawn. The group is
 * named by `label`, or by the visible element `labelledBy` points at.
 */
export function ToggleGroup<T extends string>({
  label,
  labelledBy,
  options,
  value,
  onChange,
}: ({ label: string; labelledBy?: never } | { labelledBy: string; label?: never }) & {
  options: readonly ToggleOption<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="chips" role="group" aria-label={label} aria-labelledby={labelledBy}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="chip"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
          {option.trailing !== undefined && <span className="chip-n">{option.trailing}</span>}
        </button>
      ))}
    </div>
  );
}

/** One session's cell for `column`: its class and its content. */
function sessionCell(
  column: SessionColumn,
  session: Session,
  budgets: StageBudgets | null,
): { className?: string; content: ReactNode } {
  switch (column) {
    case 'agent':
      return { className: 'mono stack-lead', content: session.agent };
    case 'article':
      return {
        className: 'stack-wide',
        content: (
          <span className="article-cell">
            {sessionArticleText(session)}
            {isTestRun(session) && <span className="badge gray">Test run</span>}
          </span>
        ),
      };
    case 'status':
      return { className: 'stack-end', content: <Badge value={session.status} /> };
    case 'summary':
      return { className: 'summary muted stack-wide', content: sessionSummaryText(session) };
    case 'model':
      return { className: 'mono muted', content: session.model ?? '—' };
    case 'tokens':
      return {
        className: 'mono',
        content: `${fmtTokens(session.tokens_input)} / ${fmtTokens(session.tokens_output)}`,
      };
    case 'cost':
      return { className: 'mono', content: fmtCost(session.cost_usd) };
    case 'elapsed':
      return {
        // Against the stage budget, so the run that sat at 2702 minutes reads
        // as stopped rather than as a long one.
        content: (
          <Elapsed
            seconds={elapsedSeconds(session.started_at, session.ended_at)}
            budgetSeconds={sessionBudgetSeconds(session, budgets)}
            status={session.status}
          />
        ),
      };
    case 'started':
      return { className: 'muted', content: fmtTime(session.started_at) };
    default: {
      const unknown: never = column;
      throw new Error(`no session cell for ${String(unknown)}`);
    }
  }
}

/**
 * Agent sessions as one table on every tab: `columns` picks the tab's set from
 * SESSION_COLUMN_SETS, and every elapsed time is measured against the stage
 * budgets the agent reported. On narrow screens each session stacks as
 * `stackLayout` sets. `empty` renders in place of the table when there are no
 * sessions; the caller decides loading, and renders this only once it has a reply.
 */
export function SessionTable({
  sessions,
  budgets,
  columns,
  label,
  empty,
  stackLayout = 'grid',
}: {
  sessions: Session[];
  budgets: StageBudgets | null;
  columns: readonly SessionColumn[];
  label: string;
  empty: ReactNode;
  /** `list` for a short summary list of compact rows, `grid` for a tab's full session list. */
  stackLayout?: Extract<StackLayout, 'grid' | 'list'>;
}) {
  if (sessions.length === 0) return <>{empty}</>;
  return (
    <ScrollTable label={label} stack stackLayout={stackLayout}>
      {/* The roles are explicit because a stacked table is no longer displayed
          as a table, which drops its table semantics in some browsers. */}
      <table className="session-table" role="table">
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((column) => (
              <th key={column} scope="col" role="columnheader">
                {SESSION_COLUMN_LABELS[column]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {sessions.map((session) => (
            <tr key={session.id} role="row">
              {columns.map((column) => {
                const { className, content } = sessionCell(column, session, budgets);
                return (
                  <td
                    key={column}
                    role="cell"
                    className={className}
                    data-label={SESSION_COLUMN_LABELS[column]}
                  >
                    {content}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollTable>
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
export function UnsavedBadge({ unsaved }: { unsaved: boolean }) {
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
