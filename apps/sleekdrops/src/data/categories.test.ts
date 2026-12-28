import { test } from 'node:test';
import assert from 'node:assert/strict';

import { categories } from './categories.ts';

test('the category slugs are the ones the agent files deals under', () => {
  // The same literal list is pinned in apps/agent/src/platform/sleekdrops/deals.test.ts.
  assert.deepEqual(
    categories.map((category) => category.slug),
    ['tech', 'home', 'fashion', 'health', 'finance', 'travel'],
  );
});
