/**
 * The article body paints its prose, tables and graphics only with colour
 * tokens the theme defines, guarded as declarations because a .astro file
 * cannot be rendered from node's test runner.
 *
 * The measured defect: GFM table headers and inline code were painted with
 * var(--paper-2, #f6f5f1), a token tokens.css never defined, so the fallback
 * hex held in the dark theme and the header row stayed a light bar with
 * unreadable text on it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const component = readFileSync(fileURLToPath(new URL('./ArticleBody.astro', import.meta.url)), 'utf8');
const tokens = readFileSync(fileURLToPath(new URL('../../styles/tokens.css', import.meta.url)), 'utf8');

const COLOUR_PROPERTY = /^\s*(?:background|color|border(?:-[a-z]+)*|fill|stroke|box-shadow|outline|text-decoration-color)\s*:\s*([^;]+);/gm;

test('every colour the article body paints is a token the theme defines, so the dark theme recolours it', () => {
  const defined = new Set([...tokens.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
  const used = [...component.matchAll(COLOUR_PROPERTY)].flatMap((match) =>
    [...match[1].matchAll(/var\((--[\w-]+)/g)].map((token) => token[1]),
  );

  assert.ok(used.length > 0, 'found no colour declarations to check');
  assert.deepEqual([...new Set(used.filter((name) => !defined.has(name)))], []);
});
