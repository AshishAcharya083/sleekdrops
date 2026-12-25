import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markdownBlocks, proseLines } from './markdownText.js';

test('proseLines preserves line numbering across stripped regions', () => {
  const lines = proseLines('one\n```\nrobust\n```\nfour');
  assert.equal(lines.length, 5);
  assert.equal(lines[0], 'one');
  assert.equal(lines[2], '');
  assert.equal(lines[4], 'four');
});

test('markdownBlocks splits a draft into the blocks a reader sees', () => {
  const draft = [
    '## Key takeaways',
    '',
    '- First point',
    '  wrapped onto a second line.',
    '',
    '- Second point',
    'Opening paragraph, first line',
    '',
    'A paragraph',
    'over two lines.',
    '',
    '> A quote',
    '| a | b |',
    '---',
    '```graphic',
    '{"type": "stat"}',
    '```',
  ].join('\n');
  const blocks = markdownBlocks(draft.split('\n'), proseLines(draft));
  assert.deepEqual(
    blocks.map(({ kind, line, text, level, items }) => ({ kind, line, text, level, items })),
    [
      { kind: 'heading', line: 1, text: 'Key takeaways', level: 2, items: [] },
      {
        kind: 'list',
        line: 3,
        text: 'First point wrapped onto a second line. Second point Opening paragraph, first line',
        level: 0,
        items: ['First point wrapped onto a second line.', 'Second point Opening paragraph, first line'],
      },
      { kind: 'paragraph', line: 9, text: 'A paragraph over two lines.', level: 0, items: [] },
      { kind: 'quote', line: 12, text: 'A quote', level: 0, items: [] },
      { kind: 'table', line: 13, text: '| a | b |', level: 0, items: [] },
      { kind: 'rule', line: 14, text: '', level: 0, items: [] },
      { kind: 'fence', line: 15, text: '', level: 0, items: [] },
    ],
  );
});
