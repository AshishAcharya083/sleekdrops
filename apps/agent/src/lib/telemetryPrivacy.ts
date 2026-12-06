// Error text that must not leave the process as it is. Its own module, with no
// imports, so the logger (log.ts) and the telemetry setup (telemetry.ts) share
// it - and loading it never pulls in `pg` before telemetry instruments it.

/**
 * A Postgres error as the database's type and SQLSTATE code, the form
 * instrumentation-pg records its exception events in; undefined for any other
 * error. Postgres echoes bound values in many messages, such as
 * `invalid input syntax for type uuid: "<value>"`, so its text never leaves.
 */
export function databaseErrorSummary(err: unknown): string | undefined {
  if (!isDatabaseError(err)) return undefined;
  return `PostgreSQL error of type '${err.name}' occurred (code: ${err.code})`;
}

/** pg's DatabaseError, recognised by shape: importing `pg` here would load it before it is instrumented. */
function isDatabaseError(err: unknown): err is Error & { code: string } {
  return err instanceof Error && 'severity' in err && typeof (err as { code?: unknown }).code === 'string';
}
