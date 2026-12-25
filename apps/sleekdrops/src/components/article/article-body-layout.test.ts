/**
 * The article body paints its prose, tables and graphics only with tokens the
 * theme defines, so the dark theme reaches every part of it.
 *
 * The measured defect: GFM table headers and inline code were painted with
 * var(--paper-2, #f6f5f1), a token tokens.css never defined, so the fallback
 * hex held in the dark theme and the header row stayed a light bar with
 * unreadable text on it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cssRule, declaredProperties, readProperties, readSource } from '../../lib/source-test.ts';

const component = readSource('../components/article/ArticleBody.astro');
const tokens = readSource('../styles/tokens.css');

test('table headers and inline code take the theme’s second surface, so they darken with it', () => {
  assert.match(cssRule(component, '.article-body :global(thead)'), /background:\s*var\(--surface-2\);/);
  assert.match(cssRule(component, '.article-body :global(code)'), /background:\s*var\(--surface-2\);/);
});

test('every token the article body reads is one tokens.css defines', () => {
  const undeclared = readProperties(component).filter((name) => !declaredProperties(tokens).has(name));

  // A score bar sets its own fill width as --w on the element.
  assert.deepEqual(undeclared, ['--w']);
});
