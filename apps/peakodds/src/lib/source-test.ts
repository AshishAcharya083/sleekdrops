/**
 * Test support for the source-level tests: they assert against the text of
 * the app's own files, such as a doc a module must stay in step with.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A file's text, by a path relative to apps/peakodds/src/lib. */
export function readSource(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
}
