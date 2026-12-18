// [peakodds.design-tokens]: colour lives only in styles/tokens.css. Every
// other stylesheet, page, layout and component - inline SVG fill and stroke
// included - styles with the custom properties tokens.css defines, so the
// palette and its contrast guarantees hold on every page in light and dark.
// The design system's own type sizes and spacing come from tokens.css too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SPORT_FILLS } from '../lib/listing.ts';

const STYLES = dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = dirname(STYLES);
const TOKENS = join(STYLES, 'tokens.css');
const CHECKED_EXTENSIONS = new Set(['.astro', '.css']);
// The design system's own folders. Page and listing components from the cards
// stacked on it are left to adopt the type and spacing tokens on their own.
const DESIGN_SYSTEM_FOLDERS = ['styles', 'components/ui', 'components/layout', 'layouts'];

const COLOUR_LITERAL = /(?<![\w&-])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b|\b(?:rgba?|hsla?)\(/gi;
// A length written into a type-size or spacing declaration. Unitless line
// heights and 0 are not values a token would name.
const TYPE_OR_SPACING_LENGTH =
  /\b(?:font(?:-size)?|line-height|padding(?:-[a-z-]+)?|margin(?:-[a-z-]+)?|(?:row-|column-)?gap)\s*:[^;{}]*?(?<![\w-])\d*\.?\d+(?:px|rem|em)\b/gi;
const PROPERTY_DECLARATION = /(--[\w-]+)\s*:/g;

/** The colour literals in a stylesheet or component, as written. */
function colourLiterals(source: string): string[] {
  return source.match(COLOUR_LITERAL) ?? [];
}

/** The type-size and spacing declarations in a stylesheet or component that write a raw length. */
function typeOrSpacingLengths(source: string): string[] {
  return source.match(TYPE_OR_SPACING_LENGTH) ?? [];
}

async function styledSources(): Promise<{ file: string; source: string }[]> {
  const entries = await readdir(SOURCE_ROOT, { recursive: true });
  const files = entries
    .map((entry) => join(SOURCE_ROOT, entry))
    .filter((file) => CHECKED_EXTENSIONS.has(extname(file)) && file !== TOKENS);
  return Promise.all(files.map(async (file) => ({ file, source: await readFile(file, 'utf8') })));
}

test('no colour is written outside tokens.css', async () => {
  const sources = await styledSources();
  assert.ok(sources.length > 0, 'found no stylesheets or components to check');
  const offenders = sources.flatMap(({ file, source }) =>
    colourLiterals(source).map((literal) => `[peakodds.design-tokens] ${relative(SOURCE_ROOT, file)} writes ${literal}`),
  );
  assert.deepEqual(offenders, []);
});

test('no design-system component or stylesheet writes a type size or spacing value of its own', async () => {
  const sources = (await styledSources()).filter(({ file }) =>
    DESIGN_SYSTEM_FOLDERS.some((folder) => relative(SOURCE_ROOT, file).startsWith(`${folder}/`)),
  );
  assert.ok(sources.length > 0, 'found no design-system stylesheets or components to check');
  const offenders = sources.flatMap(({ file, source }) =>
    typeOrSpacingLengths(source).map((declaration) => `[peakodds.design-tokens] ${relative(SOURCE_ROOT, file)} writes ${declaration}`),
  );
  assert.deepEqual(offenders, []);
});

test('a raw type size or spacing length is caught however it is written', () => {
  assert.deepEqual(
    typeOrSpacingLengths(
      [
        '.label { font: 500 11px var(--font-mono); font-size: 0.75rem; line-height: 18px; }',
        '.chip { padding: var(--space-4) 18px 14px; margin-top: 1.5em; gap: 7px; column-gap: 2px; }',
        '.ok { padding: var(--space-2) 0; margin: 0; line-height: 1.6; letter-spacing: 0.1em; width: 52px; }',
        '.ok { gap: var(--space-segment-gap); padding-left: var(--space-4-5); }',
      ].join('\n'),
    ),
    [
      'font: 500 11px',
      'font-size: 0.75rem',
      'line-height: 18px',
      'padding: var(--space-4) 18px',
      'margin-top: 1.5em',
      'gap: 7px',
      'column-gap: 2px',
    ],
  );
});

test('a colour literal is caught however it is written', () => {
  assert.deepEqual(
    colourLiterals(
      [
        '.chip { color: #C44F2A; background: #fff; border-color: #0f0f0e80; }',
        '.shade { box-shadow: 0 1px 0 rgba(15, 15, 14, 0.04); color: rgb(0 0 0); fill: hsl(12 65% 47%); }',
        '<path fill="#E97757" stroke="hsla(0, 0%, 0%, .5)" />',
        '<a href="#main">Skip</a> &#8203; .tag:not([hidden]) { color: var(--color-expired); }',
      ].join('\n'),
    ),
    ['#C44F2A', '#fff', '#0f0f0e80', 'rgba(', 'rgb(', 'hsl(', '#E97757', 'hsla('],
  );
});

test('tokens.css defines every token the site contract names', async () => {
  const tokens = await readFile(TOKENS, 'utf8');
  const declared = new Set([...tokens.matchAll(PROPERTY_DECLARATION)].map((match) => match[1]));
  const contract = [
    '--font-body', '--font-display', '--font-mono', '--tracking-display', '--leading-display', '--tracking-label',
    '--text-label', '--text-sm', '--text-base', '--text-lg', '--text-xl', '--text-2xl',
    '--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--space-6', '--space-section',
    '--radius-sm', '--radius-md', '--radius-card', '--radius-ticket', '--border-width', '--rule-thin', '--rule-thick',
    '--shadow-hard-sm', '--shadow-hard-md', '--shadow-hard-lg', '--shadow-offset-sm', '--shadow-offset-md', '--shadow-offset-lg',
    '--ticket-notch', '--perforation', '--texture-halftone', '--texture-sunburst',
    '--tilt-sticker-xs', '--tilt-sticker-sm', '--tilt-sticker-md', '--tilt-sticker-lg',
    '--max-content', '--gutter', '--tap-target', '--motion-duration', '--motion-ease',
  ];
  const palette = [
    '--color-cream', '--color-paper', '--color-ink', '--color-flare', '--color-lime', '--color-sky', '--color-grape',
    '--color-grey', '--color-yolk', '--sport-other', ...Object.values(SPORT_FILLS),
  ];
  const legacy = [
    '--color-bg', '--color-surface', '--color-surface-2', '--color-text', '--color-text-muted', '--color-border',
    '--color-accent', '--color-contour', '--color-expired', '--color-focus',
  ];
  assert.deepEqual([...contract, ...palette, ...legacy].filter((name) => !declared.has(name)), []);
  assert.match(tokens, /prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{[^}]*--motion-duration: 0ms;[^}]*--motion-ease: linear;/);
});

test('the site is light only, so a dark-mode browser changes no page', async () => {
  const tokens = await readFile(TOKENS, 'utf8');
  assert.match(tokens, /:root\s*\{\s*color-scheme: light;/);
  assert.doesNotMatch(tokens, /prefers-color-scheme|color-scheme:[^;]*dark/);
});
