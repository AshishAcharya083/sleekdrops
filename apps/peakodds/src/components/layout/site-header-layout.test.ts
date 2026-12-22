/**
 * The site header's layout. The site has no layout harness (the Sections row
 * was measured in Chromium at 1280px with the AU edition's ten sports and the
 * four main links, where the sports wrap to two lines in their own column), so
 * these guard the sizes that keep the sports beside the main links on desktop.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentStyles, cssRule, readSource } from '../../lib/source-test.ts';

const sections = componentStyles(readSource('../components/layout/SectionsNav.astro'));

test("the Sections row's tiles, chips and gaps keep AU's ten sports beside the main links on a desktop row", () => {
  assert.match(cssRule(sections, '.sections-in'), /gap:\s*var\(--space-2\);/);
  assert.match(cssRule(sections, '.sec-link'), /padding:\s*0 var\(--space-3\);/);
  assert.match(cssRule(sections, '.sec-sports'), /gap:\s*var\(--space-1-5\) var\(--space-1\);/);
  assert.match(sections, /\n\s*\.chip\s*\{[^}]*padding:\s*0 var\(--space-2-5\);/, 'the chips\' own rule, after the rule they share with the tiles');
});
