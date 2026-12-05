// Test support: repository files outside the agent, such as the GitHub Actions
// workflows and composite actions, read as text from the repo root, so every
// test that asserts on them reads them one way ([testing.workflow-assertions]).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CI_DIRECTORIES = ['.github/workflows', '.github/actions'];

/** A file's text, by its path relative to the repository root. */
export function readRepoFile(path: string): string {
  return readFileSync(join(REPO_ROOT, path), 'utf8');
}

/** The names of the folders directly inside `path`, relative to the repository root. */
export function repoFolders(path: string): string[] {
  const entries = readdirSync(join(REPO_ROOT, path), { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/** Every file under the workflow and composite action folders, at any depth, as paths relative to the repository root. */
export function ciFilePaths(): string[] {
  return CI_DIRECTORIES.flatMap((directory) =>
    readdirSync(join(REPO_ROOT, directory), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(REPO_ROOT, join(entry.parentPath, entry.name)).split(sep).join('/')),
  );
}
