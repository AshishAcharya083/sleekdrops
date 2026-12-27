/**
 * Citation markers in a body, turned into links into the sources block.
 *
 * The rule that matters most here is the negative one: a marker is only ever
 * linked when the post carries that source. An anchor to a row the page does
 * not render is a dead in-page link, which `scripts/check-anchors.mjs` fails
 * the build over - rightly, because it is a citation that cites nothing.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import rehypeCitations, { linkCitations, sourceAnchorId, splitCitations } from './rehype-citations.mjs';
import type { HastNode } from './rehype-citations.mjs';

const text = (value: string): HastNode => ({ type: 'text', value });

const paragraph = (...children: HastNode[]): HastNode => ({
  type: 'element',
  tagName: 'p',
  properties: {},
  children,
});

const tree = (...children: HastNode[]): HastNode => ({ type: 'root', children });

/** The file object Astro hands a rehype plugin for a content-collection entry. */
const file = (sources: unknown) => ({ data: { astro: { frontmatter: { sources } } } });

test('a marker becomes a superscript link to its row in the sources block', () => {
  const root = tree(paragraph(text('Choice measured 210AW in 2026.[1]')));

  rehypeCitations()(root, file([{ url: 'https://www.choice.com.au/vacuums' }]));

  const [sentence, marker] = root.children![0].children as HastNode[];
  assert.equal(sentence.value, 'Choice measured 210AW in 2026.');
  assert.equal(marker.tagName, 'sup');
  assert.deepEqual(marker.properties, { className: ['citation'] });
  const link = marker.children![0];
  assert.equal(link.properties?.href, `#${sourceAnchorId(1)}`);
  assert.equal(link.properties?.['aria-label'], 'Source 1');
  assert.equal(link.children![0].value, '[1]');
});

test('a marker past the end of the list is left as text, never linked', () => {
  const root = tree(paragraph(text('Owners disagree.[4]')));

  rehypeCitations()(root, file([{ url: 'https://a.example/1' }]));

  assert.deepEqual(root.children![0].children, [text('Owners disagree.[4]')]);
});

test('a post with no sources is left exactly as written', () => {
  const root = tree(paragraph(text('A bracketed aside [1] nobody cited.')));

  rehypeCitations()(root, file(undefined));

  assert.deepEqual(root.children![0].children, [text('A bracketed aside [1] nobody cited.')]);
});

test('code samples and existing links are left alone', () => {
  const code: HastNode = {
    type: 'element',
    tagName: 'code',
    properties: {},
    children: [text('items[1]')],
  };
  const anchor: HastNode = {
    type: 'element',
    tagName: 'a',
    properties: { href: '/go/shark-detect-pro' },
    children: [text('Shark Detect Pro [1]')],
  };
  const root = tree(paragraph(code, anchor));

  linkCitations(root, 3);

  assert.deepEqual(code.children, [text('items[1]')]);
  assert.deepEqual(anchor.children, [text('Shark Detect Pro [1]')]);
});

test('several markers in one sentence each keep their own number', () => {
  const split = splitCitations('Both agree.[1] And the third.[3] End.', 3);

  assert.equal(split?.length, 5);
  assert.deepEqual(
    split?.filter((node) => node.tagName === 'sup').map((node) => node.children![0].properties?.href),
    ['#source-1', '#source-3'],
  );
  assert.equal(split?.at(-1)?.value, ' End.');
});

test('text with nothing to link is returned untouched, not rebuilt', () => {
  assert.equal(splitCitations('No markers here at all.', 4), null);
});

// [repo.mirrored-code]: apps/peakodds/src/lib/markdown.test.ts runs these
// same examples through the PeakOdds copy of the marker grammar, which takes
// every marker out with the space before it. Here a marker for one of the
// post's sources becomes a link. Keep both tables identical: a change to
// either copy's grammar fails until both agree. In the linked column a number
// is a citation link to that source, a string is text, and null means
// untouched.
const CITATION_EXAMPLES: readonly { value: string; sourceCount: number; linked: readonly (string | number)[] | null; stripped: string }[] = [
  { value: 'Both agree.[1] And the third.[3] End.', sourceCount: 3, linked: ['Both agree.', 1, ' And the third.', 3, ' End.'], stripped: 'Both agree. And the third. End.' },
  { value: '[1][2]', sourceCount: 2, linked: [1, 2], stripped: '' },
  { value: 'Owners disagree.[4]', sourceCount: 1, linked: null, stripped: 'Owners disagree.' },
  { value: '[0] is not a source, [12] is.', sourceCount: 12, linked: ['[0] is not a source, ', 12, ' is.'], stripped: ' is not a source, is.' },
  { value: 'Runs per over rose [2].', sourceCount: 2, linked: ['Runs per over rose ', 2, '.'], stripped: 'Runs per over rose.' },
  { value: 'A year [2026] is never a marker.', sourceCount: 999, linked: null, stripped: 'A year [2026] is never a marker.' },
  { value: 'No markers here at all.', sourceCount: 4, linked: null, stripped: 'No markers here at all.' },
];

test('splitCitations links markers on the examples shared with the PeakOdds copy', () => {
  for (const { value, sourceCount, linked } of CITATION_EXAMPLES) {
    const split = splitCitations(value, sourceCount);
    const shape = split?.map((node) => {
      if (node.type === 'text') return node.value;
      const link = node.children?.[0];
      assert.equal(node.tagName, 'sup');
      assert.deepEqual(node.properties, { className: ['citation'] });
      const number = Number(link?.properties?.['data-citation']);
      assert.deepEqual(link?.properties, { href: `#${sourceAnchorId(number)}`, 'aria-label': `Source ${number}`, 'data-citation': String(number) });
      assert.deepEqual(link?.children, [{ type: 'text', value: `[${number}]` }]);
      return number;
    });
    assert.deepEqual(shape ?? null, linked, value);
  }
  assert.equal(sourceAnchorId(3), 'source-3');
});
