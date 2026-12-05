// Test support: run code under a changed process environment.

/**
 * Run `run` with `overrides` applied (undefined deletes a key), restoring every
 * key afterwards - once `run` returns, or once its promise settles.
 */
export function withEnv<T>(overrides: Record<string, string | undefined>, run: () => T): T {
  const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  assignEnv(overrides);
  let restoreOnReturn = true;
  try {
    const result = run();
    if (result instanceof Promise) {
      restoreOnReturn = false;
      return result.finally(() => assignEnv(saved)) as T;
    }
    return result;
  } finally {
    if (restoreOnReturn) assignEnv(saved);
  }
}

function assignEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
