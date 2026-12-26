// The edits the approver may make to a page nobody reads after it: words may
// only come out, one line at a time, and everything else stays as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ApprovalField } from '../pipeline/types.js';
import { applyCuts, EDIT_REFUSED, type EditableText } from './cuts.js';
import { graphicBlockMarkdown } from './graphics.js';

const FILLER = Array.from(
  { length: 12 },
  (_, i) => `Paragraph ${i + 1} says a few plain things about keeping drinks cold on a hot day at the beach.`,
).join('\n\n');

const BODY = `The [Bunnings holder](/go/bunnings-holder) keeps a can cold for 40 minutes.[1] It costs $24.95.[2] Buy two.

## What it costs

- **Bunnings:** $24.95 for one.[2]
- **Kmart:** $9 for one.[3]

| Holder | Price | Cold for |
| --- | --- | --- |
| Bunnings | $24.95 | 40 minutes |
| Kmart | $9 | 25 minutes |

## Notes

${FILLER}

## Who it suits

It suits a day at the beach.`;

const PAGE: EditableText = {
  title: 'Best Stubby Holders: What $50 Buys',
  dek: 'Two holders under $50, and the one that keeps a can cold longest.',
  body: BODY,
};

const edit = (before: string, after = '', field: ApprovalField = 'body') => ({ field, before, after });

/** The page after one edit that has to land. */
function edited(before: string, after = '', field: ApprovalField = 'body', page = PAGE): string {
  const result = applyCuts(page, [edit(before, after, field)]);
  assert.deepEqual(result.refused, []);
  assert.equal(result.applied.length, 1);
  return result.page[field];
}

/** Why one edit was refused, having changed nothing. */
function refusal(before: string, after = '', field: ApprovalField = 'body', page = PAGE): string {
  const result = applyCuts(page, [edit(before, after, field)]);
  assert.deepEqual(result.page, page);
  assert.equal(result.refused.length, 1);
  return result.refused[0].reason;
}

test('a cut sentence goes with its citation marker, and every other byte stays', () => {
  assert.equal(edited('It costs $24.95.'), BODY.replace(' It costs $24.95.[2]', ''));
  assert.equal(edited('It costs $24.95.[2] '), BODY.replace(' It costs $24.95.[2]', ''));
});

test('a sentence can be said shorter, without the part that is wrong', () => {
  assert.equal(edited('It costs $24.95.[2] Buy two.', 'Buy two.'), BODY.replace('It costs $24.95.[2] Buy two.', 'Buy two.'));
  // More words, but shorter ones, bring nothing in.
  assert.equal(edited('It suits a day at the beach.', 'It is for a day at a beach.').split('\n').at(-1), 'It is for a day at a beach.');
});

test('a list item or a table row quoted whole is removed with its line', () => {
  assert.equal(edited('- **Kmart:** $9 for one.[3]'), BODY.replace('\n- **Kmart:** $9 for one.[3]', ''));
  assert.equal(edited('| Kmart | $9 | 25 minutes |'), BODY.replace('\n| Kmart | $9 | 25 minutes |', ''));
});

test('a paragraph cut to nothing leaves no hole behind', () => {
  const body = `One.\n\nTwo is wrong.\n\n${FILLER}`;
  assert.equal(edited('Two is wrong.', '', 'body', { ...PAGE, body }), `One.\n\n${FILLER}`);
});

test('the title and the dek can be reworded but not emptied', () => {
  assert.equal(edited(': What $50 Buys', '', 'title'), 'Best Stubby Holders');
  assert.equal(edited('Two holders under $50, and the one', 'The holder', 'dek'), 'The holder that keeps a can cold longest.');
  assert.equal(refusal(PAGE.dek, '', 'dek'), EDIT_REFUSED.emptyHeadline);
});

test('nothing new comes in with an edit', () => {
  assert.equal(refusal('It costs $24.95.', 'It costs $27.95.'), EDIT_REFUSED.figure);
  assert.equal(refusal('It costs $24.95.[2]', 'It costs $24.95.[4]'), EDIT_REFUSED.marker);
  assert.equal(refusal('Buy two.', 'Try Woolworths.'), EDIT_REFUSED.name);
  assert.equal(refusal('It costs $24.95.', 'Get the IP67.'), EDIT_REFUSED.name);
  assert.equal(refusal('Buy two.', 'Buy [two](/go/other-holder).'), EDIT_REFUSED.link);
  assert.equal(refusal('Buy two.', 'Buy two\nof them.'), EDIT_REFUSED.lineBreak);
  assert.equal(refusal('Buy two.', 'Buy two for the beach.'), EDIT_REFUSED.longer);
});

test('the words to change have to be there once, on one line', () => {
  assert.equal(refusal('It costs $24.96.'), EDIT_REFUSED.notFound);
  assert.equal(refusal('$24.95'), EDIT_REFUSED.repeated);
  assert.equal(refusal('Buy two.\n\n## What it costs'), EDIT_REFUSED.notFound);
  assert.equal(refusal('  '), EDIT_REFUSED.notFound);
});

test('the structure of the page survives', () => {
  assert.equal(refusal('| Bunnings | $24.95 | 40 minutes |', '| Bunnings | 40 minutes |'), EDIT_REFUSED.markup);
  assert.equal(refusal('- **Kmart:**', '**Kmart:**'), EDIT_REFUSED.markup);
  assert.equal(refusal('**Kmart:** $9', '**Kmart: $9'), EDIT_REFUSED.markup);
  assert.equal(refusal('It suits a day at the beach.'), EDIT_REFUSED.emptyHeading);
  assert.equal(refusal('## Who it suits'), EDIT_REFUSED.emptyHeading);
  assert.equal(refusal('The [Bunnings holder](/go/bunnings-holder) keeps a can cold for 40 minutes.[1] '), EDIT_REFUSED.lastLink);
  const oneRow = { ...PAGE, body: BODY.replace('| Kmart | $9 | 25 minutes |\n', '') };
  assert.equal(refusal('| Bunnings | $24.95 | 40 minutes |', '', 'body', oneRow), EDIT_REFUSED.emptyTable);
});

test('a graphic is never edited', () => {
  const graphic = graphicBlockMarkdown({ type: 'stat-tiles', title: 'Cold for 40 minutes', data: { tiles: [] } });
  const page = { ...PAGE, body: `${graphic}\n\nCold for an hour.\n\n${FILLER}` };
  assert.equal(refusal('Cold for 40 minutes', '', 'body', page), EDIT_REFUSED.notFound);
  assert.equal(edited('Cold for an hour.', '', 'body', page), `${graphic}\n\n${FILLER}`);
});

test('the edits of every round together keep nine tenths of the article', () => {
  const paragraphs = FILLER.split('\n\n');
  const page = { ...PAGE, body: FILLER };
  const [first, second] = paragraphs;
  const one = applyCuts(page, [edit(first)]);
  assert.equal(one.applied.length, 1);
  // Nothing says a second round starts from a fresh allowance.
  const two = applyCuts(one.page, [edit(second)], page.body);
  assert.deepEqual(two.refused, [{ ...edit(second), reason: EDIT_REFUSED.tooMuch }]);
});

test('edits land in order, each on what the one before left, and a refused one stops nothing', () => {
  const { page, applied, refused } = applyCuts(PAGE, [
    edit('It costs $24.95.'),
    edit('It costs $24.95.'),
    edit('**Bunnings:** $24.95 for one.[2]', '**Bunnings:** one.'),
  ]);
  assert.equal(applied.length, 2);
  assert.deepEqual(refused.map(({ reason }) => reason), [EDIT_REFUSED.notFound]);
  assert.ok(page.body.includes('- **Bunnings:** one.\n'));
});
