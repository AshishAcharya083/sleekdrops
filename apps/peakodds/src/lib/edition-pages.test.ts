// [repo.mirrored-code]: apps/agent/src/content/sitePages.test.ts (isSitePage)
// pins these same addresses. An article at one of them can stop the build, or
// vanish behind the page without a word, so the agent gives an article none of
// them: a page added here is added there too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALCULATOR_PAGES } from '../data/calculators.ts';
import { STANDING_PAGES } from './edition-pages.ts';

test('the agent knows every address that is taken beside the articles', () => {
  assert.deepEqual([...STANDING_PAGES].sort(), ['advertise', 'best-betting-apps', 'cookies', 'privacy', 'responsible-gambling']);
  for (const { slug } of CALCULATOR_PAGES) assert.match(slug, /-calculator$/);
});
