/**
 * The Settings tab's layout promises: one column of panels inside the shell's
 * own gutter, labels beside their controls only at desk width, a save bar that
 * sticks to the foot of the viewport, and a version history that stacks on a
 * phone. The panel has no layout harness, so - as in table-layout.test.ts -
 * these guard the markup and the declarations the behaviour rests on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BREAKPOINTS } from './breakpoints.ts';
import { cssRule, mediaBlocks, readSource } from './source-test.ts';

const styles = readSource('./styles.css');
const pages = [
  { name: 'pages/Settings.tsx', source: readSource('./pages/Settings.tsx') },
  { name: 'pages/PlatformProfile.tsx', source: readSource('./pages/PlatformProfile.tsx') },
];
const otherPages = readdirSync(fileURLToPath(new URL('./pages', import.meta.url)))
  .filter((file) => file.endsWith('.tsx') && !pages.some(({ name }) => name === `pages/${file}`))
  .map((file) => readSource(`./pages/${file}`));
const components = readSource('./components.tsx');
const panelComponents = ['Panel', 'DisclosurePanel'].map((name) => {
  const start = components.indexOf(`export function ${name}(`);
  assert.ok(start !== -1, `components.tsx no longer has ${name}`);
  return { name: `components.tsx ${name}`, source: components.slice(start, components.indexOf('\n}\n', start)) };
});

/** Every class a source names: in className="..." and in the string literals of className={...}. */
function classNames(source: string): string[] {
  const literal = [...source.matchAll(/className="([^"]+)"/g)].map((m) => m[1]);
  const expressions = [...source.matchAll(/className=\{([^}]*)\}/g)].flatMap((m) =>
    [...m[1].matchAll(/'([^']+)'|`([^`$]+)/g)].map((s) => s[1] ?? s[2]),
  );
  return [...literal, ...expressions].flatMap((names) => names.split(/\s+/)).filter(Boolean);
}

const definedInStyles = (name: string): boolean =>
  new RegExp(`\\.${name.replace(/[-]/g, '\\-')}(?![\\w-])`).test(styles);

test('the Settings panels are styled by classes in styles.css, never inline', () => {
  for (const { name, source } of [...pages, ...panelComponents]) {
    assert.doesNotMatch(source, /\bstyle=\{/, `${name} carries an inline style`);
    for (const className of classNames(source)) {
      assert.ok(definedInStyles(className), `${name} uses .${className}, which styles.css does not define`);
    }
  }
  assert.doesNotMatch(pages[0].source + pages[1].source, /settings-grid|profile-card/, 'the old layout classes are gone');
});

test('every media query that sizes a Settings panel uses a named breakpoint', () => {
  const named = Object.values(BREAKPOINTS);
  const allowed = new Set<number>([...named, ...named.map((width) => width + 1)]);
  // The classes only these two pages use; shared ones such as .row are laid out by their own tabs.
  const shared = new Set(otherPages.flatMap(classNames));
  const settingsClasses = new Set(pages.flatMap(({ source }) => classNames(source)).filter((name) => !shared.has(name)));
  const blocks = mediaBlocks(styles).filter((block) =>
    [...settingsClasses].some((name) => new RegExp(`\\.${name}(?![\\w-])`).test(block.body)),
  );
  assert.ok(blocks.length > 0, 'found no media query for the Settings panels');
  for (const block of blocks) {
    for (const width of block.widths) {
      assert.ok(allowed.has(width), `styles.css:${block.line} sizes Settings at ${width}px, outside BREAKPOINTS`);
    }
  }
});

test('the panels sit in one column inside the shell gutter, with no gutter of their own', () => {
  const settings = cssRule(styles, '.settings');
  assert.match(settings, /display:\s*grid/);
  assert.match(settings, /max-width:\s*960px/);
  assert.doesNotMatch(settings, /padding|margin/, 'the shell .wrap gutter is the only side gutter');
  assert.match(pages[0].source, /<div className="settings">\s*<PlatformProfileEditor \/>\s*<PipelineSettings/);
});

test('a label sits beside its control at desk width and above it from the tablet breakpoint down', () => {
  assert.doesNotMatch(cssRule(styles, '.fields > .field'), /grid-template-columns/, 'stacked by default');
  const desk = mediaBlocks(styles).find(
    (block) => block.query.includes(`min-width: ${BREAKPOINTS.tablet + 1}px`) && block.body.includes('.fields > .field'),
  );
  assert.ok(desk, 'no desk-width rule puts the label beside its control');
  assert.match(cssRule(desk.body, '.fields > .field'), /grid-template-columns:\s*230px minmax\(0, 1fr\)/);
  assert.match(cssRule(desk.body, '.fields > .field > label'), /grid-row:\s*1 \/ span 4/);
});

test('every control is a 44px target with a focus ring, a collapsed panel heading included', () => {
  assert.match(cssRule(styles, '.input, .textarea, .select'), /min-height:\s*44px/);
  assert.match(cssRule(styles, 'details.settings-panel > summary'), /min-height:\s*44px/);
  assert.match(styles, /:where\([^)]*\bsummary\b[^)]*\):focus-visible\s*\{\s*outline: 3px solid var\(--focus\)/);
  assert.match(cssRule(styles, '.linkish'), /min-height:\s*44px/);
  for (const { name, source } of pages) {
    assert.doesNotMatch(source, /btn[\w ]* small/, `${name} uses a small button below 44px`);
  }
});

test('the save bar sticks to the foot of the viewport, inside the settings form only', () => {
  const bar = cssRule(styles, '.savebar');
  assert.match(bar, /position:\s*sticky/);
  assert.match(bar, /bottom:\s*0/);
  assert.match(bar, /box-shadow:\s*0 10px 0 var\(--bg\)/, 'content scrolling under it is masked');
  const form = pages[0].source.slice(pages[0].source.indexOf('<div className="settings-form">'));
  assert.ok(form.indexOf('<div className="savebar">') > 0, 'the save bar is inside the settings form');
});

test('the version history is a short list that stacks on a phone, not a scrolling table', () => {
  const profile = pages[1].source;
  assert.match(profile, /<ol className="versions" aria-label="Profile version history">/);
  assert.doesNotMatch(profile, /<table|ScrollTable|table-stack/);
  const phone = mediaBlocks(styles).find(
    (block) => block.query.includes(`max-width: ${BREAKPOINTS.phone}px`) && block.body.includes('.versions li'),
  );
  assert.ok(phone, 'no phone rule stacks a version');
  assert.match(cssRule(phone.body, '.versions li'), /grid-template-columns:\s*minmax\(0, 1fr\)/);
});
