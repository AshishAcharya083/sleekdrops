// [repo.mirrored-code]: apps/agent/src/content/sitePages.test.ts (isSitePage)
// pins these same addresses. An article at one of them can stop the build, or
// vanish behind the page without a word, so the agent gives an article none of
// them: a page added here is added there too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CALCULATOR_PAGES } from '../data/calculators.ts';

const STANDING_PAGES = ['advertise', 'best-betting-apps', 'cookies', 'privacy', 'responsible-gambling'];
/** The articles, and the pages the sports and the calculators name. site.test.ts pins the sports. */
const NAMED_BY_DATA = ['[calculator]', '[slug]', '[sport]', 'index'];

test('the agent knows every address that is taken beside the articles', () => {
  const pages = readdirSync(fileURLToPath(new URL('../pages/[edition]', import.meta.url)), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.name.endsWith('.astro'))
    .map(({ name }) => name.replace(/\.astro$/, ''));
  assert.deepEqual(pages.filter((name) => !name.endsWith('-calculator')).sort(), [...NAMED_BY_DATA, ...STANDING_PAGES].sort());
  for (const { slug } of CALCULATOR_PAGES) assert.match(slug, /-calculator$/);
});
