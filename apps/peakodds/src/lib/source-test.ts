/**
 * Test support for the source-level tests: they assert against the text of
 * the app's own files, such as a doc a module must stay in step with or a
 * component's styles where the site has no layout harness.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A file's text, by a path relative to apps/peakodds/src/lib. */
export function readSource(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text of an Astro component's <style> block. */
export function componentStyles(source: string): string {
  const match = /<style>([\s\S]*?)<\/style>/.exec(source);
  assert.ok(match, 'the component has no <style> block');
  return match[1];
}

/** The declarations of the first rule written for exactly `selector` in `css`. */
export function cssRule(css: string, selector: string): string {
  const match = new RegExp(`(?<![\\w.:-])${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(match, `the stylesheet no longer has a ${selector} rule`);
  return match[1];
}

interface AtRuleBlock {
  readonly query: string;
  readonly body: string;
}

/** Every `@media` block in `css` as its query and body, in source order. */
export function mediaBlocks(css: string): AtRuleBlock[] {
  return atRuleBlocks(css, 'media');
}

/** The body of the first `@container (max-width: <maxWidth>px)` block in `css`. */
export function containerBlock(css: string, maxWidth: number): string {
  const block = atRuleBlocks(css, 'container').find((candidate) => new RegExp(`^\\(max-width:\\s*${maxWidth}px\\)$`).test(candidate.query));
  assert.ok(block, `no @container (max-width: ${maxWidth}px) block`);
  return block.body;
}

/** Every block of one at-rule in `css`, nested braces and all, in source order. */
function atRuleBlocks(css: string, rule: 'media' | 'container'): AtRuleBlock[] {
  return [...css.matchAll(new RegExp(`@${rule}\\s*([^{]+)\\{`, 'g'))].map((open) => {
    let depth = 1;
    let end = open.index + open[0].length;
    for (; end < css.length && depth > 0; end++) {
      if (css[end] === '{') depth++;
      else if (css[end] === '}') depth--;
    }
    return { query: open[1].trim(), body: css.slice(open.index + open[0].length, end - 1) };
  });
}

/** The first `@media (max-width: <maxWidth>px)` block in `css` that mentions `contains`. */
export function mediaBlock(css: string, maxWidth: number, contains: string): string {
  const block = mediaBlocks(css).find(
    (candidate) => new RegExp(`^\\(max-width:\\s*${maxWidth}px\\)$`).test(candidate.query) && candidate.body.includes(contains),
  );
  assert.ok(block, `no @media (max-width: ${maxWidth}px) block mentions ${contains}`);
  return block.body;
}

/** `css` with its `@media (prefers-reduced-motion: no-preference)` blocks taken out. */
export function withoutMotionBlocks(css: string): string {
  return mediaBlocks(css)
    .filter((block) => block.query.includes('prefers-reduced-motion: no-preference'))
    .reduce((rest, block) => rest.replace(block.body, ''), css);
}

export interface HeaderRule {
  /** The URL pattern the rule applies to, such as '/*' or 'https://:project.pages.dev/*'. */
  readonly pattern: string;
  /** The headers it sets, by lower-cased name. */
  readonly headers: ReadonlyMap<string, string>;
}

/**
 * The rules of a Cloudflare Pages `_headers` file, in file order: each
 * unindented line starts a rule for that URL pattern, and the indented
 * `Name: value` lines under it are the headers it sets. Comments, blank lines
 * and `! Name` detach lines are skipped.
 *
 * Mirrors apps/sleekdrops/src/lib/source-test.ts (headerRules). Both apps' site-env.test.ts assert the same
 * literal examples.
 */
export function headerRules(text: string): HeaderRule[] {
  const rules: { pattern: string; headers: Map<string, string> }[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: new Map() });
      continue;
    }
    const header = /^\s+([^!\s:][^:]*):\s*(.*)$/.exec(line);
    const rule = rules.at(-1);
    if (header && rule) rule.headers.set(header[1].trim().toLowerCase(), header[2].trim());
  }
  return rules;
}
