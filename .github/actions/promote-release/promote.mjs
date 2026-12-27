// Moves main forward to a released version's tagged commit, never backwards and
// never by force: a commit main already holds changes nothing, a main the tag
// builds on is fast-forwarded, and anything else gets a merge commit.
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { gitIn } from '../git.mjs';

/** How many times a push that lost a race with another push to main is decided and tried again. */
export const PUSH_ATTEMPTS = 5;
/** How long one git fetch, merge or push may run before the promotion fails. */
const GIT_TIMEOUT_SECONDS = 60;

const RELEASE_TAG = /^v\d+\.\d+\.\d+$/;
const BOT_NAME = 'github-actions[bot]';
const BOT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';
const MAIN = 'refs/remotes/origin/main';
const DEVELOP = 'refs/remotes/origin/develop';
const PROTECTED = /GH006|GH013|protected branch/i;
const WORKFLOWS_PERMISSION = /refusing to allow an? (?:GitHub|OAuth) App to create or update workflow `([^`]+)`/g;
const MAIN_MOVED = /\[rejected\][^\n]*\((fetch first|non-fast-forward)\)/;

/** A release this run will not promote, with the reason in words a person can act on. */
export class PromotionRefusedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PromotionRefusedError';
  }
}

/**
 * Promotes `tag` to main through the injected `git(args)`, which resolves to
 * `{ code, stdout, stderr }`. Resolves to `{ moved, how, commit }`, where `how`
 * is 'contained', 'fast-forward' or 'merge', and `commit` is main's new head
 * (or the tag's commit when main already held it).
 */
export async function promote({ tag, git, log = console.log }) {
  if (!RELEASE_TAG.test(tag ?? '')) {
    throw new PromotionRefusedError(`Refusing to promote "${tag ?? ''}": a release tag looks like v1.2.3.`);
  }
  await run(git, ['fetch', '--force', '--tags', 'origin', `+refs/heads/main:${MAIN}`, `+refs/heads/develop:${DEVELOP}`]);
  const commit = await tagCommit(git, tag);
  if (!(await isAncestor(git, commit, DEVELOP))) {
    throw new PromotionRefusedError(`Refusing to promote ${tag}: its commit ${commit} is not on develop.`);
  }

  for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt += 1) {
    if (attempt > 1) await run(git, ['fetch', '--force', 'origin', `+refs/heads/main:${MAIN}`]);
    if (await isAncestor(git, commit, MAIN)) {
      log(`::notice::main already contains ${tag} (${commit}), so nothing was pushed and nothing deploys.`);
      return { moved: false, how: 'contained', commit };
    }
    const how = (await isAncestor(git, MAIN, commit)) ? 'fast-forward' : 'merge';
    const head = how === 'fast-forward' ? commit : await mergeIntoMain(git, tag, commit);
    const push = await git(['push', 'origin', `${head}:refs/heads/main`]);
    if (push.code === 0) {
      log(`Promoted ${tag} to main by ${how}: main is now ${head}.`);
      return { moved: true, how, commit: head };
    }
    if (PROTECTED.test(push.stderr)) throw new PromotionRefusedError(protectedMessage(tag));
    const workflowFiles = [...push.stderr.matchAll(WORKFLOWS_PERMISSION)].map(([, file]) => file);
    if (workflowFiles.length > 0) throw new PromotionRefusedError(workflowsPermissionMessage(tag, workflowFiles));
    if (!MAIN_MOVED.test(push.stderr)) throw new Error(`git push to main failed for ${tag}: ${push.stderr.trim()}`);
    log(`main moved while ${tag} was being promoted (attempt ${attempt} of ${PUSH_ATTEMPTS}); deciding again.`);
  }
  throw new PromotionRefusedError(
    `Gave up promoting ${tag}: main moved during each of ${PUSH_ATTEMPTS} attempts. Run this workflow again for ${tag}.`,
  );
}

async function tagCommit(git, tag) {
  const resolved = await git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
  if (resolved.code !== 0) throw new PromotionRefusedError(`Refusing to promote ${tag}: no such tag in the repository.`);
  return resolved.stdout.trim();
}

/** Merges `commit` onto origin/main in a detached checkout and resolves to the merge commit. */
async function mergeIntoMain(git, tag, commit) {
  await run(git, ['checkout', '--quiet', '--detach', MAIN]);
  const merge = await git([
    '-c', `user.name=${BOT_NAME}`, '-c', `user.email=${BOT_EMAIL}`,
    'merge', '--no-ff', '--no-edit', '-m', `Promote ${tag} to main`, commit,
  ]);
  if (merge.code === 0) return (await run(git, ['rev-parse', 'HEAD'])).trim();
  const conflicts = (await run(git, ['diff', '--name-only', '--diff-filter=U'])).trim().split('\n').filter(Boolean);
  await git(['merge', '--abort']);
  if (conflicts.length === 0) throw new Error(`git merge of ${tag} into main failed: ${merge.stderr.trim()}`);
  throw new PromotionRefusedError(
    `Merging ${tag} into main conflicts in ${conflicts.join(', ')}, so nothing was pushed and nothing deploys. ` +
      'Bring the change made on main into develop, then release again.',
  );
}

function protectedMessage(tag) {
  return (
    `GitHub refused the push of ${tag} to main because main is protected. main must allow GitHub Actions ` +
    `(${BOT_NAME}) to push: a repository admin adds it to the bypass list of main's rule under Settings > Branches ` +
    '(or Settings > Rules > Rulesets), then runs this workflow again for the tag.'
  );
}

function workflowsPermissionMessage(tag, files) {
  return (
    `GitHub refused the push of ${tag} to main because it changes ${files.join(', ')}, and the workflow token ` +
    'may not push workflow files that no branch already holds, so nothing deploys. To finish, promote a newer ' +
    "release whose workflow files match develop's, or push the tag's commit to main with a token that has the " +
    'workflows permission.'
  );
}

async function isAncestor(git, ancestor, descendant) {
  const result = await git(['merge-base', '--is-ancestor', ancestor, descendant]);
  if (result.code === 0) return true;
  if (result.code === 1) return false;
  throw new Error(`git merge-base ${ancestor} ${descendant} failed: ${result.stderr.trim()}`);
}

async function run(git, args) {
  const result = await git(args);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const git = gitIn(process.cwd(), { timeoutSeconds: GIT_TIMEOUT_SECONDS });
    const { moved } = await promote({ tag: process.env.RELEASE_TAG, git });
    await appendFile(process.env.GITHUB_OUTPUT, `moved=${moved}\n`);
  } catch (error) {
    console.error('::error::' + error.message);
    process.exitCode = 1;
  }
}
