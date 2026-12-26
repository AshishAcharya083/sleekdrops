/**
 * The Pipeline board and article panel, guarded at source level: the panel
 * has no component harness, so these read Pipeline.tsx, components.tsx and
 * styles.css for the layout and accessibility rules a screenshot would miss.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BREAKPOINTS } from './breakpoints.ts';
import { cssRule, mediaBlock, mediaBlocks, readSource } from './source-test.ts';

const styles = readSource('./styles.css');
const pipeline = readSource('./pages/Pipeline.tsx');
const components = readSource('./components.tsx');
const rule = (selector: string): string => cssRule(styles, selector);

/** The opening tag in `source` of the first `<tag ...>` that carries `marker`, attribute order aside. */
function openingTag(source: string, tag: string, marker: string): string {
  const found = [...source.matchAll(new RegExp(`<${tag}\\b[^>]*>`, 'g'))].find((match) => match[0].includes(marker));
  assert.ok(found, `no <${tag}> carries ${marker}`);
  return found[0];
}

test('the board shows four lanes, two by two at tablet width and one per row on a phone', () => {
  assert.match(rule('.board'), /grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(mediaBlock(styles, BREAKPOINTS.tablet, '.board'), /repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(mediaBlock(styles, BREAKPOINTS.phone, '.board'), /grid-template-columns:\s*minmax\(0, 1fr\)/);
  const boardWidths = mediaBlocks(styles)
    .filter((block) => /\.board\s*\{/.test(block.body))
    .flatMap((block) => block.widths);
  assert.deepEqual(boardWidths, [BREAKPOINTS.tablet, BREAKPOINTS.phone], 'no page-local lane width');
});

test('each lane card is a keyboard button at least 44px tall that names its article', () => {
  const card = openingTag(pipeline, 'button', 'className="cardlet"');
  for (const attribute of ['type="button"', 'data-article-id={article.id}', 'onClick={onOpen}']) {
    assert.ok(card.includes(attribute), attribute);
  }
  assert.doesNotMatch(pipeline, /<div className="cardlet"/);
  assert.match(rule('.board .cardlet'), /min-height:\s*44px/);
  assert.match(rule('.cardlet-reason.red'), /color:\s*var\(--red\)/);
  assert.match(rule('.cardlet-reason.amber'), /color:\s*var\(--amber\)/);
});

test('a lane card lifts on hover, and not when the operator asked for less motion', () => {
  assert.match(rule('.board .cardlet:hover'), /transform:\s*translate\(-1px, -1px\)/);
  assert.match(rule('.board .cardlet:hover'), /box-shadow:\s*3px 3px 0 var\(--ink\)/);
  const reduced = mediaBlocks(styles).find((block) => block.query.includes('prefers-reduced-motion'));
  assert.ok(reduced, 'the sheet has a reduced-motion block');
  assert.match(reduced.body, /\.board \.cardlet\s*\{\s*transition:\s*none/);
  assert.match(reduced.body, /\.board \.cardlet:hover\s*\{\s*transform:\s*none/);
});

test('the hero pill is plain text, and a Done card says done once', () => {
  assert.match(pipeline, /<ToneBadge value=\{\{ tone: 'violet', label: 'hero' \}\} \/>/);
  assert.doesNotMatch(pipeline, /🖼/);
  assert.match(pipeline, /article\.stage !== article\.status && <Badge value=\{article\.stage\} \/>/);
});

test('the wide drawer rules stay on the article panel, leaving other drawers as they were', () => {
  assert.equal(rule('.drawer-foot .foot-status').trim(), 'font-size: 12px;', 'other tabs keep their footer row');
  assert.match(rule('.drawer.wide .drawer-foot .foot-status'), /flex:\s*1 1 260px/);
  const channels = readSource('./pages/Channels.tsx');
  assert.doesNotMatch(channels, /className="drawer wide"/, 'the queue-item drawer keeps its 580px width');
});

test('the per-stage controls in the attempt history name the stage they act on', () => {
  assert.match(pipeline, /aria-label=\{`Retry from this stage: \$\{group\.stage\}`\}/);
  assert.match(pipeline, /aria-label=\{`Test this step only: \$\{group\.stage\}`\}/);
});

test('the article panel is the shared wide Drawer, with its confirmations on ConfirmDialog', () => {
  assert.match(pipeline, /<Drawer\s+size="wide"/);
  assert.doesNotMatch(pipeline, /detail-overlay|detail-panel|confirm-overlay/, 'no hand-built overlay left');
  const drawer = openingTag(components, 'div', 'role="dialog"');
  for (const attribute of ['aria-modal="true"', 'aria-label={title}', "size === 'wide' ? ' wide' : ''"]) {
    assert.ok(drawer.includes(attribute), attribute);
  }
  assert.match(components, /\{footer && <div className="drawer-foot">\{footer\}<\/div>\}/, 'no empty footer bar while loading');
  assert.match(rule('.drawer.wide'), /width:\s*min\(720px, 100%\)/);
  assert.match(rule('.drawer .close-x'), /width:\s*44px;\s*height:\s*44px/);
});

test('the shared overlays move focus in, keep Tab inside and give it back', () => {
  assert.equal(components.match(/useDialogFocus\(overlay\b/g)?.length, 2, 'Drawer and ConfirmDialog');
  assert.match(components, /nextFocusIndex\(focusables\.length, current, e\.shiftKey\)/);
  assert.match(components, /useEscape\(onClose, busy\)/, 'Escape still closes the drawer');
  assert.match(components, /useEscape\(onCancel, busy\)/, 'and cancels the dialog');
});

test('closing the panel returns focus to its lane card, or to the board when the card is gone', () => {
  assert.match(pipeline, /querySelector<HTMLElement>\(`\[data-article-id="\$\{CSS\.escape\(openId\)\}"\]`\) \?\?\s*boardRef\.current/);
  const board = openingTag(pipeline, 'div', 'className="board"');
  for (const attribute of ['ref={boardRef}', 'tabIndex={-1}', 'aria-label="Pipeline board"']) {
    assert.ok(board.includes(attribute), attribute);
  }
});

test('a confirmation over the panel takes Escape without closing the panel', () => {
  assert.match(pipeline, /busy=\{confirming !== null\}/);
});

test('wide panel tables scroll inside the shared ScrollTable, never widening the drawer', () => {
  for (const label of [
    'label={`Attempt history table for ${group.stage}`}',
    'label="Evidence strata that came up short"',
    'label="Affiliate links"',
    'label="Agent sessions with no recorded stage"',
  ]) {
    assert.ok(pipeline.includes(`<ScrollTable ${label}>`), label);
  }
  assert.match(rule('.drawer.wide .card.table-scroll table'), /min-width:\s*640px/);
  assert.match(rule('.drawer.wide .ap-links .card.table-scroll table'), /min-width:\s*460px/);
});

test('the stage timeline stacks at the shared phone breakpoint', () => {
  assert.match(mediaBlock(styles, BREAKPOINTS.phone, '.stage-row'), /grid-template-columns:\s*14px minmax\(0, 1fr\) auto/);
  assert.doesNotMatch(styles, /@media \(max-width: 760px\)/);
});

test('on a phone the panel footer action takes the full width', () => {
  assert.match(
    mediaBlock(styles, BREAKPOINTS.phone, '.drawer.wide .drawer-foot'),
    /\.drawer\.wide \.drawer-foot \.action-group button\.btn \{ flex: 1 1 auto; \}/,
  );
});

test('the board styles only its own lanes, leaving the Offers context lane as it was', () => {
  assert.match(rule('.board .lane'), /background:\s*var\(--well\)/);
  assert.match(rule('.lane'), /background:\s*var\(--panel\)/);
  assert.match(rule('.lane h4'), /var\(--font-type\)/);
  assert.match(rule('.lane h4'), /text-transform:\s*uppercase/);
  assert.match(rule('.cardlet'), /margin-bottom:\s*8px/);
  assert.match(rule('.cardlet .meta'), /display:\s*flex/);
});

test('a text input in the article panel is at least 44px tall', () => {
  assert.match(rule('.ap-group .input'), /min-height:\s*44px/);
});
