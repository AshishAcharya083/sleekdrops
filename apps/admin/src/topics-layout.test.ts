/**
 * The Topics tab and its manual topic drawer on the shared admin pieces. The
 * panel has no component harness, so these read the page, the drawer and the
 * stylesheet the way published-layout.test.ts does.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BREAKPOINTS } from './breakpoints.ts';
import { cssRule, mediaBlock, readSource } from './source-test.ts';

const page = readSource('pages/Topics.tsx');
const drawer = readSource('pages/ManualTopicDrawer.tsx');
const heroField = readSource('HeroImageField.tsx');
const styles = readSource('styles.css');

test('decided topics stack into cards from the wide breakpoint down', () => {
  assert.match(page, /<ScrollTable label="Decided topics" stack="wide">\s*<table className="decided">/);
  const wide = mediaBlock(styles, BREAKPOINTS.wide, '.table-stack.stack-from-wide');
  assert.match(wide, /\.card\.table-scroll\.table-stack\.stack-from-wide tr \{[^}]*display: flex;/);
  assert.match(wide, /\.card\.table-scroll\.table-stack\.stack-from-wide td\[data-label\]::before \{[^}]*content: attr\(data-label\);/);
  assert.match(
    mediaBlock(styles, BREAKPOINTS.tablet, '.card.table-scroll.table-stack tr'),
    /\.card\.table-scroll\.table-stack tr \{/,
    'a plain stacked table still waits for the tablet breakpoint',
  );
});

test('every topic action runs through useAction with an in-flight label', () => {
  assert.doesNotMatch(page, /const act = /, 'no page-local action helper');
  assert.match(page, /const action = useAction\(refreshAll\);/);
  for (const [busy, label] of [
    ['scout', 'Starting…'],
    ['approve', 'Approving…'],
    ['reject', 'Rejecting…'],
    ['approve-draft', 'Approving…'],
  ]) {
    assert.match(page, new RegExp(`busy=\\{action\\.busy === '${busy}'\\}\\s*busyLabel="${label}"`), busy);
  }
  assert.match(page, /<ApiErrorBanner error=\{action\.error\} \/>/, 'a failure shows the shared banner, never its raw message');
  assert.doesNotMatch(page, /\.message\b/);
});

test('approving a draft asks first in the shared dialog, which stays open while the run starts', () => {
  assert.doesNotMatch(page, /confirm-overlay|confirm-modal/);
  assert.match(page, /<ConfirmDialog\s+title="Start a generation run\?"\s+busy=\{action\.busy === 'approve-draft'\}/);
  const approve = page.slice(page.indexOf('const approveDraft = '), page.indexOf('const editionEvent = '));
  assert.ok(
    approve.indexOf('await action.run(') < approve.indexOf('setConfirmApprove(null)'),
    'the dialog closes only once the run has answered',
  );
});

test('the queue status and success messages use the shared notice', () => {
  assert.match(page, /\{flash && <Notice tone="ok">\{flash\}<\/Notice>\}/);
  assert.match(page, /<Notice tone="ok">\s*Topic discovery is \{queue\.running > 0 \? 'searching now' : 'waiting to start'\}/);
  assert.doesNotMatch(page, /notice-banner|error-banner/);
});

test('suggestions show a loading skeleton before the first answer, not an empty message', () => {
  assert.match(page, /\{!data && <EmptyState status="loading" \/>\}/);
  assert.match(page, /\{data && suggested\.length === 0 && \(\s*<EmptyState status="empty">/);
  assert.match(page, /Suggested topics\{data && ` \(\$\{suggested\.length\}\)`\}/, 'no count before the first answer');
});

test('a selected suggestion is tinted with the site accent and its checkbox has a 44px target', () => {
  assert.match(cssRule(styles, '.topic-row:has(input:checked)'), /background:\s*var\(--accent-soft\)/);
  const check = cssRule(styles, '.topic-row .check');
  assert.match(check, /width:\s*44px/);
  assert.match(check, /height:\s*44px/);
});

test('a disabled paper or accent button reads as disabled', () => {
  assert.match(cssRule(styles, 'button.btn.accent'), /background:\s*var\(--accent\);\s*color:\s*var\(--on-accent\)/);
  assert.match(cssRule(styles, 'button.btn.accent:disabled'), /color:\s*var\(--muted\)/);
  assert.match(cssRule(styles, 'button.btn.secondary:disabled, button.btn.ghost:disabled'), /color:\s*var\(--muted\)/);
});

test('the manual topic drawer is the shared drawer with shared fields and confirm', () => {
  assert.doesNotMatch(drawer, /drawer-overlay|confirm-overlay|confirm-modal/);
  assert.match(drawer, /<Drawer\s+title=\{editing \? 'Edit draft topic' : 'New manual topic'\}\s+badge=\{<ToneBadge value=\{MANUAL_BADGE\} \/>\}/);
  assert.match(drawer, /className="manual-topic-drawer"/);
  for (const id of ['mt-title', 'mt-instructions', 'mt-category', 'mt-posttype', 'mt-edition', 'mt-event', 'mt-references']) {
    assert.match(drawer, new RegExp(`<Field\\s+id="${id}"`), id);
  }
  assert.match(drawer, /<ConfirmDialog\s+title="Start a generation run\?"/);
  assert.match(drawer, /<ApiErrorBanner error=\{requestError\} \/>/, 'a save failure shows the shared banner');
  assert.match(drawer, /<Notice tone="warn">Topic saved, but the hero image did not\.<\/Notice>/);
  assert.match(drawer, /<Notice tone="ok">\s*<strong>Draft topic saved<\/strong>/);
  assert.doesNotMatch(drawer, /\.message\b/);
});

test('the hero image field ties its label, hint and error to its control like the shared Field', () => {
  assert.match(drawer, /<HeroImageField\s+id="mt-hero"/);
  assert.match(heroField, /<label id=\{labelId\} htmlFor=\{controlId\}>/);
  assert.match(heroField, /'aria-describedby': problem \? `\$\{hintId\} \$\{errorId\}` : hintId/);
  assert.equal(heroField.match(/\{\.\.\.control\}/g)?.length, 2, 'on the dropzone and on Replace image');
  assert.match(heroField, /<div className="field-error" id=\{errorId\} role="alert">/);
  assert.match(heroField, /<p className="hint" id=\{hintId\}>/);
});

test('the drawer goes full width at the phone breakpoint with its footer actions on a grid', () => {
  const phone = mediaBlock(styles, BREAKPOINTS.phone, '.manual-topic-drawer');
  assert.match(phone, /\.drawer\.manual-topic-drawer \{ width: 100%; border-left: 0; \}/);
  assert.match(phone, /\.mt-selects \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(phone, /\.manual-topic-drawer \.drawer-foot \.action-group \{[^}]*grid-template-columns: 1fr 1fr;/);
});

test('neither file carries a fixed style prop or an emoji', () => {
  for (const [name, source] of [['Topics.tsx', page], ['ManualTopicDrawer.tsx', drawer]]) {
    assert.doesNotMatch(source, /\bstyle=\{/, `${name} styles through classes`);
    assert.doesNotMatch(source, /\p{Extended_Pictographic}/u, `${name} writes no emoji`);
  }
});
