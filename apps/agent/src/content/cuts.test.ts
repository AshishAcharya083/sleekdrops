// The edits the approver may make to a page nobody reads after it: words may
// only come out, one line at a time, and everything else stays as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ApprovalField } from '../pipeline/types.js';
import { applyCuts, EDIT_REFUSED, type EditableText } from './cuts.js';
import { graphicBlockMarkdown, graphicBlocks } from './graphics.js';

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
  const quoted = { ...PAGE, body: `Buyers say:\n\n> It pays $9.[1]\n\n${FILLER}` };
  assert.equal(edited('It pays $9', '', 'body', quoted), `Buyers say:\n\n${FILLER}`);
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
  becomes('just', ' just', '');
  const versus = { ...PAGE, body: `The pick is Spurs vs. Knicks in Perth.[3] Buy two.\n\n${FILLER}` };
  assert.match(edited('Knicks in Perth', '', 'body', versus), /^The pick is Spurs vs\.\[3\] Buy two\.\n/);
});

test('words cut with the space on both sides of them leave one', () => {
  const page = { ...PAGE, body: `It keeps a can very cold, for 9 hours +2.5 up.[2]\n\n${FILLER}` };
  assert.match(edited(' very ', '', 'body', page), /^It keeps a can cold, for 9 hours/);
  assert.match(edited(' 9 hours ', '', 'body', page), / cold, for \+2\.5 up\.\[2\]\n/);
  assert.match(edited('It keeps a can very ', '', 'body', page), /^cold, for 9 hours/);
});

test('punctuation and marks close up round a cut', () => {
  const cutFrom = (line: string, before: string): string =>
    edited(before, '', 'body', { ...PAGE, body: `${line}\n\n${FILLER}` }).split('\n')[0];
  const line = 'Kmart sells one, and it costs $9, or $8 on Monday.[3]';
  assert.equal(cutFrom(line, 'or $8 on Monday'), 'Kmart sells one, and it costs $9.[3]');
  assert.equal(cutFrom(line, 'and it costs $9'), 'Kmart sells one, or $8 on Monday.[3]');
  assert.equal(cutFrom('It costs $9, and it lasts a day.', 'It costs $9'), 'and it lasts a day.');
  assert.equal(cutFrom('Kmart sells one - it costs $9.', 'it costs $9'), 'Kmart sells one.');
  assert.equal(cutFrom('Kmart sells one, and it costs $9', 'and it costs $9'), 'Kmart sells one');
  assert.equal(cutFrom('The price at Kmart: $9', '$9'), 'The price at Kmart');
  assert.equal(cutFrom('| Kmart | red, and $9 |', 'and $9'), '| Kmart | red |');
  assert.equal(cutFrom('| Kmart | $9, or red |', '$9'), '| Kmart | or red |');
  assert.equal(cutFrom('Kmart sells one (red, and $9) all day.', 'and $9'), 'Kmart sells one (red) all day.');
  assert.equal(cutFrom('Kmart sells one (about $9, red) all day.', 'about $9'), 'Kmart sells one (red) all day.');
  assert.equal(cutFrom('Kmart sells one (about $9).', '(about $9)'), 'Kmart sells one.');
  assert.equal(cutFrom('**Cheapest, at $9:** the Kmart one.', 'at $9'), '**Cheapest:** the Kmart one.');
  assert.equal(cutFrom('The **red, or $9 one** is best.', 'or $9 one'), 'The **red** is best.');
  assert.equal(cutFrom('Kmart calls it "cold, for $9" today.', 'for $9'), 'Kmart calls it "cold" today.');
  assert.equal(cutFrom('The **cheap red one** is best.', 'cheap'), 'The **red one** is best.');
  assert.equal(cutFrom('Kmart sells it—“big red one”—all day.', 'big'), 'Kmart sells it—“red one”—all day.');
  assert.equal(cutFrom('He bats **.650 at home** now.', '.650'), 'He bats **at home** now.');
  assert.equal(cutFrom('It is cold. -5 is the low.', 'It is cold.'), '-5 is the low.', 'a minus is no dash');
  assert.equal(cutFrom('- **It pays $9. Buy two.** It lasts.', 'It pays $9.'), '- **Buy two.** It lasts.');
  assert.equal(cutFrom('He said "yes", and left today.', ', and left'), 'He said "yes" today.');
  assert.equal(cutFrom('## Cheapest: the $9 one', 'Cheapest'), '## the $9 one');
  assert.equal(cutFrom('1) It pays $9. Buy two.', 'It pays $9.'), '1) Buy two.');
  // A closing mark opens nothing, and keeps its distance to the next word.
  assert.equal(cutFrom('It is called "cold"[7] by Kmart.', '[7]'), 'It is called "cold" by Kmart.');
  assert.equal(cutFrom('**It pays $9.**[7] Buy two.', '[7]'), '**It pays $9.** Buy two.');
  assert.equal(cutFrom('**Kmart**[7], and Big W.', '[7]'), '**Kmart**, and Big W.');
  // Of two sentences inside marks, the first goes with its stop.
  assert.equal(cutFrom('Kmart said "It is cold. It is light." Buy two.', 'It is cold. '), 'Kmart said "It is light." Buy two.');
  assert.equal(cutFrom('The mat (it is cold. It is light) lasts.', 'it is cold'), 'The mat (It is light) lasts.');
  assert.equal(cutFrom('Kmart says **It pays $9. Buy two.** It lasts.', 'It pays $9.'), 'Kmart says **Buy two.** It lasts.');
  assert.equal(cutFrom('>“It is cold. It is light,” says Kmart.', 'It is cold.'), '>“It is light,” says Kmart.');
});

test('a sentence that ran on after a colon or a dash ends where the cut began', () => {
  const cutFrom = (line: string, before: string): string =>
    edited(before, '', 'body', { ...PAGE, body: `${line}\n\n${FILLER}` }).split('\n')[0];
  const line = 'The mat has one fault: it leaks.[3] Buy two.';
  assert.equal(cutFrom(line, 'it leaks.[3]'), 'The mat has one fault. Buy two.');
  assert.equal(cutFrom(line, 'it leaks'), 'The mat has one fault.[3] Buy two.');
  assert.equal(cutFrom('**Kmart:** it leaks.[3] Buy two.', 'it leaks.[3]'), '**Kmart:** Buy two.', 'a label goes on');
  assert.equal(cutFrom('Flat ones seal best: a study found 99%.[3] Buy two.', 'a study found 99%'), 'Flat ones seal best.[3] Buy two.');
  assert.equal(cutFrom('## Kmart: is it cold?', 'is it cold?'), '## Kmart');
  assert.equal(cutFrom('The mat — a gel pad — is cold.', 'a gel pad'), 'The mat — is cold.');
  assert.equal(cutFrom('It costs $9 — but it lasts.', 'It costs $9'), 'but it lasts.');
  assert.equal(cutFrom('- **Kmart** – $9 for one.[3]', '**Kmart**'), '- $9 for one.[3]');
  assert.equal(cutFrom('| Kmart | red – $9 |', 'red'), '| Kmart | $9 |');
});

test('the point of a decimal is no stop, wherever the cut before it ends', () => {
  const page = { ...PAGE, body: `**Win rate:** a strong .650 at home.[2] Buy two.\n\n| Can | roughly .5 litres |\n\n${FILLER}` };
  assert.match(edited('a strong ', '', 'body', page), /^\*\*Win rate:\*\* \.650 at home\.\[2\] Buy two\.\n/);
  assert.match(edited('roughly ', '', 'body', page), /^\| Can \| \.5 litres \|$/m);
});

test('a clause that is cut with the stop of its sentence leaves the stop to the words before it', () => {
  const cutFrom = (line: string, before: string): string =>
    edited(before, '', 'body', { ...PAGE, body: `${line}\n\n${FILLER}` }).split('\n')[0];
  const line = 'Kmart sells one, and it costs $9.[3] eufy has none.';
  assert.equal(cutFrom(line, ', and it costs $9.[3]'), 'Kmart sells one. eufy has none.');
  assert.equal(cutFrom(line, 'and it costs $9.[3] '), 'Kmart sells one. eufy has none.');
  assert.equal(cutFrom(line, ' and it costs $9.'), 'Kmart sells one.[3] eufy has none.', 'its marker is the sentence\'s too');
  assert.equal(cutFrom('Is it cold, and for how long?', ', and for how long?'), 'Is it cold?');
  // A cut that runs on over the next sentence takes that one's marker along, with or without its stop.
  const two = 'Kmart sells one and it costs $9. It lasts a day.[3] Buy two.';
  assert.equal(cutFrom(two, ' and it costs $9. It lasts a day.'), 'Kmart sells one. Buy two.');
  assert.equal(cutFrom(two, ' and it costs $9. It lasts a day'), 'Kmart sells one. Buy two.');
  // The stop of an abbreviation is none, and one stop is enough.
  assert.equal(cutFrom('It is open from 9 to 5 p.m. daily.', ' to 5 p.m.'), 'It is open from 9 daily.');
  assert.equal(cutFrom('It opens at 7 p.m. and shuts at 9.[3]', ' at 7 p.m. and shuts at 9'), 'It opens.[3]');
  assert.equal(cutFrom('It opens at 7 p.m. and shuts at 9.', ' and shuts at 9.'), 'It opens at 7 p.m.');
  assert.equal(cutFrom('The Spurs vs. Knicks game is on.', ' Spurs vs.'), 'The Knicks game is on.');
  // "Jr." and a quotation can end a sentence or stand inside one: what comes next tells.
  assert.equal(cutFrom('Ringo, Trotter Jr. and Dean are out.', ', Trotter Jr.'), 'Ringo and Dean are out.');
  assert.equal(cutFrom('Ringo is out, as is Trotter Jr. Dean is in.', ', as is Trotter Jr.'), 'Ringo is out. Dean is in.');
  assert.equal(cutFrom('Masks leak, say Huang et al. (2021), in smoke.', ', say Huang et al.'), 'Masks leak (2021), in smoke.');
  assert.equal(cutFrom('Kmart, home of "Buy two.", sells one.', ' home of "Buy two."'), 'Kmart, sells one.');
  assert.equal(cutFrom('Its lid says "Buy two." in red.', ' "Buy two."'), 'Its lid says in red.');
  assert.equal(cutFrom('Ringo is out, as is Trotter Jr. iPhone cases cost $9.', ', as is Trotter Jr.'), 'Ringo is out. iPhone cases cost $9.');
  assert.equal(cutFrom('Iowa is at home and Utah meets No. 4 Ohio.[1] Buy two.', ' and Utah meets No. 4 Ohio'), 'Iowa is at home.[1] Buy two.');
  assert.equal(cutFrom('Does it leak? No. It lasts a day.[3] Buy two.', 'It lasts a day'), 'Does it leak? No. Buy two.');
  assert.equal(cutFrom('Kmart sells one; Big W, No. It lasts a day.[3] Buy two.', '; Big W, No. It lasts a day'), 'Kmart sells one. Buy two.');
});

test('a sentence can be said shorter, without the part that is wrong', () => {
  assert.equal(edited('It costs $24.95.[2] Buy two.', 'Buy two.'), BODY.replace('It costs $24.95.[2] Buy two.', 'Buy two.'));
  // More words, but shorter ones, bring nothing in.
  assert.equal(edited('It suits a day at the beach.', 'It is for a day at a beach.').split('\n').at(-1), 'It is for a day at a beach.');
});

test('a list item or a table row quoted whole is removed with its line', () => {
  assert.equal(edited('- **Kmart:** $9 for one.[3]'), BODY.replace('\n- **Kmart:** $9 for one.[3]', ''));
  assert.equal(edited('| Kmart | $9 | 25 minutes |'), BODY.replace('\n| Kmart | $9 | 25 minutes |', ''));
  const listed = { ...PAGE, body: `- Buy one;\n- buy two; and\n- go home.\n\n${FILLER}` };
  assert.equal(edited('buy two', '', 'body', listed), `- Buy one;\n- go home.\n\n${FILLER}`);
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
  assert.equal(edited(PAGE.dek, ' Two holders under $50. ', 'dek'), 'Two holders under $50.');
  assert.equal(refusal(PAGE.dek, '', 'dek'), EDIT_REFUSED.emptyHeadline);
  assert.equal(refusal('cold ', '', 'title', { ...PAGE, title: 'A cold can is a cold drink' }), EDIT_REFUSED.repeated);
  assert.equal(refusal(':', '', 'title'), EDIT_REFUSED.notFound, 'a stop alone is no words');
  const lines = { ...PAGE, dek: 'Two holders under $50,\nand the one that keeps a can cold.' };
  assert.equal(edited(' under $50', '', 'dek', lines), 'Two holders,\nand the one that keeps a can cold.');
  assert.equal(refusal('does not ', '', 'dek', { ...PAGE, dek: 'The holder does not leak.' }), EDIT_REFUSED.negation);
  const marked = { ...PAGE, title: 'Best Stubby Holders (2026 Guide)', dek: "Why 'cold' and ‘very cold’ mean little." };
  assert.equal(refusal('2026 Guide', '', 'title', marked), EDIT_REFUSED.markup);
  assert.equal(refusal('cold', '', 'dek', { ...marked, dek: "Why 'cold' means little." }), EDIT_REFUSED.markup);
  assert.equal(refusal('very cold', '', 'dek', marked), EDIT_REFUSED.markup);
  assert.equal(edited('(2026 Guide)', '', 'title', marked), 'Best Stubby Holders');
});

test('an edit that changes nothing is no edit', () => {
  assert.equal(refusal('Buy two.', 'Buy two.'), EDIT_REFUSED.nothing);
  assert.equal(refusal(PAGE.dek, PAGE.dek, 'dek'), EDIT_REFUSED.nothing);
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
  // A sign and a point are part of the figure.
  assert.equal(refusedIn('Take the Broncos +6.5 at home.', 'Broncos +6.5', 'Broncos -6.5'), EDIT_REFUSED.figure);
  assert.equal(refusedIn('A can holds just .5 litres.', 'just .5 litres', 'just 5 litres'), EDIT_REFUSED.figure);
  // "One" is an amount in the place of another, and a plain word anywhere else.
  assert.equal(refusedIn('It lasts two days in the shade.', 'two days', 'one day'), EDIT_REFUSED.amount);
  assert.equal(refusedIn('It lasts 24 hours in the shade.', '24 hours', 'one day'), EDIT_REFUSED.amount);
  assert.equal(refusedIn('They finished fourth on the ladder.', 'finished fourth', 'finished fifth'), EDIT_REFUSED.amount);
  assert.equal(refusedIn('They finished second on the ladder.', 'finished second', 'finished first'), EDIT_REFUSED.amount);
  const page = { ...PAGE, body: `If you want the cheap holder, get it before the 2 pm rush.\n\n${FILLER}` };
  assert.match(edited('If you want the cheap holder, get it', 'If you want one, get it', 'body', page), /^If you want one, get it before/);
});

test('a sentence cannot be turned round by dropping its "not"', () => {
  for (const [line, before, after] of [
    ['The holder is not safe in a dishwasher.', 'is not safe', 'is safe'],
    ["The holder isn't safe in a dishwasher.", "isn't safe", 'is safe'],
    ['The holder isn’t safe in a dishwasher.', 'isn’t safe', 'is safe'],
    ["The holder won't leak in a bag.", "won't leak", 'will leak'],
    ["One holder won't do.", "won't do", 'will do'],
    ["The jug leaks. The holder won't.", "The holder won't", 'The holder will'],
    ['The holder never leaks in a bag.', 'never leaks', 'leaks'],
    ['The holder is neither cheap nor light.', 'neither cheap nor light', 'cheap, light'],
    ['The holder cannot go in a dishwasher.', 'cannot go', 'can go'],
    ['The holder is not safe in a dishwasher.', 'not ', ''],
    ['The deposit is non-refundable in a sale.', 'is non-refundable', 'is refundable'],
    ['The mat is non-slip in the rain.', 'non-', ''],
    // Nor by dropping words around it with it.
    ['Do not use it in a dishwasher.', 'Do not use', 'Use'],
    ['Do not use it in a dishwasher.', 'Do not ', ''],
    ['The lid does not support a straw.', 'does not support', 'supports'],
    ['The lid does not leak.', 'does not leak', 'leaks'],
    ['The sound does not carry.', 'does not carry', 'carries'],
    ['We would never recommend the mat.', 'would never recommend', 'recommend'],
    ['Nobody should buy the mat.', 'Nobody should buy', 'Buy'],
    ['The holder is not sold or recommended here.', 'is not sold or recommended', 'is recommended'],
    ["The holder isn't cheap, light or quiet.", "isn't cheap, light or quiet", 'is light'],
    ['The holder is no longer sold in shops.', 'is no longer sold', 'is sold'],
    ['The mat hardly slips in the rain.', 'hardly slips', 'slips'],
    ['The lid scores nothing for grip.', 'nothing for grip', 'grip'],
    ['After the wash the lid weighs nothing.', 'the lid weighs nothing', 'it weighs'],
    // Nor one of two, each of which is about its own words.
    ['Never boil it, do not use it in a dishwasher.', ' do not', ''],
    ['Never put it in the red bin, never put it in the green one.', 'the red bin, never put', 'the bin, put'],
    ['We test nothing, we are not your adviser in this.', 'we are not your adviser in', 'we are your adviser in'],
    ['It has 12 straps, not 14 straps.', '12 straps, not 14 straps', '14 straps, not 12 straps'],
    // Nor when the same words stand elsewhere on the line without one.
    ['The lid is dishwasher safe. The cup is not dishwasher safe.', 'The lid is dishwasher safe. The cup is not', 'The cup is'],
    // Nor when it is about plain words or a figure alone.
    ['Who should not do this: a buyer in Perth.', 'Who should not do this: a', 'Who should do this: a'],
    ['The other lid is the one you cannot.', 'The other lid is the one you cannot', 'The lid is the one you can'],
    // Nor when what it is about starts with "if" or "who".
    ['The maker does not say if the mat is safe for dogs.', 'The maker does not say if the mat', 'The mat'],
    ['Nobody who tried it says it is safe.', 'Nobody who tried it says it', 'It'],
    ['It leaks. The label says "It is not cold." The cup leaks.', 'is not cold', 'is cold'],
    ['**What we will not do:** name a price.', '**What we will not do:** ', ''],
    // Nor by a cut that leaves other words under it.
    ['The lid is not cheap but light.', 'cheap but ', ''],
    ['Nobody tried it, because Kmart sells it only in Perth.', ', because Kmart sells it only', ''],
    ['Masks are not for everyone, only for old people, those who work outdoors and buyers of paint.', ', only for old people', ''],
    ['No shop has it, except Kmart, Target and Coles.', ', except Kmart', ''],
    ['It is not $9 but $7.', '$9 but ', ''],
  ]) {
    const page = { ...PAGE, body: `${line}\n\n${FILLER}` };
    assert.equal(refusal(before, after, 'body', page), EDIT_REFUSED.negation, `${before} -> ${after}`);
    // The sentence can still go.
    assert.equal(edited(line, '', 'body', page), FILLER);
  }
});

test('a "not" can go with all it is about, and the same words can stand under another one', () => {
  const becomes = (line: string, before: string, after: string, is: string) =>
    assert.equal(edited(before, after, 'body', { ...PAGE, body: `${line}\n\n${FILLER}` }).split('\n')[0], is);
  becomes('It costs $9, and it does not leak.', 'It costs $9, and it does not leak.', 'It costs $9.', 'It costs $9.');
  becomes('It costs $9 because nobody buys it.[2] Buy two.', ' because nobody buys it', '', 'It costs $9.[2] Buy two.');
  becomes('It leaks. The lid does not leak.[1]', ' The lid does not leak.[1]', '', 'It leaks.');
  becomes('The lid does not leak.[1] It costs $9.', 'The lid does not leak.[1] ', '', 'It costs $9.');
  becomes('It does not leak and costs $9.', ' does not leak and', '', 'It costs $9.');
  becomes('It is not cheap: the cup leaks.', 'It is not cheap: ', '', 'the cup leaks.');
  becomes('It melts on a day with no shade, or if the lid is open.', ' with no shade', '', 'It melts on a day, or if the lid is open.');
  becomes('It does not come with a lid for this.', 'It does not come with a lid for this', 'This has no lid', 'This has no lid.');
  // A rewording can move the "not".
  becomes('The maker says it is light, not how it works.', 'says it is light, not how it works', 'does not say how it works', 'The maker does not say how it works.');
  // One "not" for two, and a word that is denied elsewhere on the line too.
  becomes('It does not tell the size, so nothing in it tells you.', 'does not tell the size, so nothing in it tells', 'does not tell', 'It does not tell you.');
  becomes('Nothing is pending for the small one. The big one has a label.', 'has a label', 'is pending', 'Nothing is pending for the small one. The big one is pending.');
  // Two "not"s said as one, over both, and the first of two dropped with its words.
  becomes('The holder is neither cheap nor light.', 'neither cheap nor light', 'not cheap or light', 'The holder is not cheap or light.');
  becomes('Never boil it, never use it in a dishwasher.', 'Never boil it, never use', 'Never use', 'Never use it in a dishwasher.');
  becomes('It does not leak, does not smell and does not slip.', 'leak, does not smell and does not slip', 'leak, smell or slip', 'It does not leak, smell or slip.');
  becomes('It comes in red or blue for $9.', 'in red or blue', 'in red, blue', 'It comes in red, blue for $9.');
  becomes('It is a lab rating, not a room result. The room result is $9.', ', not a room result', '', 'It is a lab rating. The room result is $9.');
  becomes('The label says "It is not cold." The cup leaks.', 'The label says "It is not cold." ', '', 'The cup leaks.');
  becomes('No shop except Kmart sells it.', 'No shop except Kmart', 'Kmart', 'Kmart sells it.');
  // The "No." of a number says no "not".
  becomes('It is ranked No. 1 for a cold can.', 'ranked No. 1 for', 'ranked for', 'It is ranked for a cold can.');
});

test('a sentence cannot be turned round by adding a "not" either, or a word that says one', () => {
  const page = { ...PAGE, body: `The holder is safe in a dishwasher, and everybody who tried it says so.\n\n${FILLER}` };
  const whole = 'is safe in a dishwasher, and everybody who tried it says so.';
  for (const after of ['is not safe in a dishwasher.', "isn't safe in a dishwasher.", 'is safe, and nobody says so.', 'is safe, and none says so.', 'is safe without a dishwasher.']) {
    assert.equal(refusal(whole, after, 'body', page), EDIT_REFUSED.negated, after);
  }
  const denied = { ...PAGE, body: `Nobody has tested it without a lid, and nothing says it is safe.\n\n${FILLER}` };
  assert.match(edited('Nobody has tested it without a lid, and nothing says it is safe.', 'It is not tested.', 'body', denied), /^It is not tested\./);
  const answer = { ...PAGE, body: `Is it safe? No.[3] The label says so.[3]\n\n${FILLER}` };
  assert.equal(refusal('No.[3] ', '', 'body', answer), EDIT_REFUSED.negation);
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
  assert.match(edited('[1]', '', 'body', page), /^Both say it lasts\.\[3\] Buy one\./);
  assert.match(edited('[3]', '', 'body', page), /^Both say it lasts\.\[1\] Buy one\./);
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
  const more = { ...PAGE, body: `The lead-free lid can't leak, takes 3/4 of an hour, saves 40% on US$450, and is +6.5 or 3–4 up.\n\n${FILLER}` };
  for (const before of ["'t", ' lid can', '-free', '3/', 'saves 40', 'US', '$450', 'is +', 'or 3', '–4 up']) {
    assert.equal(refusal(before, '', 'body', more), EDIT_REFUSED.inside, before);
  }
  assert.match(edited(' and is +6.5 or 3–4 up', '', 'body', more), / on US\$450\.$/m);
  const joined = { ...PAGE, body: `The mat—a gel pad—cools to 11.5°C in the July–September quarter, for $27–$40, at −$13.\n\n${FILLER}` };
  for (const before of ['—a gel pad—', 'a gel pad', 'cools to', 'to 11.5', '–September', 'for $', 'for $27', '–$40', 'at −']) {
    assert.equal(refusal(before, '', 'body', joined), EDIT_REFUSED.inside, before);
  }
  assert.equal(refusal('What $5', '', 'title'), EDIT_REFUSED.inside);
  assert.match(edited('$1,250.95 from ', '', 'body', page), /^The jersey costs 7:30pm on site\.com\.$/m);
});

test('the structure of the page survives', () => {
  assert.equal(refusal('| Bunnings | $24.95 | 40 minutes |', '| Bunnings | 40 minutes |'), EDIT_REFUSED.markup);
  assert.equal(refusal('- **Kmart:**', '**Kmart:**'), EDIT_REFUSED.markup);
  assert.equal(refusal('**Kmart:** $9', '**Kmart: $9'), EDIT_REFUSED.markup);
  const bold = { ...PAGE, body: `**It pays $9.** Buy two.\n\n${FILLER}` };
  assert.equal(refusal('It pays $9.', '', 'body', bold), EDIT_REFUSED.markup, 'bold marks round nothing');
  assert.match(edited('**It pays $9.** ', '', 'body', bold), /^Buy two\.\n/);
  const around = { ...PAGE, body: `Kmart sells one (about $9), calls it "a cooler" and “the can’s friend”.\n\n${FILLER}` };
  for (const before of ['about $9', 'a cooler', 'the can’s friend', '(about ', 'a cooler" and ', ' and “the can’s']) {
    assert.equal(refusal(before, '', 'body', around), EDIT_REFUSED.markup, before);
  }
  assert.match(edited(', calls it "a cooler"', '', 'body', around), /^Kmart sells one \(about \$9\) and “the can’s friend”\.\n/);
  assert.equal(refusal('It suits a day at the beach.'), EDIT_REFUSED.emptyHeading);
  assert.equal(refusal('## Who it suits'), EDIT_REFUSED.emptyHeading);
  assert.equal(refusal('The [Bunnings holder](/go/bunnings-holder) keeps a can cold for 40 minutes.[1] '), EDIT_REFUSED.lastLink);
  const oneRow = { ...PAGE, body: BODY.replace('| Kmart | $9 | 25 minutes |\n', '') };
  assert.equal(refusal('| Bunnings | $24.95 | 40 minutes |', '', 'body', oneRow), EDIT_REFUSED.emptyTable);
  assert.equal(refusal('| Holder | Price | Cold for |'), EDIT_REFUSED.emptyTable, 'a table keeps its header');
});

const TAKEAWAYS = {
  type: 'key-takeaways',
  title: 'Key takeaways',
  alt: 'Three points. Bunnings keeps a can cold for 40 minutes. It has the only published warranty, 12 months. Both cost under $50.',
  sources: [{ label: 'Research notes' }],
  assumptions: [],
  data: { points: ['Bunnings keeps a can cold for 40 minutes.', 'Bunnings has the only published warranty, 12 months.', 'Both cost under $50.'] },
};
const TILES = {
  type: 'stat-tiles',
  title: 'Minutes a can stays cold',
  alt: 'Bunnings 40 minutes, Kmart 25 minutes, and not one was tested in the sun.',
  sources: [{ label: 'Research notes' }],
  assumptions: [],
  data: {
    tiles: [
      { label: 'Bunnings', value: 40, unit: 'min' },
      { label: 'Kmart', value: 25, unit: 'min', note: 'With its "ice" sleeve on' },
    ],
  },
};
const DRAWN: EditableText = {
  ...PAGE,
  body: `${graphicBlockMarkdown(TAKEAWAYS)}\n\n${BODY}\n\n## Side by side\n\n${graphicBlockMarkdown(TILES)}`,
};

/** What the graphics are after these edits, each words to go and what stands in their place, and why any was refused. */
function drawnAfter(edits: ReadonlyArray<readonly [before: string, after?: string]>, page = DRAWN): { graphics: unknown[]; refused: string[] } {
  const result = applyCuts(page, edits.map(([before, after]) => edit(before, after, 'graphic')));
  assert.equal(result.page.title, page.title);
  assert.equal(result.page.dek, page.dek);
  return {
    graphics: graphicBlocks(result.page.body).map(({ json }) => JSON.parse(json ?? '')),
    refused: result.refused.map(({ reason }) => reason),
  };
}

test('an edit to the body leaves the graphics alone, and one to a graphic the body', () => {
  assert.equal(refusal('Minutes a can stays cold', '', 'body', DRAWN), EDIT_REFUSED.notFound);
  assert.equal(edited('It costs $24.95.', '', 'body', DRAWN), DRAWN.body.replace(' It costs $24.95.[2]', ''));
  assert.equal(refusal('It costs $24.95.', '', 'graphic', DRAWN), EDIT_REFUSED.notInGraphic);
  const { page } = applyCuts(DRAWN, [edit('Both cost under $50.', '', 'graphic')]);
  assert.ok(page.body.includes(BODY));

  // Words that went from a graphic can still have to go from the running text.
  const [bunnings, kmart] = TILES.data.tiles;
  const tiles = { ...TILES, data: { tiles: [bunnings, { ...kmart, label: 'Aldi' }] } };
  const named = { ...PAGE, body: `${BODY}\n\nThe Aldi one leaks.\n\n${graphicBlockMarkdown(tiles)}` };
  const { applied } = applyCuts(named, [edit('Aldi', '', 'graphic'), edit('Aldi')]);
  assert.deepEqual(applied.map(({ field }) => field), ['graphic', 'body']);
});

test('a claim is cut from what a graphic shows and from its text version', () => {
  const [first, warranty, last] = TAKEAWAYS.data.points;
  assert.deepEqual(drawnAfter([[warranty], ['It has the only published warranty, 12 months.']]), {
    graphics: [
      { ...TAKEAWAYS, alt: TAKEAWAYS.alt.replace(' It has the only published warranty, 12 months.', ''), data: { points: [first, last] } },
      TILES,
    ],
    refused: [],
  });

  // Words both have are cut from both, or changed in both.
  assert.deepEqual(drawnAfter([[first]]), {
    graphics: [{ ...TAKEAWAYS, alt: TAKEAWAYS.alt.replace(` ${first}`, ''), data: { points: [warranty, last] } }, TILES],
    refused: [],
  });
  const shorter = (text: string): string => text.replace('the only published', 'a published');
  assert.deepEqual(drawnAfter([['the only published warranty', 'a published warranty']]), {
    graphics: [{ ...TAKEAWAYS, alt: shorter(TAKEAWAYS.alt), data: { points: TAKEAWAYS.data.points.map(shorter) } }, TILES],
    refused: [],
  });
});

test('a label that is quoted whole is cut alone, with what it labels', () => {
  const [bunnings, kmart] = TILES.data.tiles;
  assert.deepEqual(drawnAfter([['Kmart']]), { graphics: [TAKEAWAYS, { ...TILES, data: { tiles: [bunnings] } }], refused: [] });

  // Its text version has words of its own for it, and what stood on the tile went with the tile.
  const alt = 'Bunnings 40 minutes, and not one was tested in the sun.';
  assert.deepEqual(drawnAfter([['Kmart'], [', Kmart 25 minutes'], ['With its "ice" sleeve on']]), {
    graphics: [TAKEAWAYS, { ...TILES, alt, data: { tiles: [bunnings] } }],
    refused: [],
  });
  assert.deepEqual(drawnAfter([['Kmart'], ['Kmart']]), { graphics: [TAKEAWAYS, { ...TILES, data: { tiles: [bunnings] } }], refused: [] });
  assert.deepEqual(drawnAfter([[', Kmart 25 minutes'], [', Kmart 25 minutes']]), { graphics: [TAKEAWAYS, { ...TILES, alt }], refused: [] });

  // Which of two is meant cannot be told, also not once one of them is gone or has come to read like the other.
  const twice = { ...DRAWN, body: `${DRAWN.body}\n\n${graphicBlockMarkdown({ ...TILES, title: 'The same again' })}` };
  assert.deepEqual(drawnAfter([['Kmart']], twice).refused, [EDIT_REFUSED.sameLabels]);
  assert.deepEqual(drawnAfter([['The same again'], ['Kmart']], twice), { graphics: [TAKEAWAYS, TILES], refused: [EDIT_REFUSED.sameLabels] });
  const alike = { ...TILES, data: { tiles: [bunnings, { ...kmart, label: 'Bunnings (small)' }] } };
  const page = { ...DRAWN, body: `${BODY}\n\n${graphicBlockMarkdown(alike)}` };
  assert.deepEqual(drawnAfter([[' (small)'], ['Bunnings']], page).refused, [EDIT_REFUSED.sameLabels]);
});

test('the stop of an abbreviation makes no sentence of a label', () => {
  const [bunnings, kmart] = TILES.data.tiles;
  for (const label of ['Kmart Ltd.', 'Open to 7 p.m.']) {
    const tiles = { ...TILES, alt: `Bunnings 40 minutes, ${label} 25 minutes.`, data: { tiles: [bunnings, { ...kmart, label }] } };
    const page = { ...PAGE, body: `${BODY}\n\n${graphicBlockMarkdown(tiles)}` };
    assert.deepEqual(drawnAfter([[label]], page), { graphics: [{ ...tiles, data: { tiles: [bunnings] } }], refused: [] }, label);
    const twice = { ...page, body: `${page.body}\n\n${graphicBlockMarkdown(tiles)}` };
    assert.deepEqual(drawnAfter([[label]], twice), { graphics: [tiles, tiles], refused: [EDIT_REFUSED.sameLabels] }, label);
  }
});

test('what stood in a row goes with the row, and only a sentence it said is looked for elsewhere', () => {
  const [first, recall, last] = [
    { label: 'The first model is published', when: '2004' },
    { label: 'Its author recalls it', when: '2007', detail: 'He blamed the scorers.' },
    { label: 'Another one follows', when: '2012' },
  ];
  const steps = { ...TILES, type: 'steps', title: 'How the models came', alt: 'Three models. He blamed the scorers.', data: { steps: [first, recall, last] } };
  const points = ['The first model was recalled in 2007 over its bias.', 'Another followed in 2012.'];
  const said = { ...TAKEAWAYS, alt: points.join(' '), data: { points } };
  const page = { ...PAGE, body: `${graphicBlockMarkdown(said)}\n\n${BODY}\n\n${graphicBlockMarkdown(steps)}` };

  const without = { ...steps, data: { steps: [first, last] } };
  assert.deepEqual(drawnAfter([[recall.label], ['2007']], page), { graphics: [said, without], refused: [] });
  assert.deepEqual(drawnAfter([[recall.label], ['He blamed the scorers.']], page), {
    graphics: [said, { ...without, alt: 'Three models.' }],
    refused: [],
  });
  assert.deepEqual(drawnAfter([[steps.title], ['2012']], page), { graphics: [said], refused: [] });
  // Only the row said it: there is nothing left to do.
  const quiet = { ...page, body: page.body.replace(' He blamed the scorers."', '"') };
  assert.deepEqual(drawnAfter([[recall.label], ['He blamed the scorers.'], [' the scorers']], quiet), {
    graphics: [said, { ...without, alt: 'Three models.' }],
    refused: [],
  });
});

test('words an earlier edit left part of are not gone with it', () => {
  const all = 'the only published warranty, 12 months';
  for (const earlier of [['the only published warranty', 'a published warranty'], [', 12 months']] as const) {
    assert.deepEqual(drawnAfter([earlier, [all]]).refused, [EDIT_REFUSED.notInGraphic]);
    assert.deepEqual(drawnAfter([earlier, [all, 'a warranty']]).refused, [EDIT_REFUSED.notInGraphic]);
  }
  assert.deepEqual(drawnAfter([[', 12 months'], ['12 months']]).refused, []);
});

test('a graphic is quoted as the page shows it, where a quotation mark has a stroke before it', () => {
  const [bunnings, { note, ...kmart }] = TILES.data.tiles;
  for (const quoted of [note, 'With its \\"ice\\" sleeve on']) {
    assert.deepEqual(drawnAfter([[quoted ?? '']]), { graphics: [TAKEAWAYS, { ...TILES, data: { tiles: [bunnings, kmart] } }], refused: [] });
  }
  const shorter = { ...TILES, data: { tiles: [bunnings, { ...kmart, note: 'With "ice" on' }] } };
  assert.deepEqual(drawnAfter([['its \\"ice\\" sleeve on', '\\"ice\\" on']]), { graphics: [TAKEAWAYS, shorter], refused: [] });
  // Brackets around nothing are nothing.
  const inBrackets = { ...TILES, data: { tiles: [bunnings, { ...kmart, note: '(sleeve on)' }] } };
  const page = { ...DRAWN, body: `${BODY}\n\n${graphicBlockMarkdown(inBrackets)}` };
  assert.deepEqual(drawnAfter([['sleeve on']], page), { graphics: [{ ...TILES, data: { tiles: [bunnings, kmart] } }], refused: [] });

  // In the body a stroke is a stroke.
  assert.equal(edited(', the \\"cold\\" one,', '', 'body', { ...PAGE, body: `${BODY}\n\nBunnings, the \\"cold\\" one, costs more.` }), `${BODY}\n\nBunnings costs more.`);
});

test('the title of a graphic takes the graphic out, but never the key takeaways or all there is under a heading', () => {
  assert.deepEqual(drawnAfter([['Minutes a can stays cold']]), { graphics: [TAKEAWAYS, TILES], refused: [EDIT_REFUSED.emptyHeading] });
  const page = { ...DRAWN, body: `${DRAWN.body}\n\nNeither was dearer than $25.` };
  assert.deepEqual(drawnAfter([['Minutes a can stays cold']], page), { graphics: [TAKEAWAYS], refused: [] });

  assert.deepEqual(drawnAfter([['Key takeaways']]), { graphics: [TAKEAWAYS, TILES], refused: [EDIT_REFUSED.emptyTakeaways] });
  const [first, warranty, last] = TAKEAWAYS.data.points;
  const { graphics, refused } = drawnAfter([[warranty], [last]]);
  assert.deepEqual(refused, [EDIT_REFUSED.emptyTakeaways]);
  assert.deepEqual((graphics[0] as typeof TAKEAWAYS).data.points, [first, last]);
});

test('the words of a graphic follow the rules of every other text', () => {
  const why = (before: string, after = ''): string => refusal(before, after, 'graphic', DRAWN);
  assert.equal(why('Research notes'), EDIT_REFUSED.notInGraphic, 'its sources are not its words');
  assert.equal(why('minutes'), EDIT_REFUSED.repeated);
  assert.equal(why('Kmart 25 min'), EDIT_REFUSED.inside);
  assert.equal(why('40 minutes', '45 minutes'), EDIT_REFUSED.figure);
  assert.equal(why('Bunnings keeps a can cold', 'Kmart keeps it cold'), EDIT_REFUSED.name);
  assert.equal(why('its "ice" sleeve on', 'its "ice sleeve on'), EDIT_REFUSED.markup);
  assert.equal(why('and not one was tested', 'and one was tested'), EDIT_REFUSED.negation);

  // A cell that is all "No" leaves no words without one: it goes with its row.
  const [first, second] = [{ label: 'Fits a bottle', values: ['No', 'Yes'] }, { label: 'Floats', values: ['Yes', 'Yes'] }];
  const table = { ...TILES, type: 'comparison', data: { columns: ['Bunnings', 'Kmart'], rows: [first, second] } };
  const page = { ...PAGE, body: `${BODY}\n\n${graphicBlockMarkdown(table)}` };
  assert.deepEqual(drawnAfter([['No']], page), { graphics: [{ ...table, data: { ...table.data, rows: [second] } }], refused: [] });
  // One that answers what stays beside it does not.
  const asked = { ...table, data: { ...table.data, rows: [{ ...first, label: 'Fits a bottle? No' }] } };
  assert.deepEqual(drawnAfter([[' No']], { ...PAGE, body: `${BODY}\n\n${graphicBlockMarkdown(asked)}` }).refused, [EDIT_REFUSED.negation]);
});

test('the unit of a drawn figure goes whole with what it measures, and is never reworded', () => {
  const [bunnings, kmart] = TILES.data.tiles;
  const tiles = { ...TILES, data: { tiles: [bunnings, { ...kmart, unit: 'minutes chilled' }] } };
  const page = { ...PAGE, body: `${BODY}\n\n${graphicBlockMarkdown(tiles)}` };
  assert.deepEqual(drawnAfter([['minutes chilled']], page), { graphics: [{ ...tiles, data: { tiles: [bunnings] } }], refused: [] });
  assert.deepEqual(drawnAfter([[' chilled']], page), { graphics: [tiles], refused: [EDIT_REFUSED.unit] });

  const bars = [{ label: 'Bunnings', value: 40 }, { label: 'Kmart', value: 25 }];
  const chart = { ...TILES, type: 'bar-chart', alt: 'Bunnings 40, Kmart 25.', data: { unit: 'thousand dollars', bars } };
  const charted = { ...PAGE, body: `${BODY}\n\n${graphicBlockMarkdown(chart)}` };
  assert.deepEqual(drawnAfter([['thousand dollars']], charted), { graphics: [], refused: [] }, 'a chart goes with the unit of its bars');
  assert.deepEqual(drawnAfter([['thousand ']], charted), { graphics: [chart], refused: [EDIT_REFUSED.unit] });
});

test('a name that stands only in an address is new to the page', () => {
  assert.equal(refusal('**Kmart:**', '**Bunnings:**'), EDIT_REFUSED.name, 'a link to /go/bunnings-holder');
  const cited = { ...TILES, sources: [{ label: 'Prices', url: 'https://www.anaconda.com.au/holders' }] };
  const page = { ...PAGE, body: `${BODY}\n\n${graphicBlockMarkdown(cited)}` };
  assert.equal(refusal('Bunnings', 'Anaconda', 'graphic', page), EDIT_REFUSED.name);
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

  // Whatever else on the page has the same words, the very same edit is made already. A wording that is not there
  // may be about that other place, so the approver is told.
  const page = { ...PAGE, body: `${BODY}\n\nIt costs $24.95 at Kmart as well.` };
  const twice = applyCuts(page, [sentence, sentence]);
  assert.deepEqual([twice.applied.length, twice.refused], [1, []]);
  assert.match(twice.page.body, /It costs \$24\.95 at Kmart as well\.$/);
  const other = applyCuts(page, [sentence, edit('It costs $24.95.[3]')]);
  assert.deepEqual(other.refused.map(({ reason }) => reason), [EDIT_REFUSED.notFound]);
  assert.equal(applyCuts(page, [edit('It costs $24.95 at Kmart as well.'), sentence]).applied.length, 2);

  // The same words in another part of the page are another cut.
  const both = applyCuts({ ...PAGE, dek: 'Buy two. Keep one cold.' }, [edit('Buy two.', '', 'dek'), edit('Buy two.')]);
  assert.equal(both.applied.length, 2);

  const shorter = edit('It costs $24.95.[2] Buy two.', 'It costs $24.95.[2]');
  for (const again of [shorter, edit('Buy two.')]) {
    const { applied, refused } = applyCuts(PAGE, [shorter, again]);
    assert.deepEqual([applied, refused], [[shorter], []]);
  }

  // A claim is cut in each place that has it, also when the first quote has all of the second.
  const places = { ...PAGE, body: `- It costs $24.95.[2]\n- Buy one.\n\n${BODY}` };
  const all = applyCuts(places, [edit('- It costs $24.95.[2]'), sentence]);
  assert.deepEqual([all.applied.length, all.refused], [2, []]);
  assert.ok(!all.page.body.includes('It costs $24.95'));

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
