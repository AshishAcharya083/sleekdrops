import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gitIn } from '../git.mjs';
import { promote, PromotionRefusedError, PUSH_ATTEMPTS } from './promote.mjs';

// Each test runs the promotion against a real bare "origin" on disk; the
// workflow's checkout is a clone of it and the people pushing to it are another.
const quietEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const personEnv = {
  ...quietEnv,
  GIT_AUTHOR_NAME: 'Person', GIT_AUTHOR_EMAIL: 'person@example.com',
  GIT_COMMITTER_NAME: 'Person', GIT_COMMITTER_EMAIL: 'person@example.com',
};

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'promote-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git');
  const person = join(root, 'person');
  const sh = (cwd, ...args) => execFileSync('git', args, { cwd, env: personEnv, encoding: 'utf8' }).trim();
  sh(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
  sh(root, 'clone', '--quiet', origin, person);
  const commit = (file, text) => {
    writeFileSync(join(person, file), text);
    sh(person, 'add', file);
    sh(person, 'commit', '--quiet', '-m', `Change ${file}`);
    return sh(person, 'rev-parse', 'HEAD');
  };
  const on = (branch) => sh(person, 'checkout', '--quiet', '-B', branch);
  const push = (...refs) => sh(person, 'push', '--quiet', '--force', 'origin', ...refs);
  const tag = (name) => sh(person, 'tag', name);
  const head = (ref) => sh(origin, 'rev-parse', ref);
  const checkout = () => {
    const workspace = join(root, `checkout-${Math.random().toString(36).slice(2)}`);
    sh(root, 'clone', '--quiet', origin, workspace);
    return workspace;
  };
  return { origin, person, sh, commit, on, push, tag, head, checkout };
}

/** A release history where main is an ancestor of develop and the release is two commits ahead. */
function fastForwardable(t) {
  const repo = repository(t);
  const base = repo.commit('readme.md', 'one\n');
  repo.push('HEAD:refs/heads/main');
  repo.on('develop');
  repo.commit('site.txt', 'release\n');
  const released = repo.commit('notes.txt', 'notes\n');
  repo.tag('v1.0.0');
  repo.push('develop', '--tags');
  return { ...repo, base, released };
}

/** A history where main holds a merge commit develop never received, as it does after a promotion by merge. */
function diverged(t) {
  const repo = fastForwardable(t);
  repo.sh(repo.person, 'checkout', '--quiet', '-B', 'main', repo.base);
  repo.sh(repo.person, 'merge', '--quiet', '--no-ff', '-m', 'Merge develop', 'v1.0.0');
  repo.push('main');
  repo.on('develop');
  repo.sh(repo.person, 'reset', '--quiet', '--hard', 'v1.0.0');
  const released = repo.commit('feature.txt', 'feature\n');
  repo.tag('v1.1.0');
  repo.push('develop', '--tags');
  return { ...repo, released, mainBefore: repo.head('main') };
}

const silent = () => {};

test('a main the release builds on is fast-forwarded to the tagged commit', async (t) => {
  const repo = fastForwardable(t);
  const result = await promote({ tag: 'v1.0.0', git: gitIn(repo.checkout(), { env: quietEnv }), log: silent });
  assert.deepEqual(result, { moved: true, how: 'fast-forward', commit: repo.released });
  assert.equal(repo.head('main'), repo.released);
});

test('a main with commits of its own gets a merge commit from github-actions[bot]', async (t) => {
  const repo = diverged(t);
  const result = await promote({ tag: 'v1.1.0', git: gitIn(repo.checkout(), { env: quietEnv }), log: silent });
  assert.equal(result.moved, true);
  assert.equal(result.how, 'merge');
  assert.equal(repo.head('main'), result.commit);
  assert.equal(
    repo.sh(repo.origin, 'log', '-1', '--format=%s|%an|%P', 'main'),
    `Promote v1.1.0 to main|github-actions[bot]|${repo.mainBefore} ${repo.released}`,
  );
});

test('a release main already contains, such as one marked Released late, leaves main where it is', async (t) => {
  const repo = diverged(t);
  const notices = [];
  const result = await promote({ tag: 'v1.0.0', git: gitIn(repo.checkout(), { env: quietEnv }), log: (line) => notices.push(line) });
  assert.equal(result.moved, false);
  assert.equal(result.how, 'contained');
  assert.equal(repo.head('main'), repo.mainBefore);
  assert.match(notices.join('\n'), /^::notice::main already contains v1\.0\.0 .*nothing was pushed and nothing deploys/m);
});

test('a tag whose commit is not on develop is refused and main does not move', async (t) => {
  const repo = fastForwardable(t);
  repo.on('stray');
  repo.commit('stray.txt', 'unreviewed\n');
  repo.tag('v9.0.0');
  repo.push('--tags');
  await assert.rejects(
    promote({ tag: 'v9.0.0', git: gitIn(repo.checkout(), { env: quietEnv }), log: silent }),
    (error) => error instanceof PromotionRefusedError && /^Refusing to promote v9\.0\.0: .* is not on develop\.$/.test(error.message),
  );
  assert.equal(repo.head('main'), repo.base);
});

test('a malformed tag is refused before git is touched', async () => {
  for (const tag of ['v1.2', '1.2.3', 'v1.2.3-rc.1', 'v1.2.3\nv1.2.4', '']) {
    const calls = [];
    await assert.rejects(
      promote({ tag, git: async (args) => { calls.push(args); return { code: 0, stdout: '', stderr: '' }; }, log: silent }),
      (error) => error instanceof PromotionRefusedError && error.message.includes(`"${tag}"`) && /v1\.2\.3/.test(error.message),
    );
    assert.deepEqual(calls, []);
  }
});

test('a tag that does not exist is refused', async (t) => {
  const repo = fastForwardable(t);
  await assert.rejects(
    promote({ tag: 'v2.0.0', git: gitIn(repo.checkout(), { env: quietEnv }), log: silent }),
    /^PromotionRefusedError: Refusing to promote v2\.0\.0: no such tag/,
  );
});

test('a merge conflict names the conflicting files, pushes nothing and leaves the checkout clean', async (t) => {
  const repo = diverged(t);
  repo.on('main');
  repo.sh(repo.person, 'reset', '--quiet', '--hard', repo.mainBefore);
  repo.commit('feature.txt', 'hotfix made on main\n');
  repo.push('main');
  const mainBefore = repo.head('main');
  const workspace = repo.checkout();
  await assert.rejects(
    promote({ tag: 'v1.1.0', git: gitIn(workspace, { env: quietEnv }), log: silent }),
    (error) => error instanceof PromotionRefusedError && /conflicts in feature\.txt, so nothing was pushed/.test(error.message),
  );
  assert.equal(repo.head('main'), mainBefore);
  assert.equal(repo.sh(workspace, 'status', '--porcelain'), '');
});

test('when main moves before the push lands, the run fetches it again and merges onto the new head', async (t) => {
  const repo = fastForwardable(t);
  const git = gitIn(repo.checkout(), { env: quietEnv });
  let raced = false;
  let movedMain = '';
  const racing = async (args) => {
    if (args[0] === 'push' && !raced) {
      raced = true;
      repo.on('main');
      repo.sh(repo.person, 'reset', '--quiet', '--hard', repo.base);
      repo.commit('hotfix.txt', 'pushed meanwhile\n');
      repo.push('main');
      movedMain = repo.head('main');
    }
    return git(args);
  };
  const lines = [];
  const result = await promote({ tag: 'v1.0.0', git: racing, log: (line) => lines.push(line) });
  assert.equal(result.how, 'merge');
  assert.equal(repo.sh(repo.origin, 'log', '-1', '--format=%P', 'main'), `${movedMain} ${repo.released}`);
  assert.match(lines.join('\n'), new RegExp(`main moved while v1\\.0\\.0 was being promoted \\(attempt 1 of ${PUSH_ATTEMPTS}\\)`));
});

test('a main that keeps moving fails the run after the bounded number of attempts', async (t) => {
  const repo = fastForwardable(t);
  const git = gitIn(repo.checkout(), { env: quietEnv });
  let pushes = 0;
  repo.on('main');
  repo.sh(repo.person, 'reset', '--quiet', '--hard', repo.base);
  const racing = async (args) => {
    if (args[0] === 'push') {
      pushes += 1;
      repo.commit('hotfix.txt', `pushed meanwhile ${pushes}\n`);
      repo.push('main');
    }
    return git(args);
  };
  await assert.rejects(
    promote({ tag: 'v1.0.0', git: racing, log: silent }),
    new RegExp(`^PromotionRefusedError: Gave up promoting v1\\.0\\.0: main moved during each of ${PUSH_ATTEMPTS} attempts`),
  );
  assert.equal(pushes, PUSH_ATTEMPTS);
});

test('a push branch protection refuses says main must let GitHub Actions push and where to allow it', async (t) => {
  const repo = fastForwardable(t);
  const hook = join(repo.origin, 'hooks', 'pre-receive');
  writeFileSync(hook, '#!/bin/sh\necho "error: GH006: Protected branch update failed for refs/heads/main." >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  await assert.rejects(
    promote({ tag: 'v1.0.0', git: gitIn(repo.checkout(), { env: quietEnv }), log: silent }),
    (error) =>
      error instanceof PromotionRefusedError &&
      /main must allow GitHub Actions \(github-actions\[bot\]\) to push/.test(error.message) &&
      /Settings > Branches/.test(error.message),
  );
  assert.equal(repo.head('main'), repo.base);
});

test('a push the workflow token may not make for a workflow change names the files and how to finish', async (t) => {
  const repo = fastForwardable(t);
  const hook = join(repo.origin, 'hooks', 'pre-receive');
  writeFileSync(
    hook,
    '#!/bin/sh\necho "refusing to allow a GitHub App to create or update workflow \\`.github/workflows/x.yml\\` without \\`workflows\\` permission" >&2\nexit 1\n',
  );
  chmodSync(hook, 0o755);
  await assert.rejects(
    promote({ tag: 'v1.0.0', git: gitIn(repo.checkout(), { env: quietEnv }), log: silent }),
    (error) =>
      error instanceof PromotionRefusedError &&
      /refused the push of v1\.0\.0 to main because it changes \.github\/workflows\/x\.yml/.test(error.message) &&
      /promote a newer release/.test(error.message) &&
      /workflows permission/.test(error.message),
  );
  assert.equal(repo.head('main'), repo.base);
});
