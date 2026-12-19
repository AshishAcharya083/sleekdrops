// The Copy control's states ([peakodds.copy-button]): idle until a copy
// attempt ends, then 'copied' when the clipboard took the text or 'fallback'
// when the text was selected for the reader to copy by hand, and back to idle
// COPIED_RESET_MS after the latest attempt.

export type CopyState = 'idle' | 'copied' | 'fallback';

/** How a copy attempt ended. */
export type CopyOutcome = Exclude<CopyState, 'idle'>;

/** How long 'Copied' or the fallback message stays before the control reads 'Copy' again. */
export const COPIED_RESET_MS = 2_000;

/** What the control's polite live status says in each state. */
export const COPY_STATUS_TEXT: Readonly<Record<CopyState, string>> = {
  idle: '',
  copied: 'Copied',
  fallback: 'Selected - copy it by hand',
};

/** The timer functions the control waits with: the browser's own on a page, a fake clock in tests. */
export interface CopyTimers {
  readonly setTimeout: (callback: () => void, delayMs: number) => number;
  readonly clearTimeout: (handle: number) => void;
}

export interface CopyControl {
  /** Shows how a copy attempt ended, and returns to idle COPIED_RESET_MS later, restarting that wait on every attempt. */
  settle(outcome: CopyOutcome): void;
}

/** A control that calls `render` with each state it enters. */
export function createCopyControl(render: (state: CopyState) => void, timers: CopyTimers): CopyControl {
  let pendingReset: number | undefined;
  return {
    settle(outcome) {
      if (pendingReset !== undefined) timers.clearTimeout(pendingReset);
      render(outcome);
      pendingReset = timers.setTimeout(() => {
        pendingReset = undefined;
        render('idle');
      }, COPIED_RESET_MS);
    },
  };
}
