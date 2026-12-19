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
export interface ActionReport {
  action: ErrorAction;
  event: EventName;
  props?: EventProps;
}

/**
 * Run operator mutations one at a time. `busy` names the one in flight, and a
 * second run while it is in flight is ignored. A failure is reported once and
 * kept as `error` for the shared banner; a success is tracked and then
 * `onDone` (usually the page's refresh) runs. Resolves true on success.
 *
 * `runExclusive` takes the same turn and busy key for a mutation that reports
 * its own outcomes, such as a save that writes several things and reports
 * each one separately. It resolves false when another run was in flight.
 */
export function useAction(onDone: () => void): {
  busy: string | null;
  error: ApiError | null;
  run: (key: string, fn: () => Promise<unknown>, report: ActionReport) => Promise<boolean>;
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
    async (key: string, fn: () => Promise<unknown>, report: ActionReport): Promise<boolean> => {
      let succeeded = false;
      await runExclusive(key, async () => {
        setError(null);
        try {
          await fn();
          track(report.event, report.props);
          onDone();
          succeeded = true;
        } catch (e) {
          captureError(e, { action: report.action });
          setError(toApiError(e));
        }
      });
      return succeeded;
    },
    [onDone, runExclusive],
  );

  const clearError = useCallback(() => setError(null), []);
  return { busy, error, run, runExclusive, clearError };
}
