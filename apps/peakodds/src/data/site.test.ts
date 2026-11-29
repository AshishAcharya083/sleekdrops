import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SITE_DESCRIPTION } from './site.ts';

test('the site description fits a meta description without truncation', () => {
  assert.ok(SITE_DESCRIPTION.length <= 160, `${SITE_DESCRIPTION.length} characters`);
});
