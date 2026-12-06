// The one sentence a 400 reply gives for a request body Zod refused: the
// field's path, then what is wrong with it.
import type { z } from 'zod';

/** `prefix` names the part of the body the schema parsed; '' for the whole body. */
export function describeIssue(prefix: string, issue: z.ZodIssue): string {
  const path = [prefix, ...issue.path].filter((part) => part !== '').join('.');
  if (issue.code === 'unrecognized_keys') {
    return `${issue.keys.map((key) => [path, key].filter((part) => part !== '').join('.')).join(', ')} not editable`;
  }
  return path === '' ? issue.message : `${path}: ${issue.message}`;
}
