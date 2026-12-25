// Resolving a platform's publish target from the environment: every value
// comes from the variable the platform names, and a missing one fails with
// that name rather than borrowing another platform's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv } from '../lib/testEnv.js';

process.env.DATABASE_URL = 'postgres://unused:unused@127.0.0.1:1/unreachable';

const { resolvePublishTarget, resolveSiteTarget, siteLinks, PublishTargetError } = await import(
  './publishTarget.js'
);

const sleekdrops = {
  id: 'sleekdrops',
  publishTarget: {
    githubRepoEnv: 'GITHUB_REPO',
    siteUrlEnv: 'SITE_URL',
    rebuildHookEnv: null,
    dispatchEventType: 'content-updated',
  },
};
const peakodds = {
  id: 'peakodds',
  publishTarget: {
    githubRepoEnv: 'PEAKODDS_GITHUB_REPO',
    siteUrlEnv: 'PEAKODDS_SITE_URL',
    rebuildHookEnv: null,
    dispatchEventType: 'peakodds-content-updated',
  },
};
/** A platform rebuilt by a deploy hook instead of a dispatch. */
const hooked = {
  id: 'hooked',
  publishTarget: { ...peakodds.publishTarget, rebuildHookEnv: 'HOOKED_REBUILD_HOOK_URL' },
};

const ENV = {
  GITHUB_REPO: 'example/sleekdrops',
  SITE_URL: 'https://sleekdrops.example/',
  GITHUB_TOKEN: 'ghp-test',
  PEAKODDS_GITHUB_REPO: 'example/peakodds',
  PEAKODDS_SITE_URL: 'https://peakodds.example',
  HOOKED_REBUILD_HOOK_URL: 'https://hooks.example/deploy-secret',
};

/** Run `run` with every platform's variables set, then `overrides` applied. */
function withPlatformEnv(overrides: Record<string, string | undefined>, run: () => void): void {
  withEnv({ ...ENV, ...overrides }, run);
}

test('SleekDrops rebuilds by repository dispatch to its own repo', () => {
  withPlatformEnv({}, () => {
    assert.deepEqual(resolvePublishTarget(sleekdrops), {
      githubRepo: 'example/sleekdrops',
      siteUrl: 'https://sleekdrops.example',
      rebuildHookUrl: null,
      dispatchEventType: 'content-updated',
    });
  });
});

test('PeakOdds resolves only its own variables, and rebuilds by a dispatch event of its own', () => {
  withPlatformEnv({}, () => {
    assert.deepEqual(resolvePublishTarget(peakodds), {
      githubRepo: 'example/peakodds',
      siteUrl: 'https://peakodds.example',
      rebuildHookUrl: null,
      dispatchEventType: 'peakodds-content-updated',
    });
  });
});

test('no database variable is part of a publish target', () => {
  withPlatformEnv({ DATABASE_URL: undefined }, () => {
    assert.equal(resolvePublishTarget(sleekdrops).githubRepo, 'example/sleekdrops');
    assert.equal(resolvePublishTarget(peakodds).githubRepo, 'example/peakodds');
  });
});

test('a platform with a deploy hook resolves its URL', () => {
  withPlatformEnv({}, () => {
    assert.equal(resolvePublishTarget(hooked).rebuildHookUrl, 'https://hooks.example/deploy-secret');
  });
});

test('a missing variable throws its name, and nothing falls back to SleekDrops', () => {
  const { githubRepoEnv, siteUrlEnv } = peakodds.publishTarget;
  for (const name of [githubRepoEnv, siteUrlEnv]) {
    withPlatformEnv({ [name]: undefined }, () => {
      assert.throws(() => resolvePublishTarget(peakodds), {
        name: 'PublishTargetError',
        message: `publish target for peakodds: ${name} is not set`,
      });
    });
  }
  withPlatformEnv({ PEAKODDS_SITE_URL: '  ' }, () => {
    assert.throws(() => resolveSiteTarget(peakodds), /PEAKODDS_SITE_URL is not set/);
  });
});

test('a malformed value is refused without echoing it', () => {
  withPlatformEnv({ HOOKED_REBUILD_HOOK_URL: 'not-a-url-but-maybe-a-secret' }, () => {
    assert.throws(
      () => resolvePublishTarget(hooked),
      (err: unknown) =>
        err instanceof PublishTargetError &&
        /HOOKED_REBUILD_HOOK_URL must be an http\(s\) deploy hook URL/.test(err.message) &&
        !err.message.includes('not-a-url-but-maybe-a-secret'),
    );
  });
  withPlatformEnv({ PEAKODDS_SITE_URL: 'peakodds.example' }, () => {
    assert.throws(() => resolveSiteTarget(peakodds), /PEAKODDS_SITE_URL must be an http\(s\) URL/);
  });
  withPlatformEnv({ PEAKODDS_GITHUB_REPO: 'peakodds' }, () => {
    assert.throws(() => resolvePublishTarget(peakodds), /PEAKODDS_GITHUB_REPO must be owner\/repo/);
  });
});

test('the site resolver needs only its own variable', () => {
  withPlatformEnv({ PEAKODDS_GITHUB_REPO: undefined, GITHUB_TOKEN: undefined }, () => {
    assert.deepEqual(resolveSiteTarget(peakodds), { siteUrl: 'https://peakodds.example' });
  });
});

test("each site's production and development copies carry their address and the branch they deploy from", () => {
  withPlatformEnv(
    { PEAKODDS_DEV_SITE_URL: 'https://develop.puntergang.pages.dev', SLEEKDROPS_DEV_SITE_URL: undefined },
    () => {
      assert.deepEqual(siteLinks(peakodds), {
        production: { url: 'https://peakodds.example', branch: 'main' },
        development: { url: 'https://develop.puntergang.pages.dev', branch: 'develop' },
      });
      // Each site reads only its own development variable.
      assert.equal(siteLinks(sleekdrops).development.url, null);
    },
  );
});

test('a development address is normalised like the live one', () => {
  withPlatformEnv({ SLEEKDROPS_DEV_SITE_URL: '  https://develop.sleekdrops.pages.dev//  ' }, () => {
    assert.deepEqual(siteLinks(sleekdrops), {
      production: { url: 'https://sleekdrops.example', branch: 'main' },
      development: { url: 'https://develop.sleekdrops.pages.dev', branch: 'develop' },
    });
  });
});

test('an unset, empty or non-http address is reported as missing, never guessed', () => {
  for (const value of [undefined, '', '   ', 'develop.puntergang.pages.dev', 'ftp://develop.example']) {
    withPlatformEnv({ PEAKODDS_SITE_URL: value, PEAKODDS_DEV_SITE_URL: value }, () => {
      assert.deepEqual(
        siteLinks(peakodds),
        {
          production: { url: null, branch: 'main' },
          development: { url: null, branch: 'develop' },
        },
        String(value),
      );
    });
  }
});
