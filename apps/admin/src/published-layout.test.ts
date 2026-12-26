/**
 * The Published tab's confirmations, live links and states. The panel has no
 * component harness, so these read the page, the shared components and the
 * stylesheet the way table-layout.test.ts does.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cssRule, readSource } from './source-test.ts';

const page = readSource('pages/Published.tsx');
const components = readSource('components.tsx');
const heroField = readSource('HeroImageField.tsx');
const styles = readSource('styles.css');

/** The JSX of the ConfirmDialog whose title is `title`, up to its closing tag. */
function confirmDialog(title: string): string {
  const start = page.indexOf(`<ConfirmDialog\n          title="${title}"`);
  assert.notEqual(start, -1, `Published.tsx has no ConfirmDialog titled ${title}`);
  return page.slice(start, page.indexOf('</ConfirmDialog>', start));
}

test('deleting a post is confirmed in the shared dialog with what deleting does', () => {
  assert.doesNotMatch(page, /window\.confirm/);
  const dialog = confirmDialog('Delete this post from the site?');
  assert.match(dialog, /<p className="confirm-topic">\s*\{deleting\.title\} <span className="mono muted confirm-slug">\(\{deleting\.slug\}\)<\/span>/);
  assert.match(dialog, /This removes it from Supabase - the next build drops the page\./);
  assert.match(dialog, />\s*Keep it\s*</, 'the safe way out comes first');
  assert.match(
    dialog,
    /<BusyButton\s+className="btn danger"\s+busy=\{deletion\.busy === deleting\.slug\}\s+busyLabel="Deleting…"\s+onClick=\{\(\) => void remove\(deleting\)\}\s*>\s*Delete\s*</,
  );
  assert.match(dialog, /<ApiErrorBanner error=\{deletion\.error\} \/>/, 'a failed delete is shown in the dialog');
  assert.match(dialog, /busy=\{deletion\.busy !== null\}/, 'the dialog locks while the delete runs');
  assert.match(page, /onClick=\{\(\) => openDelete\(p\)\}/, 'the row only opens the dialog');
  assert.match(page, /api<PublishedDeleteReply>\(publishedPostPath\(post\.slug\), \{ method: 'DELETE' \}\)/);
});

test('removing a hero image is confirmed in a dialog stacked over the drawer', () => {
  const dialog = confirmDialog('Remove the hero image?');
  assert.match(dialog, /<p className="confirm-topic">\{post\.title\}<\/p>/);
  assert.match(dialog, /The page falls back to its cover fill\./);
  assert.match(dialog, />\s*Keep it\s*</);
  assert.match(dialog, /busyLabel="Removing…"[\s\S]*onClick=\{\(\) => void remove\(\)\}\s*>\s*Remove image\s*</);
  assert.match(dialog, /<ApiErrorBanner error=\{action\.error\} \/>/);
  assert.match(page, /onRemove=\{openRemove\}/, "the drawer's Remove opens the dialog instead of removing");
  assert.match(page, /busy=\{busy \|\| confirmingRemove\}/, 'Escape closes the dialog, not the drawer under it');
  const zIndex = (selector: string): number => Number(/z-index:\s*(\d+)/.exec(cssRule(styles, selector))?.[1]);
  assert.ok(zIndex('.confirm-overlay') > zIndex('.drawer-overlay'), 'the dialog sits above the drawer');
});

test('the hero editor is the shared drawer with a 44px close', () => {
  assert.doesNotMatch(page, /detail-overlay|detail-panel/);
  assert.match(page, /<Drawer\s+title=\{post\.title\}/);
  assert.match(page, /<h3 className="sec-label">Hero image<\/h3>/);
  const close = cssRule(styles, '.drawer .close-x');
  assert.match(close, /width:\s*44px/);
  assert.match(close, /height:\s*44px/);
  assert.match(cssRule(styles, '.input'), /min-height:\s*44px/);
});

test('a live link opens the post in a new tab, says so to screen readers and is still tracked', () => {
  const link = page.slice(page.indexOf('function PostLink('), page.indexOf('const HERO_BUSY_STATUS'));
  assert.match(link, /if \(!url\) return <>\{slug\}<\/>;/, 'a post with no live address shows its bare slug');
  assert.match(link, /target="_blank"\s+rel="noreferrer"/);
  assert.match(link, /track\(EVENTS\.liveLinkOpened, \{ target: LIVE_LINK_TARGETS\.siteArticle, slug, surface: SURFACES\.published \}\)/);
  assert.match(link, /<span className="ext" aria-hidden="true">\s*↗\s*<\/span>/);
  assert.match(link, /<span className="sr"> \(opens the live post in a new tab\)<\/span>/);
  assert.match(page, /url=\{siteArticleUrl\(platform, p\.slug, p\.edition_id\)\}/);
  assert.match(cssRule(styles, '.post-slug a'), /padding:\s*15px 0/, 'a 44px hit area');
});

test("the live link's arrow stays on the slug's last line", () => {
  const link = page.slice(page.indexOf('function PostLink('), page.indexOf('const HERO_BUSY_STATUS'));
  assert.match(link, /<span className="slug-text">\{slug\}<\/span>\s*\{'\\u2060'\}\s*<span className="ext"/, 'a word joiner ties the arrow to the slug');
  assert.match(cssRule(styles, '.post-slug .slug-text'), /text-decoration:\s*underline/, 'the underline stops at the slug');
  assert.doesNotMatch(cssRule(styles, '.post-slug .ext'), /inline-block/, 'an inline-block arrow breaks away from the word joiner');
});

test('decorative glyphs on the tab are hidden from assistive tech', () => {
  assert.doesNotMatch(page, /🖼/, 'the hero button uses the line icon, not an emoji');
  assert.match(page, /<svg className="line-icon" viewBox="0 0 24 24" aria-hidden="true">/);
  assert.match(page, /<span className="hero-thumb empty" aria-hidden="true">/);
  assert.match(heroField, /<div className="dz-icon" aria-hidden="true">/);
});

test('the title column keeps a reading width and the dense table scrolls instead', () => {
  assert.match(cssRule(styles, '.post-title'), /overflow-wrap:\s*anywhere/, 'a title that breaks anywhere sets no width of its own');
  assert.match(cssRule(styles, '.published td.stack-lead'), /min-width:\s*300px/, 'so the column holds a floor above the tablet breakpoint');
  assert.match(cssRule(styles, '.card.table-scroll.table-stack td'), /min-width:\s*0/, 'and lets it go in the stacked card');
});

test('the tab loads, empties and goes stale through the shared states', () => {
  assert.match(page, /<ApiErrorBanner error=\{error\} onRetry=\{refresh\} \/>/);
  assert.match(page, /\{!data && !error && <EmptyState status="loading" \/>\}/, 'nothing says empty before the first answer');
  assert.match(page, /The published posts could not be loaded\. Nothing here has changed\./);
  assert.match(page, /\{data && posts\.length === 0 && <EmptyState status="empty" title=\{`No \$\{platform\.name\} posts published yet`\} \/>\}/);
  assert.match(page, /<ScrollTable label="Published posts" stack>\s*<table className=\{stale \? 'stale' : undefined\}>/);
  assert.match(page, /<StaleNote stale=\{stale\} \/>/);
});

test('a notice says whether the rebuild went out in the shared ok or warn tone', () => {
  assert.match(components, /const NOTICE_CLASS: Record<NoticeTone \| 'info', string> = \{ ok: 'notice-banner', warn: 'warn-banner', info: 'info-banner' \};/);
  assert.match(components, /<div className=\{NOTICE_CLASS\[tone\]\} role="status">\s*<span className="banner-text">\{children\}<\/span>/);
  assert.match(page, /<Notice tone=\{notice\.tone\}>\s*\{notice\.lead\}\s*<span className="mono">\{notice\.slug\}<\/span>\s*\{notice\.outcome\}/);
});
