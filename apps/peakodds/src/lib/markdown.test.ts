import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citedTextHtml, graphicSourcesHtml, renderBody, renderMarkdown, sourceAnchorId, splitCitations, type BodySegment } from './markdown.ts';
import type { PostSource } from './posts.ts';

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

// ------------------------------------------------------------ graphic blocks

const frame = { title: 'A title', alt: 'What it shows', sources: [{ label: 'Opta', url: 'https://theanalyst.com/x' }], assumptions: [] };

/** One valid block of every type PunterGang draws. */
const DRAWN_BLOCKS: Record<string, unknown> = {
  'key-takeaways': { ...frame, type: 'key-takeaways', data: { points: ['One signing moves a total little.', 'Wait several matches.'] } },
  'stat-tiles': { ...frame, type: 'stat-tiles', data: { tiles: [{ label: 'minutes a side has', value: 990, note: '11 x 90' }] } },
  'bar-chart': { ...frame, type: 'bar-chart', data: { unit: '%', bars: [{ label: 'Full match', value: 9.1 }, { label: 'Plays 45', value: 4.5 }] } },
  comparison: { ...frame, type: 'comparison', data: { columns: ['Incumbent', 'Signing'], rows: [{ label: 'xG per 90', values: ['0.35', '0.45'] }] } },
  steps: { ...frame, type: 'steps', data: { steps: [{ label: 'Find the baseline' }, { label: 'Scale by minutes', detail: 'Multiply.' }] } },
  'worked-example': {
    ...frame,
    type: 'worked-example',
    assumptions: ['He adds 0.10 xG per 90.'],
    data: { lines: [{ label: 'Share of 90', working: '70 / 90 = 0.78' }], result: 'About +0.08 goals a match' },
  },
  callout: { ...frame, type: 'callout', data: { tone: 'warning', text: 'Minutes are not fixed.' } },
  'implied-chance-bar': {
    ...frame,
    type: 'implied-chance-bar',
    data: { seenAt: '2026-12-19T09:00:00+11:00', timeZone: 'Australia/Sydney', selections: [{ label: 'Over 1.5', decimalOdds: 2.1 }] },
  },
};

const fenced = (body: string): string => ['```graphic', body, '```'].join('\n');
const graphicFence = (block: unknown): string => fenced(JSON.stringify(block));

async function renderWithWarnings(markdown: string): Promise<{ segments: readonly BodySegment[]; warnings: string[] }> {
  const warnings: string[] = [];
  const segments = await renderBody(markdown, { slug: 'january-window', sourceCount: 1 }, { warn: (message) => warnings.push(message) });
  return { segments, warnings };
}

test('a valid block of every drawn type becomes a graphic segment where it sat in the body', async () => {
  for (const [type, block] of Object.entries(DRAWN_BLOCKS)) {
    const { segments, warnings } = await renderWithWarnings(['Before.[1]', '', graphicFence(block), '', 'After.'].join('\n'));
    assert.deepEqual(warnings, [], type);
    assert.deepEqual(
      segments.map((segment) => (segment.kind === 'html' ? segment.html : segment.graphic.type)),
      [
        '<p>Before.<sup class="citation"><a href="#source-1" aria-label="Source 1" data-citation="1">[1]</a></sup></p>',
        type,
        '<p>After.</p>',
      ],
      type,
    );
  }
});

test('a block with bad JSON, a schema failure, an unknown type or a type not drawn yet is left out with one warning each', async () => {
  const progression = {
    ...frame,
    type: 'progression-chart',
    data: { sport: 'Cricket', kind: 'worm', periodLabel: 'Over', series: [{ label: 'Home', values: [4, 9, 2] }] },
  };
  const markdown = [
    'Intro.',
    fenced('{"type": "callout",'),
    graphicFence({ ...DRAWN_BLOCKS.comparison, data: { columns: ['A', 'B'], rows: [{ label: 'Goals', values: ['1'] }] } }),
    'Middle.',
    graphicFence({ ...frame, type: 'pie-chart', data: {} }),
    graphicFence(progression),
    'End.',
  ].join('\n\n');
  const { segments, warnings } = await renderWithWarnings(markdown);

  assert.deepEqual(segments, [{ kind: 'html', html: '<p>Intro.</p>\n<p>Middle.</p>\n<p>End.</p>' }]);
  assert.deepEqual(warnings, [
    '[graphics] january-window: left out graphic block 1, which is not valid JSON',
    '[graphics] january-window: left out graphic block 2, which does not fit the comparison schema at data.rows.0.values: Array must contain at least 2 element(s)',
    '[graphics] january-window: left out graphic block 3, which names an unknown type "pie-chart"',
    '[graphics] january-window: left out graphic block 4, which is a progression-chart, which PunterGang does not draw yet',
  ]);
});

test('a graphic block inside a list is left out rather than drawn mid-list or shown as code', async () => {
  const { segments, warnings } = await renderWithWarnings(['- First', '', '  ' + graphicFence(DRAWN_BLOCKS.callout).replaceAll('\n', '\n  ')].join('\n'));
  assert.equal(segments.length, 1);
  assert.doesNotMatch(segments[0].kind === 'html' ? segments[0].html : '', /<pre|<code|graphic/);
  assert.deepEqual(warnings, ['[graphics] january-window: left out graphic block 1, which sits inside a list or quote instead of on its own']);
});

test('renderMarkdown strips every graphic block, valid or not, and never shows one as code', async () => {
  const html = await renderMarkdown(['Text.', graphicFence(DRAWN_BLOCKS.callout), fenced('not json'), 'More.'].join('\n\n'));
  assert.equal(html, '<p>Text.</p>\n<p>More.</p>');
});

test('graphic text is escaped and its citation markers link as they do in prose', () => {
  assert.equal(
    citedTextHtml('Fewer <b>goals</b> & "shots".[2] [9]', 2),
    'Fewer &lt;b&gt;goals&lt;/b&gt; &amp; &quot;shots&quot;.<sup class="citation"><a href="#source-2" aria-label="Source 2" data-citation="2">[2]</a></sup> [9]',
  );
  assert.equal(citedTextHtml('No sources [1]', 0), 'No sources [1]');
});

test('a graphic source cites the post source with its address, or links its own address when the post does not list it', () => {
  const postSources: PostSource[] = [
    { url: 'https://www.premierleague.com/transfers', publisher: 'Premier League', date: null },
    { url: 'https://theanalyst.com/x', publisher: 'Opta Analyst', date: '2026-12' },
  ];
  assert.equal(
    graphicSourcesHtml(
      [
        { label: 'Opta', url: 'https://theanalyst.com/x' },
        { label: 'IFAB <Laws>', url: 'https://www.theifab.com/laws' },
        { label: 'PunterGang' },
      ],
      postSources,
    ),
    [
      'Opta<sup class="citation"><a href="#source-2" aria-label="Source 2" data-citation="2">[2]</a></sup>',
      '<a href="https://www.theifab.com/laws" target="_blank" rel="nofollow noopener noreferrer">IFAB &lt;Laws&gt;<span class="visually-hidden"> (opens in a new tab)</span></a>',
      'PunterGang',
    ].join(', '),
  );
});
