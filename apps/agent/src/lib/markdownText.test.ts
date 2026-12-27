import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markdownBlocks, proseLines, withoutLinkAddresses } from './markdownText.js';

test('proseLines preserves line numbering across stripped regions', () => {
  const lines = proseLines('one\n```\nrobust\n```\nfour');
  assert.equal(lines.length, 5);
  assert.equal(lines[0], 'one');
  assert.equal(lines[2], '');
  assert.equal(lines[4], 'four');
});

test('only the rule under a table head is dropped as one', () => {
  for (const rule of ['|---|---|', '| :--- | ---: |', ' --- | --- ', '---|']) assert.deepEqual(proseLines(`| a | b |\n${rule}`), ['| a | b |', ''], rule);
  for (const prose of ['- - -', '|---|x|', 'a | b', '| ']) assert.deepEqual(proseLines(prose), [prose], prose);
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

test('withoutLinkAddresses keeps what a link says and drops where it goes', () => {
  for (const [markdown, text] of [
    ['[WH-1000XM6](https://sony.com/xm6 "Sony") lasts 30 hours.', 'WH-1000XM6 lasts 30 hours.'],
    ['See [Automation](https://en.wikipedia.org/wiki/Automation_(disambiguation)).', 'See Automation.'],
    ['Sale![Sony WH-1000XM6 $549](https://shop.example/1)', 'Sale!Sony WH-1000XM6 $549'],
    ['[![Front view](https://cdn.example/a.jpg)](https://shop.example/a) In stock', '!Front view In stock'],
    ['30 hours.[\\[1\\]](https://en.wikipedia.org/wiki/XM6#cite_note-1)', '30 hours.\\[1\\]'],
    ['[Sony XM5 [Renewed]](https://shop.example/2) in stock', 'Sony XM5 [Renewed] in stock'],
    ['Scores [1] and [2] (with an aside) stay.', 'Scores [1] and [2] (with an aside) stay.'],
  ]) {
    assert.equal(withoutLinkAddresses(markdown), text);
  }
});

test('withoutLinkAddresses is quick on brackets that open no link', () => {
  const started = performance.now();
  for (const text of ['\\[', '[', '[]', '[a](', '[\\[']) withoutLinkAddresses(text.repeat(60_000 / text.length));
  assert.ok(performance.now() - started < 1_000);
});
