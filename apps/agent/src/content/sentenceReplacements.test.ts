import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySentenceReplacements,
  CITATION_CHANGED_MESSAGE,
  GO_LINK_CHANGED_MESSAGE,
  LINE_BREAK_ADDED_MESSAGE,
  ORIGINAL_NOT_FOUND_MESSAGE,
} from './sentenceReplacements.js';

const BODY = `## Schedule

The 2027 changes bring more schedule certainty for players.[2] Fields stay at 144.

Compare the line at [the TAB](/go/tab-au) before the cut. That is a lock.`;

test('an accepted replacement changes its sentence and leaves every other byte alone', () => {
  const { text, rejected } = applySentenceReplacements(BODY, [
    {
      original: 'The 2027 changes bring more schedule certainty for players.[2]',
      replacement: 'The 2027 changes give players a clearer schedule.[2]',
    },
  ]);
  assert.deepEqual(rejected, []);
  assert.equal(
    text,
    BODY.replace(
      'The 2027 changes bring more schedule certainty for players.[2]',
      'The 2027 changes give players a clearer schedule.[2]',
    ),
  );
});

test('a replacement that drops or retargets a /go/ link is refused', () => {
  const original = 'Compare the line at [the TAB](/go/tab-au) before the cut.';
  for (const replacement of ['Compare the line before the cut.', 'Compare the line at [the TAB](/go/tab-nz) first.']) {
    const result = applySentenceReplacements(BODY, [{ original, replacement }]);
    assert.equal(result.text, BODY, replacement);
    assert.deepEqual(result.rejected.map((r) => r.reason), [GO_LINK_CHANGED_MESSAGE], replacement);
  }
});

test('a replacement that keeps the /go/ link but rewords its text is accepted', () => {
  const original = 'Compare the line at [the TAB](/go/tab-au) before the cut.';
  const replacement = 'Compare the line at [this price](/go/tab-au) before the cut.';
  const result = applySentenceReplacements(BODY, [{ original, replacement }]);
  assert.deepEqual(result.rejected, []);
  assert.ok(result.text.includes(replacement));
});

test('a replacement that drops a citation marker is refused', () => {
  const original = 'The 2027 changes bring more schedule certainty for players.[2]';
  const result = applySentenceReplacements(BODY, [{ original, replacement: 'Players get a clearer schedule.' }]);
  assert.equal(result.text, BODY);
  assert.deepEqual(result.rejected.map((r) => r.reason), [CITATION_CHANGED_MESSAGE]);
});

test('a sentence the text does not hold verbatim, or an empty one, is refused', () => {
  const result = applySentenceReplacements(BODY, [
    { original: 'The Swans are a lock.', replacement: 'The Swans are the lean.' },
    { original: '', replacement: 'Anything.' },
  ]);
  assert.equal(result.text, BODY);
  assert.deepEqual(result.rejected.map((r) => r.reason), [ORIGINAL_NOT_FOUND_MESSAGE, ORIGINAL_NOT_FOUND_MESSAGE]);
});

test('a replacement that splits its sentence over lines is refused', () => {
  const result = applySentenceReplacements(BODY, [{ original: 'That is a lock.', replacement: 'That is\n\n## the lean.' }]);
  assert.equal(result.text, BODY);
  assert.deepEqual(result.rejected.map((r) => r.reason), [LINE_BREAK_ADDED_MESSAGE]);
});
