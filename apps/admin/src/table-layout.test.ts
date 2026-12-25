/**
 * Every wide table in the panel (agent sessions is 8-9 columns) is wider than
 * a phone viewport as soon as it holds a row. Until this fix nothing between
 * the table and the document scrolled, so the whole panel slid sideways -
 * v0.10.0's header fix removed that symptom from an empty database and this
 * one removes it from a populated one. The panel has no layout harness (the
 * fix was measured in Chromium at 390x844 and 768x1024), so this guards the
 * declarations and the markup that let a table scroll inside its own card.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BREAKPOINTS } from './breakpoints.ts';
import { cssRule, mediaBlock, readSource } from './source-test.ts';

const styles = readSource('styles.css');
const pageDir = fileURLToPath(new URL('./pages', import.meta.url));
const pages = readdirSync(pageDir)
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => ({ name: f, source: readSource(`pages/${f}`) }));
/** The shared table card: a page that renders one gets the scrolling region above. */
const components = { name: 'components.tsx', source: readSource('components.tsx') };

const rule = (selector: string): string => cssRule(styles, selector);

test('a table card scrolls horizontally instead of widening the page', () => {
  const scroll = rule('.card.table-scroll');
  assert.match(scroll, /overflow-x:\s*auto/, 'the card must scroll its own overflow');
  assert.match(scroll, /padding:\s*0/, 'a table card keeps the flush edges the markup used to inline as padding: 0');
  assert.match(scroll, /position:\s*relative/, 'a visually hidden header label is clipped by the card, not laid out on the page');
});

/** The scroll container every table in the panel sits in. */
const SCROLLERS = ['card table-scroll'];
const openingTag = (className: string): RegExp =>
  new RegExp(`<div className=(?:"${className}"|\\{\`${className}[^\`]*\`\\})[^>]*>`, 'g');

test('the scroll container is reachable and visible to keyboard users', () => {
  assert.match(rule('.card.table-scroll:focus-visible'), /outline:/, 'a focusable region needs a focus ring');
  for (const { name, source } of [...pages, components]) {
    for (const scroller of SCROLLERS) {
      for (const opening of source.match(openingTag(scroller)) ?? []) {
        assert.match(opening, /tabIndex=\{0\}/, `${name}: a scrollable region must be keyboard-focusable`);
        assert.match(opening, /role="region"/, `${name}: the region needs a role`);
        assert.match(opening, /aria-label=[{"]/, `${name}: the region needs a name`);
      }
    }
  }
});

test('every table sits in a scrolling container', () => {
  assert.match(
    components.source,
    /const stackClass = stack\s*\? ` table-stack\$\{stack === 'wide' \? ' stack-from-wide' : ''\}\$\{STACK_LAYOUT_CLASS\[stackLayout\]\}`\s*: '';\s*return \(\s*<div className=\{`card table-scroll\$\{stackClass\}`\} tabIndex=\{0\} role="region" aria-label=\{label\}>/,
  );
  for (const { name, source } of pages) {
    for (const table of source.matchAll(/<table[\s>]/g)) {
      const before = source.slice(0, table.index);
      const enclosing = Math.max(
        ...SCROLLERS.map((scroller) => before.lastIndexOf(`<div className="${scroller}"`)),
        before.lastIndexOf('<div className="card'),
        before.lastIndexOf('<ScrollTable '),
      );
      assert.notEqual(enclosing, -1, `${name}: a table outside a container cannot scroll`);
      assert.ok(
        source.slice(enclosing).startsWith('<ScrollTable ') ||
          SCROLLERS.some((scroller) => source.slice(enclosing).startsWith(`<div className="${scroller}"`)),
        `${name}: this table's container cannot scroll`,
      );
    }
  }
});

test('a stacked table stays an ordinary sideways-scrolling table above the tablet breakpoint', () => {
  assert.match(components.source, /\bstack = false/, 'a table is stacked only when it asks to be');
  assert.match(rule('.card.table-scroll table'), /min-width:\s*980px/, 'the dense floor still holds above 900px');
  assert.doesNotMatch(
    styles.replace(/@media[^{]+\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g, ''),
    /\.card\.table-scroll\.table-stack\s*\{/,
    'outside its media query the family leaves the card alone',
  );
});

test('below the tablet breakpoint each stacked row is a labelled card with nothing scrolling sideways', () => {
  const stack = mediaBlock(styles, BREAKPOINTS.tablet, '.table-stack');
  const ruleIn = (selector: string): string => cssRule(stack, selector);
  assert.match(ruleIn('.card.table-scroll.table-stack'), /overflow:\s*visible/, 'the card stops scrolling');
  assert.match(ruleIn('.card.table-scroll.table-stack table'), /min-width:\s*0/, 'the 980px floor is lifted');
  const thead = ruleIn('.table-stack thead');
  assert.match(thead, /position:\s*absolute/, 'the header row is hidden visually');
  assert.doesNotMatch(thead, /display:\s*none/, 'but stays in the accessibility tree');
  assert.match(ruleIn('.card.table-scroll.table-stack tr'), /display:\s*flex;[^}]*flex-wrap:\s*wrap/, 'each row is a wrapping card');
  assert.match(ruleIn('.card.table-scroll.table-stack td[data-label]::before'), /content:\s*attr\(data-label\)/, 'each cell prints its label');
  assert.match(ruleIn('.card.table-scroll.table-stack td:empty'), /display:\s*none/, 'a blank cell drops out');
  const actions = ruleIn('.card.table-scroll.table-stack td.stack-actions');
  assert.match(actions, /flex:\s*1 1 100%/, 'the actions keep a full row of their own');
  assert.doesNotMatch(actions, /display:\s*none/, 'and are never hidden');
  assert.match(ruleIn('.card.table-scroll.table-stack table.stale tbody tr'), /repeating-linear-gradient/, 'a stale card keeps its stripes');
});

test('the stacked list labels its value cells from the wide breakpoint down, not just below the tablet one', () => {
  const list = mediaBlock(styles, BREAKPOINTS.wide, '.stack-list');
  assert.match(
    cssRule(list, '.card.table-scroll.table-stack.stack-list td[data-label]::before'),
    /content:\s*attr\(data-label\)/,
    'between the tablet and wide breakpoints only this block applies, so it must print the label itself',
  );
  assert.match(
    cssRule(list, '.card.table-scroll.table-stack.stack-list td[data-label]'),
    /flex-wrap:\s*wrap;[^}]*max-width:\s*100%/,
    'a pair wider than the row puts its value under the label instead of running past the card',
  );
});
