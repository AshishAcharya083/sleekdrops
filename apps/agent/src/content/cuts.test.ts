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
  assert.equal(edited('Buy two.'), BODY.replace(' Buy two.', ''));
  const page = { ...PAGE, body: `Save $$ on ice. Buy two.\n\n${FILLER}` };
  assert.equal(edited('Buy two.', '', 'body', page), page.body.replace(' Buy two.', ''));
});

test('a sentence quoted without its stop goes with it, and leaves no line of nothing but a stop and a marker', () => {
  assert.equal(edited('It costs $24.95'), BODY.replace(' It costs $24.95.[2]', ''));
  assert.equal(edited('**Kmart:** $9 for one'), BODY.replace('\n- **Kmart:** $9 for one.[3]', ''));
  const inside = { ...PAGE, body: BODY.replace('It costs $24.95.[2]', 'It costs $24.95[2].') };
  assert.equal(edited('It costs $24.95', '', 'body', inside), BODY.replace(' It costs $24.95.[2]', ''));
  const numbered = { ...PAGE, body: `1. Buy one.[1]\n2. Buy two.[2]\n\n${FILLER}` };
  assert.equal(edited('Buy two', '', 'body', numbered), `1. Buy one.[1]\n\n${FILLER}`);
  const alone = { ...PAGE, body: `${FILLER}\n\n## What it pays\n\nIt pays $9.[1]` };
  assert.equal(refusal('It pays $9', '', 'body', alone), EDIT_REFUSED.emptyHeading);
  // Inside a sentence the stop is the sentence's own.
  assert.equal(edited(' for 40 minutes'), BODY.replace(' for 40 minutes', ''));

  assert.equal(edited(' It costs $24.95'), BODY.replace(' It costs $24.95.[2]', ''));
  assert.equal(edited('$9 for one'), BODY.replace(' $9 for one.[3]', ''));
  const more = 'She said “buy two.” Kmart sells one.[1] iPhone cases cost $9.[2] eufy has none.[3] Big W has two [4].';
  const page = { ...PAGE, body: `${more}\n\n- up to 40 minutes.[1]\n- longer in shade.[3]\n\n| Kmart | sold out.[2] |\n\n${FILLER}` };
  const without = (before: string, gone: string) => assert.equal(edited(before, '', 'body', page), page.body.replace(gone, ''));
  without('Kmart sells one', ' Kmart sells one.[1]');
  without('iPhone cases cost $9', ' iPhone cases cost $9.[2]');
  without('eufy has none', ' eufy has none.[3]');
  without('Big W has two', ' Big W has two [4].');
  without('up to 40 minutes', '- up to 40 minutes.[1]\n');
  without('sold out', 'sold out.[2] ');
});

test('words that stay keep their stop and their citation, close up', () => {
  const line =
    'The season opens in Hawaii on 7 January.[1] It starts at 7 p.m. AEDT on Monday.[2] Kmart Ltd. in Perth, near home, sells one.[3] A can holds just .5 litres.';
  const page = { ...PAGE, body: `${line}\n\n${FILLER}` };
  const becomes = (before: string, was: string, is: string) =>
    assert.equal(edited(before, '', 'body', page), page.body.replace(was, is), before);
  becomes('on 7 January', ' on 7 January', '');
  becomes(' on 7 January', ' on 7 January', '');
  becomes('AEDT on Monday', ' AEDT on Monday.', '');
  becomes('in Perth', ' in Perth', '');
  becomes('just', ' just', '');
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

test('the last line of the page can go, and nothing is left where it stood', () => {
  const alone = { ...PAGE, body: `${FILLER}\n\nBuy two at the end.` };
  assert.equal(edited('Buy two at the end.', '', 'body', alone).trimEnd(), FILLER);
  const listed = { ...PAGE, body: `${FILLER}\n\n- One.\n- Buy two at the end.` };
  assert.equal(edited('- Buy two at the end.', '', 'body', listed), `${FILLER}\n\n- One.`);
});

test('a line that stands on the page twice is told apart by what else is quoted, and only one goes', () => {
  const page = { ...PAGE, body: `- Keep it cool.\n- Keep it dry.\n\n${FILLER}\n\n- Keep it cool.\n- Keep it flat.` };
  assert.equal(refusal('- Keep it cool.', '', 'body', page), EDIT_REFUSED.repeated);
  assert.equal(edited('- Keep it dry.', '', 'body', page), page.body.replace('\n- Keep it dry.', ''));
});

test('a paragraph cut to nothing leaves no hole behind', () => {
  const body = `One.\n\nTwo is wrong.\n\n${FILLER}`;
  assert.equal(edited('Two is wrong.', '', 'body', { ...PAGE, body }), `One.\n\n${FILLER}`);
});

test('the title and the dek can be reworded but not emptied', () => {
  assert.equal(edited(': What $50 Buys', '', 'title'), 'Best Stubby Holders');
  assert.equal(edited('Two holders under $50, and the one', 'The holder', 'dek'), 'The holder that keeps a can cold longest.');
  assert.equal(refusal(PAGE.dek, '', 'dek'), EDIT_REFUSED.emptyHeadline);
  assert.equal(refusal('cold ', '', 'title', { ...PAGE, title: 'A cold can is a cold drink' }), EDIT_REFUSED.repeated);
  assert.equal(refusal(':', '', 'title'), EDIT_REFUSED.notFound, 'a stop alone is no words');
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

test('a capital is no name on a word the page also uses without one, or that opens a plain sentence', () => {
  const page = { ...PAGE, body: `Woolworths sells it, and Prime members pay less. Everyone else can buy two.\n\n${FILLER}` };
  const edited_ = (before: string, after: string) => edited(before, after, 'body', page).split('\n')[0];
  assert.equal(edited_('Everyone else can buy two.', 'Drinks stay cold.'), 'Woolworths sells it, and Prime members pay less. Drinks stay cold.');
  assert.equal(edited_('Everyone else can buy two.', 'We say buy two.'), 'Woolworths sells it, and Prime members pay less. We say buy two.');
  assert.equal(edited_('Everyone else can buy two.', 'What else is there?'), 'Woolworths sells it, and Prime members pay less. What else is there?');
  // Elsewhere on the page it is a name, and only a name.
  assert.equal(refusal('Everyone else can buy two.', 'Prime buyers get two.', 'body', page), EDIT_REFUSED.name);
  assert.equal(refusal('Everyone else can buy two.', 'Buy at Woolworths.', 'body', page), EDIT_REFUSED.name);
});

test('an amount cannot be swapped for another, however it is written', () => {
  const refusedIn = (line: string, before: string, after: string): string =>
    refusal(before, after, 'body', { ...PAGE, body: `${line}\n\n${FILLER}` });
  assert.equal(refusedIn('It takes two hours to chill.', 'two hours', 'six hours'), EDIT_REFUSED.amount);
  assert.equal(refusedIn('The store opens at 7 pm on Monday.', '7 pm', '7 am'), EDIT_REFUSED.amount);
  assert.equal(refusedIn('The store opens at 7pm on Monday.', '7pm', '7am'), EDIT_REFUSED.figure);
  assert.equal(refusedIn('They sold 450 million of them.', '450 million', '450 billion'), EDIT_REFUSED.amount);
  // The number in a citation marker is not a figure of the sentence.
  assert.equal(refusedIn('It keeps a can cold for days.[7]', 'for days.[7]', '7 days.[7]'), EDIT_REFUSED.figure);
});

test('a sentence cannot be turned round by dropping its "not"', () => {
  for (const [line, before, after] of [
    ['The holder is not safe in a dishwasher.', 'is not safe', 'is safe'],
    ["The holder isn't safe in a dishwasher.", "isn't safe", 'is safe'],
    ['The holder isn’t safe in a dishwasher.', 'isn’t safe', 'is safe'],
    ["The holder won't leak in a bag.", "won't leak", 'will leak'],
    ['The holder never leaks in a bag.', 'never leaks', 'leaks'],
    ['The holder is neither cheap nor light.', 'neither cheap nor light', 'cheap, light'],
    ['The holder cannot go in a dishwasher.', 'cannot go', 'can go'],
    ['The holder is not safe in a dishwasher.', 'not ', ''],
    ['The deposit is non-refundable in a sale.', 'is non-refundable', 'is refundable'],
    ['The mat is non-slip in the rain.', 'non-', ''],
  ]) {
    const page = { ...PAGE, body: `${line}\n\n${FILLER}` };
    assert.equal(refusal(before, after, 'body', page), EDIT_REFUSED.negation, `${before} -> ${after}`);
    // The sentence can still go, and so can the part around the "not".
    assert.equal(edited(line, '', 'body', page), FILLER);
  }
});

test('a sentence cannot be turned round by adding a "not" either, or a word that says one', () => {
  const page = { ...PAGE, body: `The holder is safe in a dishwasher, and everybody who tried it says so.\n\n${FILLER}` };
  const whole = 'is safe in a dishwasher, and everybody who tried it says so.';
  for (const after of ['is not safe in a dishwasher.', "isn't safe in a dishwasher.", 'is safe, and nobody says so.', 'is safe, and none says so.', 'is safe without a dishwasher.']) {
    assert.equal(refusal(whole, after, 'body', page), EDIT_REFUSED.negated, after);
  }
  const denied = { ...PAGE, body: `Nobody has tested it without a lid, and nothing says it is safe.\n\n${FILLER}` };
  assert.match(edited('Nobody has tested it without a lid, and nothing says it is safe.', 'It is not tested.', 'body', denied), /^It is not tested\./);
  assert.equal(refusal('without a lid', 'with a lid', 'body', denied), EDIT_REFUSED.negation);
  assert.equal(refusal('nothing says', 'says', 'body', denied), EDIT_REFUSED.negation);
});

test('no address comes in, whatever it looks like', () => {
  for (const after of ['See www.evil.example', 'Mail a@evil.example', '<script src="//evil.example/a">', '<a href="//evil.example">it</a>', 'See evil.example/a']) {
    assert.equal(refusal('The [Bunnings holder](/go/bunnings-holder) keeps a can cold for 40 minutes.', after), EDIT_REFUSED.link, after);
  }
  const page = { ...PAGE, body: `Post it, or go to bunnings.example/returns in the end.\n\n${FILLER}` };
  assert.match(edited('or go to bunnings.example/returns in the end', 'at bunnings.example/returns', 'body', page), /^Post it, at bunnings\.example/);
});

test('a link keeps its words as well as its address, and is never left half cut', () => {
  const link = '[Bunnings holder](/go/bunnings-holder)';
  assert.equal(refusal(link, '[holder](/go/bunnings-holder)'), EDIT_REFUSED.link);
  assert.equal(refusal('Bunnings holder', 'holder'), EDIT_REFUSED.link);
  assert.equal(edited(`The ${link} keeps`, `${link} keeps`).split('\n')[0], BODY.split('\n')[0].replace('The ', ''));

  // Linked once more, so that no cut here is the one that takes its only link.
  const page = { ...PAGE, body: `${BODY}\n\nThe ${link} (the green one) is the pick.` };
  const line = `The ${link} (the green one)`;
  for (const [before, after] of [[line, `The [Bunnings holder] (the green one)`], [line, 'The Bunnings holder](/go/bunnings-holder)'], [line, `The ${link} (the green one`]]) {
    assert.equal(refusal(before, after, 'body', page), EDIT_REFUSED.markup, after);
  }
  assert.match(edited(line, `The ${link}`, 'body', page), /holder\) is the pick\.$/);
});

test('one of two citation markers side by side can go', () => {
  const page = { ...PAGE, body: `Both say it lasts.[1][3] Buy one.\n\n${FILLER}` };
  assert.match(edited('lasts.[1][3]', 'lasts.[1]', 'body', page), /^Both say it lasts\.\[1\] Buy one\./);
  assert.match(edited('lasts.[1][3]', 'lasts.[3]', 'body', page), /^Both say it lasts\.\[3\] Buy one\./);
  assert.equal(refusal('lasts.[1][3]', 'lasts.[1][2]', 'body', page), EDIT_REFUSED.marker);
});

test('the words to change have to be there once, on one line', () => {
  assert.equal(refusal('It costs $24.96.'), EDIT_REFUSED.notFound);
  assert.equal(refusal('$24.95'), EDIT_REFUSED.repeated);
  assert.equal(refusal('Buy two.\n\n## What it costs'), EDIT_REFUSED.notFound);
  assert.equal(refusal('  '), EDIT_REFUSED.notFound);
});

test('no edit starts or ends inside a word or a figure, which would leave another one', () => {
  const page = { ...PAGE, body: `The jersey costs $1,250.95 from 7:30pm on site.com.\n\n${FILLER}` };
  for (const before of ['$1,', 'The jersey costs $1,250', '95 from', '30pm on', 'jer', 'sey costs', 'on site']) {
    assert.equal(refusal(before, '', 'body', page), EDIT_REFUSED.inside, before);
  }
  assert.equal(refusal('$1,', '$', 'body', page), EDIT_REFUSED.inside);
  assert.equal(refusal('What $5', '', 'title'), EDIT_REFUSED.inside);
  assert.match(edited('$1,250.95 from ', '', 'body', page), /^The jersey costs 7:30pm on site\.com\.$/m);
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
  assert.equal(refusal('| Holder | Price | Cold for |'), EDIT_REFUSED.emptyTable, 'a table keeps its header');
});

test('a graphic is never edited', () => {
  const graphic = graphicBlockMarkdown({ type: 'stat-tiles', title: 'Cold for 40 minutes', data: { tiles: [] } });
  const page = { ...PAGE, body: `${graphic}\n\nCold for an hour.\n\n${FILLER}` };
  assert.equal(refusal('Cold for 40 minutes', '', 'body', page), EDIT_REFUSED.notFound);
  assert.equal(edited('Cold for an hour.', '', 'body', page), `${graphic}\n\n${FILLER}`);
});

test('the edits of every round together share one allowance', () => {
  const paragraphs = FILLER.split('\n\n');
  const page = { ...PAGE, body: FILLER };
  const [first, second] = paragraphs;
  const one = applyCuts(page, [edit(first)]);
  assert.equal(one.applied.length, 1);
  // Nothing says a second round starts from a fresh allowance.
  const two = applyCuts(one.page, [edit(second)], page.body);
  assert.deepEqual(two.refused, [{ ...edit(second), reason: EDIT_REFUSED.tooMuch }]);
});

test('an edit listed twice, or a cut of what an earlier one took out, is made once and not refused', () => {
  const sentence = edit('It costs $24.95.[2]');
  for (const again of [sentence, edit('costs $24.95')]) {
    const { page, applied, refused } = applyCuts(PAGE, [sentence, again]);
    assert.deepEqual([applied, refused], [[sentence], []]);
    assert.equal(page.body, BODY.replace(' It costs $24.95.[2]', ''));
  }

  // The first took the stop and the marker along.
  const bare = applyCuts(PAGE, [edit('It costs $24.95'), sentence]);
  assert.deepEqual([bare.applied.length, bare.refused], [1, []]);

  // Whatever else on the page starts with the same words.
  const page = { ...PAGE, body: `${BODY}\n\nIt costs $24.95 at Kmart as well.` };
  for (const again of [sentence, edit('It costs $24.95.'), edit('It costs $24.95')]) {
    assert.deepEqual(applyCuts(page, [sentence, again]).refused, []);
    assert.match(applyCuts(page, [sentence, again]).page.body, /It costs \$24\.95 at Kmart as well\.$/);
  }
  assert.deepEqual(applyCuts(page, [edit('It costs $24.95.'), sentence]).refused, []);
  assert.equal(applyCuts(page, [edit('It costs $24.95 at Kmart as well.'), sentence]).applied.length, 2);

  // The same words in another part of the page are another cut.
  const both = applyCuts({ ...PAGE, dek: 'Buy two. Keep one cold.' }, [edit('Buy two.', '', 'dek'), edit('Buy two.')]);
  assert.equal(both.applied.length, 2);

  const shorter = edit('It costs $24.95.[2] Buy two.', 'It costs $24.95.[2]');
  for (const again of [shorter, edit('Buy two.')]) {
    const { applied, refused } = applyCuts(PAGE, [shorter, again]);
    assert.deepEqual([applied, refused], [[shorter], []]);
  }

  // A marker on its own has no words an earlier cut could have taken out.
  assert.equal(applyCuts(PAGE, [edit('Buy two.'), edit('[1]')]).applied.length, 2);

  // Words an earlier edit was about and kept are still to be cut.
  const kept = applyCuts(PAGE, [edit('It costs $24.95.[2] Buy two.', 'It costs $24.95.'), edit('It costs $24.95.')]);
  assert.deepEqual([kept.applied.length, kept.refused], [2, []]);
  assert.ok(!kept.page.body.includes('It costs'));
  const unmarked = applyCuts(PAGE, [edit('It costs $24.95.[2] Buy two.', 'It costs $24.95.'), sentence]);
  assert.deepEqual(unmarked.refused.map(({ reason }) => reason), [EDIT_REFUSED.notFound]);

  // The other way round, part of what was to go is still there.
  const wider = applyCuts(PAGE, [edit('Buy two.'), edit('It costs $24.95.[2] Buy two.')]);
  assert.deepEqual(wider.refused.map(({ reason }) => reason), [EDIT_REFUSED.notFound]);
  assert.ok(wider.page.body.includes('It costs $24.95.[2]'));

  // A new wording that found no words to replace is not a cut that is already made.
  const reworded = applyCuts(PAGE, [sentence, edit('It costs $24.95.[2]', 'It costs little.')]);
  assert.deepEqual(reworded.refused.map(({ reason }) => reason), [EDIT_REFUSED.notFound]);
});

test('edits land in order, each on what the one before left, and a refused one stops nothing', () => {
  const { page, applied, refused } = applyCuts(PAGE, [
    edit('It costs $24.95.'),
    edit('It costs $24.95.[2] Buy two.', 'Buy two.'),
    edit('**Bunnings:** $24.95 for one.[2]', '**Bunnings:** one.'),
  ]);
  assert.equal(applied.length, 2);
  assert.deepEqual(refused.map(({ reason }) => reason), [EDIT_REFUSED.notFound]);
  assert.ok(page.body.includes('- **Bunnings:** one.\n'));
});
