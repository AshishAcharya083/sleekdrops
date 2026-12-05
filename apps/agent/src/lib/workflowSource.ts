// Test support: repository files outside the agent, such as the GitHub Actions
// workflows and composite actions, read as text from the repo root, so every
// test that asserts on them reads them one way ([testing.workflow-assertions]).
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const WORKFLOWS_DIRECTORY = '.github/workflows';
const ACTIONS_DIRECTORY = '.github/actions';
const YAML_FILE = /\.ya?ml$/;
const COMPOSITE_ACTION_FILES = ['action.yml', 'action.yaml'];

/** A file's text, by its path relative to the repository root. */
export function readRepoFile(path: string): Promise<string> {
  return readFile(join(REPO_ROOT, path), 'utf8');
}

/** The names of the folders directly inside `path`, relative to the repository root. */
export async function repoFolders(path: string): Promise<string[]> {
  const entries = await readdir(join(REPO_ROOT, path), { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/** Every workflow and composite action file, as paths relative to the repository root. */
export async function ciFilePaths(): Promise<string[]> {
  const workflows = (await readdir(join(REPO_ROOT, WORKFLOWS_DIRECTORY)))
    .filter((name) => YAML_FILE.test(name))
    .map((name) => `${WORKFLOWS_DIRECTORY}/${name}`);
  const actions = await Promise.all(
    (await repoFolders(ACTIONS_DIRECTORY)).map(async (action) => {
      const files = await readdir(join(REPO_ROOT, ACTIONS_DIRECTORY, action));
      return files
        .filter((name) => COMPOSITE_ACTION_FILES.includes(name))
        .map((name) => `${ACTIONS_DIRECTORY}/${action}/${name}`);
    }),
  );
  return [...workflows, ...actions.flat()];
}
