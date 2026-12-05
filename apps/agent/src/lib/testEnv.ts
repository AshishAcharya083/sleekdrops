// Test support: run code under a changed process environment.

/** Run `run` with `overrides` applied (undefined deletes a key), restoring every key afterwards. */
export async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  assignEnv(overrides);
  try {
    return await run();
  } finally {
    assignEnv(saved);
  }
}

function assignEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
