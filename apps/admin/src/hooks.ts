import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ACTIONS, captureError, track, type ErrorAction, type EventName, type EventProps } from './analytics';
import { api, getPlatform, onPlatformChange, type PlatformInfo } from './api';
import { toApiError, type ApiError } from './api-error';

/** The selected platform. App.tsx renders no page until there is one. */
export const PlatformContext = createContext<PlatformInfo | null>(null);

export function usePlatform(): PlatformInfo {
  const platform = useContext(PlatformContext);
  if (!platform) throw new Error('usePlatform() used outside the selected platform');
  return platform;
}

/**
 * Poll a GET endpoint on an interval; realtime-enough for a light admin.
 *
 * A failed poll never discards the payload the page is already showing: a tab
 * renders the last good data with the error banner above it, so one transient
 * 500 in the 4s loop cannot empty the screen. The error is the classified
 * ApiError, so the banner can name the cause instead of guessing.
 *
 * A platform switch is the one thing that does discard it: the payload belongs
 * to the platform it was fetched for, so the switch empties it and a response
 * still in flight for the previous platform is dropped when it lands.
 */
export function usePoll<T>(path: string, intervalMs = 4000): {
  data: T | null;
  error: ApiError | null;
  refresh: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const alive = useRef(true);

  const load = useCallback(() => {
    const requestedFor = getPlatform();
    api<T>(path)
      .then((d) => {
        if (!alive.current || getPlatform() !== requestedFor) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => {
        captureError(e, { route: path, action: ACTIONS.dataPoll });
        if (alive.current && getPlatform() === requestedFor) setError(toApiError(e));
      });
  }, [path]);

  useEffect(
    () =>
      onPlatformChange(() => {
        setData(null);
        setError(null);
      }),
    [],
  );

  useEffect(() => {
    alive.current = true;
    load();
    const t = setInterval(load, intervalMs);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [load, intervalMs]);

  return { data, error, refresh: load };
}

/** What an operator action reports: its failure action, and the event its success tracks. */
export interface ActionReport<R = unknown> {
  action: ErrorAction;
  event: EventName;
  /** The success event's props, or a function of what the action returned. */
  props?: EventProps | ((result: R) => EventProps);
  /** Extra attributes a failure is reported with, such as the row it was for. */
  context?: EventProps;
}

/** A finished action and what it returned. */
export interface ActionDone<R> {
  result: R;
}

/**
 * Run operator mutations one at a time. `busy` names the one in flight, and a
 * second run while it is in flight is ignored. A failure is reported once and
 * kept as `error` for the shared banner; a success is tracked and then
 * `onDone` (usually the page's refresh) runs. Resolves to what the action
 * returned on success, and to null otherwise.
 *
 * `runExclusive` takes the same turn and busy key for a mutation that reports
 * its own outcomes, such as a save that writes several things and reports
 * each one separately. It resolves false when another run was in flight.
 */
export function useAction(onDone: () => void): {
  busy: string | null;
  error: ApiError | null;
  run: <R>(key: string, fn: () => Promise<R>, report: ActionReport<R>) => Promise<ActionDone<R> | null>;
  runExclusive: (key: string, fn: () => Promise<void>) => Promise<boolean>;
  clearError: () => void;
} {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  // State lags a render behind; a double-click lands before it does.
  const inFlight = useRef(false);

  const runExclusive = useCallback(async (key: string, fn: () => Promise<void>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(key);
    try {
      await fn();
      return true;
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }, []);

  const run = useCallback(
    async <R>(key: string, fn: () => Promise<R>, report: ActionReport<R>): Promise<ActionDone<R> | null> => {
      let done: ActionDone<R> | null = null;
      await runExclusive(key, async () => {
        setError(null);
        try {
          const result = await fn();
          track(report.event, typeof report.props === 'function' ? report.props(result) : report.props);
          onDone();
          done = { result };
        } catch (e) {
          captureError(e, { ...report.context, action: report.action });
          setError(toApiError(e));
        }
      });
      return done;
    },
    [onDone, runExclusive],
  );

  const clearError = useCallback(() => setError(null), []);
  return { busy, error, run, runExclusive, clearError };
}

/**
 * A brief state such as 'Saved ✓': `flash()` shows it for `durationMs`, a
 * second flash restarts the clock, and `hide()` takes it down early. The
 * timer is cleared on unmount, so a flash never outlives its component.
 */
export function useFlash(durationMs: number): { shown: boolean; flash: () => void; hide: () => void } {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const flash = useCallback(() => {
    stop();
    setShown(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setShown(false);
    }, durationMs);
  }, [durationMs, stop]);

  const hide = useCallback(() => {
    stop();
    setShown(false);
  }, [stop]);

  return { shown, flash, hide };
}

/**
 * When a form shows each field's error: after a save is tried, or once the
 * field has been touched. `touch` marks a field; `submit` marks the attempt
 * and reports whether there is nothing to fix.
 */
export function useFieldErrors<F extends string>(errors: Partial<Record<F, string>>): {
  shown: (field: F) => string | undefined;
  touch: (field: F) => void;
  submit: () => boolean;
} {
  const [touched, setTouched] = useState<ReadonlySet<F>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const touch = useCallback(
    (field: F) => setTouched((current) => (current.has(field) ? current : new Set(current).add(field))),
    [],
  );
  return {
    shown: (field) => (submitted || touched.has(field) ? errors[field] : undefined),
    touch,
    submit: () => {
      setSubmitted(true);
      return Object.values(errors).every((error) => error === undefined);
    },
  };
}
