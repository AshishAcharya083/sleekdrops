import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, sourceAnchorId, splitCitations } from './markdown.ts';

test('a GitHub-flavoured picks table renders as an HTML table', async () => {
  const html = await renderMarkdown(
    [
      '## Picks',
      '',
      '| Market | Selection | Indicative odds (decimal) | As at |',
      '| --- | --- | --- | --- |',
      '| Head to head | Swans | 1.85 | 16 Jul 2026, 11:00 AEST |',
    ].join('\n'),
  );
  assert.match(html, /<h2[^>]*>Picks<\/h2>/);
  assert.match(html, /<table>/);
  assert.match(html, /<th>Indicative odds \(decimal\)<\/th>/);
  assert.match(html, /<td>1\.85<\/td>/);
});

test('a citation marker for one of the post’s sources links to its row in the sources list', async () => {
  const html = await renderMarkdown('Chasing sides scored 4.1 more runs.[2]', { sourceCount: 3 });
  assert.equal(
    html,
    '<p>Chasing sides scored 4.1 more runs.<sup class="citation"><a href="#source-2" aria-label="Source 2" data-citation="2">[2]</a></sup></p>',
  );
});

test('a marker with no matching source, or in code or a link, stays plain text', async () => {
  const html = await renderMarkdown(
    'A figure we no longer list.[5] See `items[1]` and [the rule [1]](https://example.com/rule).',
    { sourceCount: 2 },
  );
  assert.doesNotMatch(html, /citation/);
  assert.match(html, /no longer list\.\[5\]/);
  assert.match(html, /<code>items\[1\]<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.com\/rule">the rule \[1\]<\/a>/);
});

test('a post with no sources keeps every bracketed number as written', async () => {
  assert.equal(await renderMarkdown('An aside [1] nobody cited.'), '<p>An aside [1] nobody cited.</p>');
});

// [repo.mirrored-code]: apps/sleekdrops/src/lib/rehype-citations.test.ts pins
// the SleekDrops copy of splitCitations to these same examples, so a change to
// either copy fails until both agree. A number is a citation link to that
// source, a string is text, and null means the text is left untouched.
const CITATION_EXAMPLES: readonly [string, number, readonly (string | number)[] | null][] = [
  ['Both agree.[1] And the third.[3] End.', 3, ['Both agree.', 1, ' And the third.', 3, ' End.']],
  ['[1][2]', 2, [1, 2]],
  ['Owners disagree.[4]', 1, null],
  ['[0] is not a source, [12] is.', 12, ['[0] is not a source, ', 12, ' is.']],
  ['A year [2026] is never a marker.', 999, null],
  ['No markers here at all.', 4, null],
];

test('splitCitations matches the SleekDrops copy on the shared examples', () => {
  for (const [value, sourceCount, expected] of CITATION_EXAMPLES) {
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
    assert.deepEqual(shape ?? null, expected, value);
  }
  assert.equal(sourceAnchorId(3), 'source-3');
});
