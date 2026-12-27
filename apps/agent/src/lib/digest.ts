// The one way the agent fingerprints content for a change check, a cache key
// or a name suffix: SHA-256 over a canonical JSON serialisation.
import { createHash } from 'node:crypto';

/** The SHA-256 hex digest of `value` as JSON with its object keys sorted; its first `chars` characters when given. */
export function contentDigest(value: unknown, chars?: number): string {
  const digest = createHash('sha256').update(canonicalJson(value)).digest('hex');
  return chars === undefined ? digest : digest.slice(0, chars);
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}
