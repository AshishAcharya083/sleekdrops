/**
 * The panel header holds the title, the site switcher, the admin token field
 * and the tabs. Until v0.10.0 nothing in it could shrink or wrap, so its
 * natural width (~1000px) simply pushed past the viewport and the whole page
 * scrolled sideways on anything narrower. The panel has no layout harness -
 * the shell was measured in Chromium from 320px to 1440px - so this guards the
 * declarations that let the header reflow at all, and the one container the
 * header and every tab share.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cssRule, mediaBlock, readSource } from './source-test.ts';

const styles = readSource('./styles.css');
const app = readSource('./App.tsx');
const rule = (selector: string): string => cssRule(styles, selector);

test('the header rows wrap instead of widening the page', () => {
  assert.match(rule('.topbar-row'), /flex-wrap:\s*wrap/, 'the title row must wrap');
  assert.match(rule('.tab-bar'), /flex-wrap:\s*wrap/, 'the tabs must wrap');
  assert.match(rule('.site-switch'), /flex-wrap:\s*wrap/, 'the site switcher must wrap');
});

test('the token field shrinks rather than holding a fixed width', () => {
  const field = rule('.token-field');
  assert.doesNotMatch(field, /(?<!max-|min-)width:\s*\d/, 'a fixed width cannot shrink');
  assert.match(field, /min-width:\s*0/, 'min-width: 0 lets a flex item shrink below its content');
  assert.match(field, /max-width:\s*\d+px/, 'a max-width keeps the field from stretching');
  assert.doesNotMatch(rule('.token-field input'), /(?<!max-|min-)width:\s*\d/, 'flex sizes the input');
});

test('the token field takes a row of its own at tablet width', () => {
  const tablet = mediaBlock(styles, 900, '.token-field');
  assert.match(tablet, /flex-basis:\s*100%/);
  assert.match(tablet, /max-width:\s*none/, 'the field grows instead of sitting pinned and small');
});

test('the header and every tab share one container and gutter', () => {
  const wrap = rule('.wrap');
  assert.match(wrap, /max-width:\s*1360px/);
  assert.match(wrap, /padding-inline:\s*var\(--gutter\)/);
  assert.match(app, /<header className="topbar">\s*<div className="wrap">/, 'the header sits in the container');
  assert.match(app, /<main className="wrap main">/, 'and so does every tab');
  assert.match(mediaBlock(styles, 900, '--gutter'), /--gutter:\s*24px/);
  assert.match(mediaBlock(styles, 520, '--gutter'), /--gutter:\s*16px/);
});

test('the header sticks above the phone breakpoint and scrolls away below it', () => {
  assert.match(rule('.topbar'), /position:\s*sticky/);
  assert.match(mediaBlock(styles, 520, '.topbar'), /\.topbar\s*\{\s*position:\s*static/);
});

test('every shell control is a 44px target', () => {
  assert.match(rule('.site-switch button'), /min-height:\s*44px/);
  assert.match(rule('.tab-bar button'), /min-height:\s*46px/);
  assert.match(rule('.token-field'), /min-height:\s*44px/);
  assert.match(rule('button.btn'), /min-height:\s*44px/);
  assert.match(rule('button.btn.small::after'), /inset:\s*-5px 0/, 'a 36px small button reaches 46px');
});

test('the current tab and site are marked for assistive tech, not only by a class', () => {
  assert.match(app, /aria-current=\{t === shownTab \? 'page' : undefined\}/);
  assert.match(app, /aria-pressed=\{p\.id === platformId\}/);
  assert.doesNotMatch(app, /'active'/, 'no class-only selection');
  assert.match(rule("button[aria-current='page']::after"), /background:\s*var\(--accent\)/);
});

test('the header markup sets no fixed pixel widths or inline styles of its own', () => {
  // App.tsx is the shell: the header and the tab switch, nothing else - so an
  // inline width anywhere in it is one of the header's own, overriding the rule.
  assert.match(app, /className="topbar"/, 'App.tsx no longer renders the header');
  assert.doesNotMatch(app, /width:\s*\d/, 'an inline width would override the responsive rule');
  assert.doesNotMatch(app, /style=\{/, 'the shell styles through classes and data attributes');
});

test('shell motion stops under reduced motion', () => {
  const reduced = styles.slice(styles.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reduced, /\.site-switch button, \.tab-bar button \{ transition: none; \}/);
  assert.match(reduced, /button\.btn:hover:not\(:disabled\), button\.btn:active:not\(:disabled\) \{ transform: none; \}/);
});

test("a site with no accent shows an ink swatch, not the current site's colour", () => {
  assert.match(rule("[data-site-accent='ink']"), /--accent:\s*var\(--ink\)/);
  assert.match(app, /<span className="swatch" data-site-accent=\{siteAccent\(p\.id\)\} aria-hidden="true" \/>/);
});

test('the error state sets Retry beside its sentence while prose banners keep flowing inline', () => {
  assert.doesNotMatch(rule('.error-banner, .warn-banner, .notice-banner, .info-banner'), /display:\s*flex/);
  assert.match(
    styles,
    /\.error-banner:has\(> \.banner-text\)[^{]*\{\s*display:\s*flex;[^}]*flex-wrap:\s*wrap/,
    'only a banner holding a sentence and an action becomes a row',
  );
});
