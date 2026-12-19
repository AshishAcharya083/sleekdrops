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
 */
export function useAction(onDone: () => void): {
  busy: string | null;
  error: ApiError | null;
  run: <R>(key: string, fn: () => Promise<R>, report: ActionReport<R>) => Promise<ActionDone<R> | null>;
  clearError: () => void;
} {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  // State lags a render behind; a double-click lands before it does.
  const inFlight = useRef(false);

  const run = useCallback(
    async <R>(key: string, fn: () => Promise<R>, report: ActionReport<R>): Promise<ActionDone<R> | null> => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setBusy(key);
      setError(null);
      try {
        const result = await fn();
        track(report.event, typeof report.props === 'function' ? report.props(result) : report.props);
        onDone();
        return { result };
      } catch (e) {
        captureError(e, { ...report.context, action: report.action });
        setError(toApiError(e));
        return null;
      } finally {
        inFlight.current = false;
        setBusy(null);
      }
    },
    [onDone],
  );

  const clearError = useCallback(() => setError(null), []);
  return { busy, error, run, clearError };
}
