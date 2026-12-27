// A caught value as text that may be stored, logged or returned: its message,
// with every credential value scrubbed out.
import { scrubSecrets } from '../pipeline/stageTimeout.js';

export function errorText(err: unknown): string {
  return scrubSecrets(err instanceof Error ? err.message : String(err));
}

/** What a log line carries about a caught value: the error, its class name and its stack, all scrubbed. */
export interface ErrorLogFields {
  error: Error | string;
  error_class?: string;
  stack?: string;
}

export function errorLogFields(err: unknown): ErrorLogFields {
  if (!(err instanceof Error)) return { error: errorText(err) };
  const scrubbed = scrubbedError(err);
  return { error: scrubbed, error_class: err.name, stack: scrubbed.stack };
}

/**
 * The logger renders an Error field as its message, so the Error it is handed
 * must already be scrubbed. A copy, so the caller's error is left as it was;
 * own fields such as a Postgres error's code and severity are kept, so the
 * logger still exports a database error as its summary.
 */
function scrubbedError(err: Error): Error {
  const message = scrubSecrets(err.message);
  const stack = err.stack === undefined ? undefined : scrubSecrets(err.stack);
  if (message === err.message && stack === err.stack) return err;
  const copy = Object.assign(Object.create(Object.getPrototypeOf(err) as object) as Error, err);
  Object.defineProperty(copy, 'message', { value: message, writable: true, configurable: true });
  Object.defineProperty(copy, 'stack', { value: stack, writable: true, configurable: true });
  Object.defineProperty(copy, 'name', { value: err.name, writable: true, configurable: true });
  return copy;
}
