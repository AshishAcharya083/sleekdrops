/**
 * The site header's layout. The site has no layout harness (the Sections row
 * was measured in Chromium: four main links and the ten sports need about
 * 1250px on one line, more than the 1160px a desktop column gives), so these
 * guard the CSS that puts the sports on their own line above phone width.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentStyles, cssRule, mediaBlocks, readSource } from '../../lib/source-test.ts';

const sections = componentStyles(readSource('../components/layout/SectionsNav.astro'));
const phone = mediaBlocks(sections).find((block) => block.query.includes('max-width: 640px'));

test('above phone width the sport chips take their own line under the main links, with no divider', () => {
  assert.match(cssRule(sections, '.sections-in'), /flex-wrap:\s*wrap;/);
  assert.match(cssRule(sections, '.sec-sports'), /flex:\s*1 0 100%;/);
  assert.match(cssRule(sections, '.sec-div'), /display:\s*none;/);
});

test('on phones the main links, divider and sports stay one sideways-scrolling rail', () => {
  assert.ok(phone, 'the phone block');
  assert.match(cssRule(phone.body, '.sections-in'), /flex-wrap:\s*nowrap;/);
  assert.match(cssRule(phone.body, '.sections-in'), /overflow-x:\s*auto;/);
  assert.match(cssRule(phone.body, '.sec-div'), /display:\s*block;/);
  assert.match(cssRule(phone.body, '.sec-sports'), /flex:\s*none;/);
});
