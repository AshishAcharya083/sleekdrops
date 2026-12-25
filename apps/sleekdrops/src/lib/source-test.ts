/**
 * Test support for the source-level tests: the site has no layout harness and
 * a .astro file cannot be rendered from node's test runner, so they assert
 * against the text of the app's own components and stylesheets.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A file's text, by a path relative to apps/sleekdrops/src/lib. */
export function readSource(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The declarations of the first rule written for exactly `selector` in `css`. */
export function cssRule(css: string, selector: string): string {
  const match = new RegExp(`(?<![\\w.:-])${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(match, `the stylesheet no longer has a ${selector} rule`);
  return match[1];
}

/** The first `@media (max-width: <maxWidth>px)` block in `css` that mentions `contains`. */
export function mediaBlock(css: string, maxWidth: number, contains: string): string {
  const block = mediaBlocks(css).find(
    (candidate) => new RegExp(`^\\(max-width:\\s*${maxWidth}px\\)$`).test(candidate.query) && candidate.body.includes(contains),
  );
  assert.ok(block, `no @media (max-width: ${maxWidth}px) block mentions ${contains}`);
  return block.body;
}

/** Every custom property `css` declares, such as the tokens in styles/tokens.css. */
export function declaredProperties(css: string): Set<string> {
  return new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
}

/** Every custom property `css` reads through var(), once each, in source order. */
export function readProperties(css: string): string[] {
  return [...new Set([...css.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]))];
}

function mediaBlocks(css: string): { readonly query: string; readonly body: string }[] {
  return [...css.matchAll(/@media\s*([^{]+)\{/g)].map((open) => {
    let depth = 1;
    let end = open.index + open[0].length;
    for (; end < css.length && depth > 0; end++) {
      if (css[end] === '{') depth++;
      else if (css[end] === '}') depth--;
    }
    return { query: open[1].trim(), body: css.slice(open.index + open[0].length, end - 1) };
  });
}
