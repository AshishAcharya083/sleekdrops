/**
 * Test support for the source-level tests: the panel has no component
 * harness, so they assert against the .tsx, .css and .html text instead.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A file's text, by a path relative to apps/admin/src. */
export function readSource(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
}
