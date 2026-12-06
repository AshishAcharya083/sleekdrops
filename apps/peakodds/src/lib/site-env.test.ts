import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deploymentOf, isIndexable } from './site-env.ts';

// The same literals as apps/sleekdrops/src/lib/site-env.test.ts.
test('only the exact string production is a production deployment', () => {
  assert.equal(deploymentOf('production'), 'production');
  assert.equal(deploymentOf('  production  '), 'production', 'a stray newline must not de-list the site');
});

test('everything else is a preview, including the values nobody meant to write', () => {
  [undefined, '', '   ', 'preview', 'develop', 'staging', 'Production', 'production ish', 'prod', 'true'].forEach((raw) => {
    assert.equal(deploymentOf(raw), 'preview', `${JSON.stringify(raw)} must not be indexable`);
  });
});

test('only a production build may be indexed, and a build with no setting may not', () => {
  assert.equal(isIndexable({ PUBLIC_SITE_ENV: 'production' }), true);
  assert.equal(isIndexable({ PUBLIC_SITE_ENV: 'preview' }), false);
  assert.equal(isIndexable({}), false);
});
