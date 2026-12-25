// The one way a background poll loop runs in the agent.
import { createLogger, type Logger } from './log.js';

const defaultLog = createLogger('ticker');

export interface TickerDeps {
  log?: Logger;
}

/**
 * Run `tick` every `intervalMs`, one tick at a time: the next wait starts only
 * once the current tick has settled, so a slow tick never overlaps the next.
 * The timer is unref'd, so the loop alone keeps no process alive. A failed
 * tick is one error line, and the loop goes on. Returns the function that
 * stops it.
 */
export function startTicker(
  name: string,
  intervalMs: number,
  tick: () => Promise<void>,
  deps: TickerDeps = {},
): () => void {
  const log = deps.log ?? defaultLog;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const scheduleNext = (): void => {
    timer = setTimeout(() => void runTick(), intervalMs);
    timer.unref();
  };
  const runTick = async (): Promise<void> => {
    try {
      await tick();
    } catch (err) {
      log.error('tick failed', {
        ticker: name,
        outcome: 'failed',
        error: err instanceof Error ? err : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
    if (!stopped) scheduleNext();
  };

  scheduleNext();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
