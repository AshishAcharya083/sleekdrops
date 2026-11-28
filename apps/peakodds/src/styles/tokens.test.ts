// [peakodds.design-tokens]: colour lives only in styles/tokens.css. Every
// other stylesheet, page, layout and component - inline SVG fill and stroke
// included - styles with the custom properties tokens.css defines, so the
// palette and its contrast guarantees hold on every page in light and dark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const STYLES = dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = dirname(STYLES);
const TOKENS = join(STYLES, 'tokens.css');
const CHECKED_EXTENSIONS = new Set(['.astro', '.css']);

const COLOUR_LITERAL = /(?<![\w&-])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b|\b(?:rgba?|hsla?)\(/gi;
const PROPERTY_DECLARATION = /(--[\w-]+)\s*:/g;
/** A var() with no fallback: an undefined name there silently styles nothing. */
const BARE_VAR = /var\(\s*(--[\w-]+)\s*\)/g;

/** The colour literals in a stylesheet or component, as written. */
function colourLiterals(source: string): string[] {
  return source.match(COLOUR_LITERAL) ?? [];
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

test('every custom property a stylesheet or component reads is one tokens.css or that file defines', async () => {
  const defined = new Set([...(await readFile(TOKENS, 'utf8')).matchAll(PROPERTY_DECLARATION)].map((match) => match[1]));
  const sources = await styledSources();
  const undefinedReads = sources.flatMap(({ file, source }) => {
    const local = new Set([...source.matchAll(PROPERTY_DECLARATION)].map((match) => match[1]));
    return [...source.matchAll(BARE_VAR)]
      .map((match) => match[1])
      .filter((name) => !defined.has(name) && !local.has(name))
      .map((name) => `[peakodds.design-tokens] ${relative(SOURCE_ROOT, file)} reads ${name}, which no token defines`);
  });
  assert.deepEqual(undefinedReads, []);
});

test('tokens.css defines every token the site contract names, in light and dark', async () => {
  const tokens = await readFile(TOKENS, 'utf8');
  const [light, dark] = tokens.split('@media (prefers-color-scheme: dark)');
  const declared = (css: string) => new Set([...css.matchAll(PROPERTY_DECLARATION)].map((match) => match[1]));
  const contract = [
    '--font-body', '--font-display', '--text-sm', '--text-base', '--text-lg', '--text-xl', '--text-2xl',
    '--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--space-6',
    '--radius-sm', '--radius-md', '--border-width', '--motion-duration', '--motion-ease',
  ];
  const colours = [
    '--color-bg', '--color-surface', '--color-surface-2', '--color-text', '--color-text-muted', '--color-border',
    '--color-accent', '--color-contour',
  ];
  const missing = [...contract, ...colours, '--color-expired', '--color-focus'].filter((name) => !declared(light).has(name));
  const missingDark = colours.filter((name) => !declared(dark).has(name));
  assert.deepEqual({ missing, missingDark }, { missing: [], missingDark: [] });
  assert.match(tokens, /prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{[^}]*--motion-duration: 0ms;[^}]*--motion-ease: linear;/);
});
