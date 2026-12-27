import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gitIn } from '../git.mjs';
import { releaseVersion } from './release.mjs';

const env = {
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Person', GIT_AUTHOR_EMAIL: 'person@example.com',
  GIT_COMMITTER_NAME: 'Person', GIT_COMMITTER_EMAIL: 'person@example.com',
};

/**
 * develop: v0.9.0 - v0.10.0 - v0.11.0, with v0.12.0 on a branch main never got.
 * main: a merge commit of v0.10.0 onto an older main, checked out as HEAD.
 */
function promotedMain(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-values-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sh = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  let change = 0;
  const commit = () => {
    change += 1;
    writeFileSync(join(dir, `file-${change}.txt`), `${change}\n`);
    sh('add', '.');
    sh('commit', '--quiet', '-m', `Change ${change}`);
  };
  sh('init', '--quiet', '--initial-branch=main');
  commit();
  sh('checkout', '--quiet', '-b', 'develop');
  commit();
  sh('tag', 'v0.9.0');
  commit();
  sh('tag', 'v0.10.0');
  commit();
  sh('tag', 'v0.11.0');
  sh('checkout', '--quiet', '-b', 'later');
  commit();
  sh('tag', 'v0.12.0');
  sh('checkout', '--quiet', 'main');
  commit();
  sh('merge', '--quiet', '--no-ff', '-m', 'Promote v0.10.0 to main', 'v0.10.0');
  return { sh, git: gitIn(dir, { env }) };
}

function warnings() {
  const lines = [];
  return { lines, warn: (line) => lines.push(line) };
}

test('a promoted tag is reported exactly, where git describe names the merge commit after it', async (t) => {
  const { git, sh } = promotedMain(t);
  const { lines, warn } = warnings();
  assert.match(sh('describe', '--tags'), /^v0\.10\.0-\d+-g[0-9a-f]+$/);
  assert.equal(await releaseVersion({ requested: 'v0.10.0', git, warn }), 'v0.10.0');
  assert.deepEqual(lines, []);
});

test('an older promoted tag reports the newest release main has received since', async (t) => {
  const { git } = promotedMain(t);
  assert.equal(await releaseVersion({ requested: 'v0.9.0', git, warn: assert.fail }), 'v0.10.0');
});

test('with no version requested the build keeps git describe', async (t) => {
  const { git, sh } = promotedMain(t);
  assert.equal(await releaseVersion({ requested: '', git, warn: assert.fail }), sh('describe', '--tags'));
});

test('a requested version the build does not contain warns and falls back to git describe', async (t) => {
  const { git, sh } = promotedMain(t);
  for (const requested of ['v0.11.0', 'v0.12.0', 'v9.9.9', 'latest']) {
    const { lines, warn } = warnings();
    assert.equal(await releaseVersion({ requested, git, warn }), sh('describe', '--tags'));
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`^The requested release ${requested} is not a release tag reachable from the built commit`));
  }
});

test('a build with no tag reachable reports no version', async (t) => {
  const { git, sh } = promotedMain(t);
  sh('checkout', '--quiet', '--orphan', 'empty');
  sh('commit', '--quiet', '--allow-empty', '-m', 'Untagged');
  assert.equal(await releaseVersion({ requested: '', git, warn: assert.fail }), '');
});
