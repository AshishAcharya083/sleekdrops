import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citedTextHtml, graphicSourcesHtml, renderBody, renderMarkdown, type BodySegment } from './markdown.ts';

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

test('every citation marker leaves the body with the space before it, in range or not', async () => {
  const html = await renderMarkdown(
    ['Chasing sides scored 4.1 more runs.[2] The toss mattered less [1][3].', '', '- A figure we no longer list [5], then more.', '', '[0] is no source and [999] is none either.'].join('\n'),
  );
  assert.equal(
    html,
    [
      '<p>Chasing sides scored 4.1 more runs. The toss mattered less.</p>',
      '<ul>',
      '<li>A figure we no longer list, then more.</li>',
      '</ul>',
      '<p> is no source and is none either.</p>',
    ].join('\n'),
  );
});

test('a bracketed number in code, keyboard text, sample output or a link, or of four digits, stays as written', async () => {
  const html = await renderMarkdown(
    'See `items[1]`, <kbd>F[2]</kbd>, <samp>out[3]</samp> and [the rule [1]](https://example.com/rule) from [2026].\n\n```\nscores[4] = 9\n```',
  );
  assert.equal(
    html,
    [
      '<p>See <code>items[1]</code>, <kbd>F[2]</kbd>, <samp>out[3]</samp> and <a href="https://example.com/rule">the rule [1]</a> from [2026].</p>',
      '<pre><code>scores[4] = 9',
      '</code></pre>',
    ].join('\n'),
  );
});

test('markers go around emphasis and in table cells as they do in a paragraph', async () => {
  const html = await renderMarkdown(['**Swans by 12** [3], at home.', '', '| Market | Price |', '| --- | --- |', '| Head to head [1] | 1.85 [2] |'].join('\n'));
  assert.match(html, /<p><strong>Swans by 12<\/strong>, at home\.<\/p>/);
  assert.match(html, /<td>Head to head<\/td>/);
  assert.match(html, /<td>1\.85<\/td>/);
});

// [repo.mirrored-code]: apps/sleekdrops/src/lib/rehype-citations.test.ts runs
// these same examples through the SleekDrops copy of the marker grammar, which
// links a marker for one of the post's sources. Here every marker is taken out
// with the space before it. Keep both tables identical: a change to either
// copy's grammar fails until both agree. In the linked column a number is a
// citation link to that source, a string is text, and null means untouched.
const CITATION_EXAMPLES: readonly { value: string; sourceCount: number; linked: readonly (string | number)[] | null; stripped: string }[] = [
  { value: 'Both agree.[1] And the third.[3] End.', sourceCount: 3, linked: ['Both agree.', 1, ' And the third.', 3, ' End.'], stripped: 'Both agree. And the third. End.' },
  { value: '[1][2]', sourceCount: 2, linked: [1, 2], stripped: '' },
  { value: 'Owners disagree.[4]', sourceCount: 1, linked: null, stripped: 'Owners disagree.' },
  { value: '[0] is not a source, [12] is.', sourceCount: 12, linked: ['[0] is not a source, ', 12, ' is.'], stripped: ' is not a source, is.' },
  { value: 'Runs per over rose [2].', sourceCount: 2, linked: ['Runs per over rose ', 2, '.'], stripped: 'Runs per over rose.' },
  { value: 'A year [2026] is never a marker.', sourceCount: 999, linked: null, stripped: 'A year [2026] is never a marker.' },
  { value: 'No markers here at all.', sourceCount: 4, linked: null, stripped: 'No markers here at all.' },
];

test('graphic text loses its markers on the examples shared with the SleekDrops copy', () => {
  for (const { value, stripped } of CITATION_EXAMPLES) assert.equal(citedTextHtml(value), stripped, value);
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
  const segments = await renderBody(markdown, { slug: 'january-window' }, { warn: (message) => warnings.push(message) });
  return { segments, warnings };
}

test('a valid block of every drawn type becomes a graphic segment where it sat in the body', async () => {
  for (const [type, block] of Object.entries(DRAWN_BLOCKS)) {
    const { segments, warnings } = await renderWithWarnings(['Before.[1]', '', graphicFence(block), '', 'After.'].join('\n'));
    assert.deepEqual(warnings, [], type);
    assert.deepEqual(
      segments.map((segment) => (segment.kind === 'html' ? segment.html : segment.graphic.type)),
      [
        '<p>Before.</p>',
        type,
        '<p>After.</p>',
      ],
      type,
    );
  }
});

test('a graphic block reaches its renderer exactly as written, markers and all', async () => {
  const block = { ...DRAWN_BLOCKS['bar-chart'], data: { unit: '%', bars: [{ label: 'Full match [1]', value: 9.1 }, { label: 'Plays 45', value: 4.5 }] } };
  const { segments } = await renderWithWarnings(['Before [1].', '', graphicFence(block)].join('\n'));
  assert.equal(segments[0].kind === 'html' && segments[0].html, '<p>Before.</p>');
  assert.deepEqual(segments[1].kind === 'graphic' && segments[1].graphic.data, block.data);
});

test('a block with bad JSON, a schema failure or an unknown type is left out with one warning each', async () => {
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

  assert.deepEqual(
    segments.map((segment) => (segment.kind === 'html' ? segment.html : segment.graphic.type)),
    ['<p>Intro.</p>\n<p>Middle.</p>', 'progression-chart', '<p>End.</p>'],
  );
  assert.deepEqual(warnings, [
    '[graphics] january-window: left out graphic block 1, which is not valid JSON',
    '[graphics] january-window: left out graphic block 2, which does not fit the comparison schema at data.rows.0.values: Array must contain at least 2 element(s)',
    '[graphics] january-window: left out graphic block 3, which names an unknown type "pie-chart"',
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

test('graphic text is escaped and loses its citation markers as prose does', () => {
  assert.equal(citedTextHtml('Fewer <b>goals</b> & "shots".[2] [9]'), 'Fewer &lt;b&gt;goals&lt;/b&gt; &amp; &quot;shots&quot;.');
});

test('a graphic source links its label to its own address, never with a marker', () => {
  assert.equal(
    graphicSourcesHtml([{ label: 'Opta [2]', url: 'https://theanalyst.com/x' }, { label: 'IFAB <Laws>', url: 'https://www.theifab.com/laws' }, { label: 'PunterGang [1]' }]),
    [
      '<a href="https://theanalyst.com/x" target="_blank" rel="nofollow noopener noreferrer">Opta<span class="visually-hidden"> (opens in a new tab)</span></a>',
      '<a href="https://www.theifab.com/laws" target="_blank" rel="nofollow noopener noreferrer">IFAB &lt;Laws&gt;<span class="visually-hidden"> (opens in a new tab)</span></a>',
      'PunterGang',
    ].join(', '),
  );
});
