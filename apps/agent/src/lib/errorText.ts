// A caught value as text that may be stored, logged or returned: its message,
// with every credential value scrubbed out.
import { scrubSecrets } from '../pipeline/stageTimeout.js';

export function errorText(err: unknown): string {
  return scrubSecrets(err instanceof Error ? err.message : String(err));
}
