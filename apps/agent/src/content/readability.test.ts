import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graphicBlockMarkdown } from './graphics.js';
import { KEY_TAKEAWAYS, opensWithTakeaways, READABILITY_LIMITS, readabilityProblems } from './readability.js';

const plain = { opensWithTakeaways: false };
const kinds = (markdown: string, options = plain) => readabilityProblems(markdown, options).map((p) => p.kind);

const sentence = (n: number) => `Sentence number ${n} says one short plain thing.`;
const paragraph = (sentences: number) =>
  Array.from({ length: sentences }, (_, i) => sentence(i + 1)).join(' ');
const paragraphs = (count: number) => Array.from({ length: count }, () => paragraph(2)).join('\n\n');

const takeaways = (points: string[]) => `## Key takeaways\n\n${points.map((p) => `- ${p}`).join('\n')}`;
const THREE_POINTS = ['Line markets even out a lopsided game.', 'Prices near 1.90 imply about 52.6%.', 'The margin is the gap above 100%.'];

test('short paragraphs broken up by a list or table pass', () => {
  const draft = [
    '## How the line works',
    paragraphs(3),
    '- one\n- two',
    '## The price',
    paragraphs(4),
    '| Price | Chance |\n| --- | --- |\n| 1.90 | 52.6% |',
    paragraph(3),
  ].join('\n\n');
  assert.deepEqual(kinds(draft), []);
});

test('a paragraph over the sentence or word cap is a wall', () => {
  const tooManySentences = paragraph(READABILITY_LIMITS.paragraphSentences + 1);
  const tooManyWords = Array.from({ length: READABILITY_LIMITS.paragraphWords + 1 }, () => 'word').join(' ');
  const problems = readabilityProblems(`## A\n\n${tooManySentences}\n\n${tooManyWords}`, plain);
  assert.deepEqual(problems.map((p) => [p.kind, p.line]), [
    ['long-paragraph', 3],
    ['long-paragraph', 5],
  ]);
  assert.match(problems[0].message, /5 sentences/);
  assert.match(problems[0].fix, /at most 4 sentences and 90 words/);
});

test('sentences at the cap pass, and citation markers and decimals do not split or merge sentences', () => {
  const atCap = 'The price was 1.85 at 18:00 AEST.[1] It moved to 1.90.[2] Both imply about half. That is all.[3]';
  assert.deepEqual(kinds(atCap), []);
  assert.deepEqual(kinds(`${atCap} One more.`), ['long-paragraph']);
});

test('headings do not break a run of paragraphs, a list, table or graphic block does', () => {
  const limit = READABILITY_LIMITS.paragraphsBetweenBreaks;
  const run = Array.from({ length: limit + 1 }, (_, i) => `## Heading ${i}\n\n${paragraph(2)}`).join('\n\n');
  const problems = readabilityProblems(run, plain);
  assert.deepEqual(problems.map((p) => [p.kind, p.line]), [['unbroken-run', 3]]);
  assert.match(problems[0].message, /5 paragraphs in a row/);

  for (const breaker of ['- a\n- b', '1. a\n2. b', '| a | b |\n| --- | --- |', '```graphic\n{"type": "stat"}\n```']) {
    assert.deepEqual(kinds(`${paragraphs(limit)}\n\n${breaker}\n\n${paragraphs(limit)}`), [], breaker);
  }
});

test('a blockquote neither counts toward a run nor breaks one', () => {
  const limit = READABILITY_LIMITS.paragraphsBetweenBreaks;
  assert.deepEqual(kinds(`${paragraphs(limit)}\n\n> A callout.\n\n${paragraph(2)}`), ['unbroken-run']);
});

test('an empty draft has nothing to bounce, unless it owes takeaways', () => {
  assert.deepEqual(kinds(''), []);
  assert.deepEqual(kinds('', { opensWithTakeaways: true }), ['missing-takeaways']);
});

test('a takeaways shape must open with the heading and 3-5 short points', () => {
  const options = { opensWithTakeaways: true };
  assert.deepEqual(kinds(`${takeaways(THREE_POINTS)}\n\n${paragraph(2)}`, options), []);
  assert.deepEqual(kinds(`### Key Takeaways:\n\n${THREE_POINTS.map((p) => `* ${p}`).join('\n')}`, options), []);

  assert.deepEqual(kinds(`${paragraph(2)}\n\n${takeaways(THREE_POINTS)}`, options), ['missing-takeaways'], 'not first');
  assert.deepEqual(kinds(`## Key takeaways\n\n${paragraph(2)}`, options), ['missing-takeaways'], 'no list');
  assert.deepEqual(kinds(takeaways(THREE_POINTS.slice(0, 2)), options), ['takeaways-count']);
  assert.deepEqual(kinds(takeaways([...THREE_POINTS, 'Four.', 'Five.', 'Six.']), options), ['takeaways-count']);

  const longPoint = Array.from({ length: KEY_TAKEAWAYS.pointWords + 1 }, () => 'word').join(' ');
  assert.deepEqual(kinds(takeaways([...THREE_POINTS, longPoint]), options), ['long-takeaway']);
});

test('a takeaways shape may open with the key-takeaways graphic instead, held to the same points', () => {
  const options = (points: string[]) => ({ opensWithTakeaways: true, openingTakeawayPoints: points });
  const drawn = (points: string[]) =>
    `${graphicBlockMarkdown({ type: 'key-takeaways', title: 'Key takeaways', alt: 'The points.', sources: [{ label: 'PunterGang' }], assumptions: [], data: { points } })}\n\n${paragraph(2)}`;
  assert.deepEqual(kinds(drawn(THREE_POINTS), options(THREE_POINTS)), []);
  assert.deepEqual(kinds(drawn(THREE_POINTS.slice(0, 2)), options(THREE_POINTS.slice(0, 2))), ['takeaways-count']);
  const longPoint = Array.from({ length: KEY_TAKEAWAYS.pointWords + 1 }, () => 'word').join(' ');
  assert.deepEqual(kinds(drawn([...THREE_POINTS, longPoint]), options([...THREE_POINTS, longPoint])), ['long-takeaway']);
  assert.deepEqual(kinds(drawn(THREE_POINTS), { opensWithTakeaways: true }), ['missing-takeaways'], 'a block that is no takeaways graphic');
});

test('a list item wrapped over two lines is one point', () => {
  const wrapped = `## Key takeaways\n\n- ${THREE_POINTS[0]}\n  continued here.\n- ${THREE_POINTS[1]}\n\n- ${THREE_POINTS[2]}`;
  assert.deepEqual(kinds(wrapped, { opensWithTakeaways: true }), []);
});

test('only a shape whose first section is the takeaways list asks for it', () => {
  assert.equal(opensWithTakeaways({ sections: [{ kind: KEY_TAKEAWAYS.kind }, { kind: 'body' }] }), true);
  assert.equal(opensWithTakeaways({ sections: [{ kind: 'summary' }, { kind: KEY_TAKEAWAYS.kind }] }), false);
  assert.equal(opensWithTakeaways(null), false);
});

test('FAQ answers under their own questions are not a run, but a long answer is still a wall', () => {
  const faq = Array.from({ length: 6 }, (_, i) => `### Question ${i}?\n\n${paragraph(2)}`).join('\n\n');
  const limit = READABILITY_LIMITS.paragraphsBetweenBreaks;
  assert.deepEqual(kinds(`${paragraphs(limit)}\n\n## FAQ\n\n${faq}`), []);
  assert.deepEqual(kinds(`## FAQ\n\n${faq}\n\n## After the FAQ\n\n${paragraphs(limit + 1)}`), ['unbroken-run']);
  assert.deepEqual(kinds(`## FAQ\n\n### Long?\n\n${paragraph(READABILITY_LIMITS.paragraphSentences + 1)}`), ['long-paragraph']);
});
