// A caught value as text that may be stored, logged or returned: its message,
// with every credential value scrubbed out.
import { scrubSecrets } from '../pipeline/stageTimeout.js';

export function errorText(err: unknown): string {
  return scrubSecrets(err instanceof Error ? err.message : String(err));
}

/** What a log line carries about a caught value: the error itself, its class name and its stack, scrubbed. */
export interface ErrorLogFields {
  error: Error | string;
  error_class?: string;
  stack?: string;
}

export function errorLogFields(err: unknown): ErrorLogFields {
  if (!(err instanceof Error)) return { error: errorText(err) };
  return { error: err, error_class: err.name, stack: err.stack === undefined ? undefined : scrubSecrets(err.stack) };
}
