/**
 * Test support for the source-level tests: the panel has no component
 * harness, so they assert against the .tsx, .css and .html text instead.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A file's text, by a path relative to apps/admin/src. */
export function readSource(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
}

/** One `@media` block of a stylesheet: its query, its body and the px widths it names. */
export interface MediaBlock {
  readonly query: string;
  readonly body: string;
  readonly widths: readonly number[];
  /** The 1-based line the block opens on. */
  readonly line: number;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The declarations of the first rule written for exactly `selector` in `css`. */
export function cssRule(css: string, selector: string): string {
  const match = new RegExp(`(?<![\\w.:-])${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(match, `the stylesheet no longer has a ${selector} rule`);
  return match[1];
}

/** Every `@media` block in `css`, in source order. Blocks are one level deep here. */
export function mediaBlocks(css: string): MediaBlock[] {
  return [...css.matchAll(/@media\s*([^{]+)\{/g)].map((open) => {
    let depth = 1;
    let end = open.index + open[0].length;
    for (; end < css.length && depth > 0; end++) {
      if (css[end] === '{') depth++;
      else if (css[end] === '}') depth--;
    }
    const query = open[1].trim();
    return {
      query,
      body: css.slice(open.index + open[0].length, end - 1),
      widths: [...query.matchAll(/(?:max|min)-width:\s*(\d+)px/g)].map((width) => Number(width[1])),
      line: css.slice(0, open.index).split('\n').length,
    };
  });
}

/** The first `@media (max-width: <maxWidth>px)` block in `css` that mentions `contains`. */
export function mediaBlock(css: string, maxWidth: number, contains: string): string {
  const block = mediaBlocks(css).find(
    (candidate) => new RegExp(`max-width:\\s*${maxWidth}px`).test(candidate.query) && candidate.body.includes(contains),
  );
  assert.ok(block, `no @media (max-width: ${maxWidth}px) block mentions ${contains}`);
  return block.body;
}
