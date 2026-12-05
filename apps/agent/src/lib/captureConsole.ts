// Test support: console output captured rather than printed, for a test that
// asserts on what was logged or keeps expected noise out of the run.

type ConsoleMethod = 'log' | 'warn' | 'error';

export interface CapturedConsole {
  /** Every captured call, its arguments joined by a space, in order. */
  readonly lines: string[];
  /** Put the original console methods back. Safe to call more than once. */
  restore(): void;
}

/** Capture `methods` (warn and error unless given) until restore() is called. */
export function captureConsole(methods: readonly ConsoleMethod[] = ['warn', 'error']): CapturedConsole {
  const lines: string[] = [];
  const originals = methods.map((method) => [method, console[method]] as const);
  for (const method of methods) {
    console[method] = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
  }
  return {
    lines,
    restore: () => {
      for (const [method, original] of originals) console[method] = original;
    },
  };
}
