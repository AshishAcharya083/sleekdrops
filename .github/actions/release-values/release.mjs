// Names the release a deploy reports. A promotion to main passes the tag it
// promoted, because on main's merge commit `git describe --tags` reads
// v0.61.0-1-g<sha> and Hera's release health would see a different release.
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { gitIn } from '../git.mjs';

const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/**
 * The release version of the checked-out HEAD, through the injected `git(args)`,
 * which resolves to `{ code, stdout, stderr }`. With a `requested` release tag
 * reachable from HEAD it is the newest release tag reachable from HEAD - the
 * requested one, or a newer release main has received since. Otherwise, after a
 * warning when one was requested, it is HEAD's `git describe --tags`, or empty
 * when no tag is reachable.
 */
export async function releaseVersion({ requested = '', git, warn }) {
  if (requested === '') return describe(git);
  if (!RELEASE_TAG.test(requested) || !(await isReachable(git, requested))) {
    warn(`The requested release ${requested} is not a release tag reachable from the built commit, so this build names its release with git describe.`);
    return describe(git);
  }
  const listed = await git(['tag', '--merged', 'HEAD', '--list', 'v*']);
  const reachable = listed.stdout.split('\n').map((line) => line.trim()).filter((tag) => RELEASE_TAG.test(tag));
  return reachable.reduce((newest, tag) => (compareReleases(tag, newest) > 0 ? tag : newest), requested);
}

async function isReachable(git, tag) {
  const resolved = await git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
  if (resolved.code !== 0) return false;
  return (await git(['merge-base', '--is-ancestor', resolved.stdout.trim(), 'HEAD'])).code === 0;
}

async function describe(git) {
  const described = await git(['describe', '--tags']);
  return described.code === 0 ? described.stdout.trim() : '';
}

function compareReleases(a, b) {
  const [, ...left] = RELEASE_TAG.exec(a);
  const [, ...right] = RELEASE_TAG.exec(b);
  for (let part = 0; part < left.length; part += 1) {
    const difference = Number(left[part]) - Number(right[part]);
    if (difference !== 0) return difference;
  }
  return 0;
}


if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = gitIn(process.cwd());
  const commit = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const environment = process.env.RELEASE_ENVIRONMENT;
  const version = await releaseVersion({
    requested: (process.env.REQUESTED_VERSION ?? '').trim(),
    git,
    warn: (message) => console.log('::warning::' + message),
  });
  if (version === '') {
    console.log(`::warning::No tag is reachable from ${commit}, so this build reports its commit but no release version.`);
  }
  await appendFile(process.env.GITHUB_ENV,
    `DEVTEAM_RELEASE_VERSION=${version}\nDEVTEAM_COMMIT_SHA=${commit}\nDEVTEAM_ENVIRONMENT=${environment}\n`);
  await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\ncommit=${commit}\n`);
  console.log(`Release ${version || '<untagged>'} at ${commit} (${environment})`);
}
