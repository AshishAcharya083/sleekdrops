/**
 * Test support: the GitHub Actions workflows, read as text from the repo root,
 * so every test that pins a deploy's configuration reads it one way.
 *
 * Mirrors apps/sleekdrops/src/lib/workflow-source.ts and apps/peakodds/src/lib/workflow-source.ts (pinned by
 * workflow-source.test.ts in each app).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A workflow file's text, by its name under .github/workflows. */
export function readWorkflow(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../.github/workflows/${name}`, import.meta.url)), 'utf8');
}

/**
 * The value a workflow's text assigns to `key` (an env entry or a `with:`
 * input), as written after the colon and trimmed; undefined when it assigns
 * none. A key assigned twice is ambiguous, so it fails rather than picking one.
 */
export function envAssignment(text: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const assignments = [...text.matchAll(new RegExp(`^\\s*${escaped}:(.*)$`, 'gm'))];
  if (assignments.length > 1) throw new Error(`${key} is assigned ${assignments.length} times`);
  return assignments[0]?.[1].trim();
}

/** The value the workflow `name` assigns to `key`; see envAssignment. */
export function workflowEnv(name: string, key: string): string | undefined {
  try {
    return envAssignment(readWorkflow(name), key);
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`);
  }
}
