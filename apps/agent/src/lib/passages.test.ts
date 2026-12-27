// What a prompt gets of a page that is too long for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passagesFor } from './passages.js';

/** Forty lines that differ in one name only and hold no figure. */
const lines = (line: (name: string) => string) =>
  Array.from({ length: 40 }, (_, i) => line('ABCDEFGH'[i % 8] + 'aeiou'[Math.floor(i / 8)] + 'rk'));

const MENU = lines((name) => `Shop section ${name} for everybody`);
const STORY = lines((name) => `Our reporter went to ${name} in the morning and met plenty of friendly people there.`);
const TESTED = 'In our lab test the battery lasted 31 hours with noise cancelling on.';
const COMPLAINT = 'Owners say the hinge breaks after 14 months.';

/** What is given of a page that does mention what is asked for. */
function about(query: string, page: string | string[], maxChars: number): string {
  const given = passagesFor(query, typeof page === 'string' ? page : page.join('\n'), maxChars);
  assert.ok(given !== null, `nothing about "${query}"`);
  return given;
}

test('a long page gives what it says about the question, not its menu', () => {
  const page = [...MENU, ...STORY.slice(0, 15), TESTED, ...STORY.slice(15, 30), COMPLAINT, ...STORY.slice(30), ...MENU];

  const tested = about('battery test hours', page, 700);
  assert.ok(tested.includes(TESTED), tested);
  assert.doesNotMatch(tested, /Shop section|hinge/);
  assert.ok(about('hinge breaks owners', page, 700).includes(COMPLAINT));
});

test('a text that fits is given whole, one line per line, whatever is asked', () => {
  assert.equal(passagesFor('battery', '  Battery \n\n\n30   hours\t with ANC on.\n', 100), 'Battery\n30 hours with ANC on.');
  const short = [...STORY.slice(0, 5), TESTED].join('\n');
  assert.equal(passagesFor('price', short, short.length), short);
});

test('a page that says nothing about the question gives nothing', () => {
  for (const query of ['zzz', 'what is the best for you', 'does this do', 'is it up to me', 'a', '']) {
    assert.equal(passagesFor(query, [...STORY, 'It is the best for you, and up to me: this does do, a 5.'].join('\n'), 500), null, query);
  }
});

test('the parts stand in the order of the page, and … marks each place where something is left out', () => {
  const page = ['The weight is 250 g.', ...STORY.slice(0, 15), 'The battery lasts 31 hours and charges in 45 minutes.', ...STORY.slice(15)];

  assert.match(about('battery weight', page, 800), /^The weight is 250 g\.[^…]*\n…\n[^…]*The battery lasts 31 hours[^…]*\n…$/);
  assert.match(about('battery', page, 800), /^…\n[^…]*The battery lasts 31 hours[^…]*\n…$/);
});

test('neighbouring parts run on without a mark', () => {
  const sentences = Array.from({ length: 12 }, (_, i) => `The battery lasted ${20 + i} hours in run ${i + 1} of our own test in the lab.`);

  assert.ok(about('battery test', [sentences.join(' '), ...STORY], 1_000).startsWith(sentences.join(' ')));
});

test('the parts cover the whole question, not one half of it over and over', () => {
  const battery = lines((name) => `The battery life of the ${name} is 31 hours, ${'a good battery life for its size, '.repeat(6)}`);
  const speaker = 'The speaker reached 85 decibels.';

  const given = about('battery life hours speaker decibels', [...battery, ...STORY, speaker], 800);

  assert.ok(given.includes(speaker), given);
  assert.match(given, /battery life/);
});

test('of parts that name the same thing, the one with the most figures comes first', () => {
  const said = lines((name) => `${name} says the battery is good, and that is all there is to say about it.`);
  const once = lines((name) => `${name} says the battery lasted 20 hours, ${'and that is all there is to say about it, '.repeat(5)}`);
  const thrice = 'The battery lasted 31 hours at half volume, 24 hours at full volume and 11 hours with the light on.';

  assert.ok(about('battery', [...said, ...STORY, TESTED], 700).includes(TESTED));
  assert.ok(about('battery', [...once, ...STORY, thrice, ...STORY], 700).includes(thrice));
});

test('a row of figures counts for no more than a sentence that has some and says more', () => {
  const row = 'Battery 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20';
  const said = 'The battery life was 31 hours on day 1, 30 on day 9 and 28 on day 300.';

  assert.ok(about('battery life', [row, ...STORY, said, ...STORY], 400).includes(said));
});

test('a part that answers comes before ones that share a word and are full of figures', () => {
  const deals = lines((name) => `The ${name} battery pack with a year of support: 20 W for $49, 45 W for $79, 65 W for $99, 100 W for $149 and 140 W for $199.`);
  const answers = [
    'After a year of daily use the battery had lost a tenth of its capacity.',
    'The capacity of the battery is far below what the box says, all year long.',
    'A cold battery gives half its capacity at that time of the year.',
  ];
  const page = [...deals, ...answers.flatMap((answer) => [...STORY, answer])];

  // Nothing on the page says "fade".
  for (const query of ['battery capacity', 'battery capacity fade', 'battery capacity after a year']) {
    const given = about(query, page, 1_200);
    for (const answer of answers) assert.ok(given.includes(answer), `${query}: ${given}`);
  }
});

test('figures that have nothing to do with the question are left out', () => {
  const sizes = Array.from({ length: 30 }, (_, i) => `${i}1 ${i}2 ${i}3 ${i}4 ${i}5 ${i}6 ${i}7 ${i}8 ${i}9 ${i}0 kg`);
  const answer = 'Nobody measured how loud the speaker is.';

  const given = about('loud speaker', [...sizes, ...STORY, answer], 4_000);

  assert.ok(given.includes(answer), given);
  assert.doesNotMatch(given, /kg/);
});

test('room too small for the next best part goes to a smaller one', () => {
  const tests = [31, 32].map((hours) => `The battery lasted ${hours} hours ${'and nobody could say why '.repeat(10)}`);

  const given = about('battery hours', ['Battery: 9', 'x'.repeat(290), ...tests], 330);

  assert.match(given, /^Battery: 9\n…\nThe battery lasted 31 hours/);
});

test('a word is found in its other forms, a short one only as itself', () => {
  for (const [query, said] of [
    ['price', 'The pricing starts high.'],
    ['noise', 'The fan is noisy at night.'],
    ['charging', 'It took an hour to charge.'],
    ['batteries', 'The battery is sealed.'],
    ['TV', 'It ran a TV all evening.'],
    ['5G', 'There is no 5G here.'],
  ]) {
    assert.ok(about(query, [...STORY, said, ...STORY], 700).includes(said), query);
  }
  assert.equal(passagesFor('lab', [...STORY, 'The label is hard to read.'].join('\n'), 700), null);
});

test('a number is found however it is written, and only as itself', () => {
  for (const [query, said] of [
    ['$1999', 'Now $1,999 at the shop.'],
    ['1,999.00', 'Now 1999 dollars at the shop.'],
    ['4.8 W', 'It draws 4.8W on standby.'],
    ['677Wh', 'It holds 677 Wh.'],
    ['1000', 'Sizes in Wh: 750,1000,1250.'],
    ['WH-1000XM6', 'It is the WH-1000XM6.'],
    ['AC180', 'It is the AC180P.'],
  ]) {
    assert.ok(about(query, [...STORY, said, ...STORY], 700).includes(said), query);
  }
  for (const [query, said] of [
    ['1999', 'Now $19,995.'],
    ['4.8 W', 'It draws 4 W, or 8 W.'],
    ['XM6', 'It is 6 years old.'],
    ['WH1000', 'Now $1,000.'],
    ['WH-1000XM6', 'Now $1,000, or 100 a month.'],
    ['1000 W', 'It is the WH-1000XM6.'],
    ['AC180', 'It is the AC1800.'],
  ]) {
    assert.equal(passagesFor(query, [...STORY, said].join('\n'), 700), null, query);
  }
});

test('a year and the time of a comment are no figures, an amount that looks like a year is one', () => {
  const comments = Array.from({ length: 30 }, (_, i) => `Reply from reader ${'abcdefghijklmnopqrstuvwxyzABCD'[i]}, 2026 at 10:${10 + i}, edited 2026 at 11:${10 + i}, since 2019: thanks for the draw, very much appreciated by all of us here at home.`);

  for (const measured of ['It draws 4.8 W.', 'It draws 2000W.', 'To draw a crowd it costs $1999.', 'It draws 2,048 Wh a day.']) {
    assert.ok(about('draw', [...comments, ...STORY, measured], 650).includes(measured), measured);
  }
});

test('text without spaces is cut into parts too', () => {
  assert.ok(about('battery', `${'あ'.repeat(5_000)}battery${'い'.repeat(5_000)}`, 400).includes('battery'));
});

test('a part stands under the headings of its section, so its figures belong to the right product', () => {
  const product = (name: string, wh: string, story: string[]) => [`## ${name}`, ...story.slice(0, 5), '### Specs', ...story.slice(5, 10), 'Warranty 5 years', `Usable capacity ${wh} Wh`, ...story.slice(10)];
  const page = ['# The best power stations', ...product('Acme 3000', '2,610', STORY.slice(0, 20)), ...product('Zenith 2', '1,480', STORY.slice(20))];

  const given = about('usable capacity warranty', page, 1_000);

  const [, acme, zenith] = given.split(/^## /m);
  assert.match(acme, /^Acme 3000\n…\n### Specs\n…\n[^#…]*Warranty 5 years[^#…]*2,610 Wh/);
  assert.match(zenith, /^Zenith 2\n…\n### Specs\n…\n[^#…]*Warranty 5 years[^#…]*1,480 Wh/);
  assert.doesNotMatch(given, /# The best power stations/);
});

test('a part from the middle of a paragraph stands on a line of its own', () => {
  const paragraph = [...STORY.slice(0, 10), TESTED, ...STORY.slice(10, 20)].join(' ');

  assert.match(about('battery', ['## Acme 3000', paragraph, ...STORY], 700), /^## Acme 3000\n…\nOur reporter[^\n]* In our lab test the battery lasted 31 hours[^\n]*\n…$/);
});

test('what is left out between a heading and a part under it is marked too', () => {
  const page = (between: string[]) => [...STORY, '## Acme 3000', ...between, 'The price is $999.', ...STORY];

  assert.match(about('price', page([...STORY.slice(0, 5), '**Zenith 2**', ...STORY.slice(5, 9)]), 500), /^…\n## Acme 3000\n…\n[^#…]*The price is \$999\./);
  assert.match(about('price', page([]), 500), /## Acme 3000\nThe price is \$999\./);
});

test('a heading is given once for all the parts under it, and none for a section left out', () => {
  const page = ['## Acme 3000', ...STORY.slice(0, 5), COMPLAINT, ...STORY.slice(5, 15), 'One owner got a refund.', ...STORY.slice(15, 20), '## Zenith 2', ...STORY];

  const given = about('owner', page, 1_500);

  assert.equal(given.split('## Acme 3000').length - 1, 1, given);
  assert.ok(given.includes(COMPLAINT) && given.includes('One owner got a refund.'), given);
  assert.doesNotMatch(given, /Zenith/);

  const atTheTop = about('owner', ['## Acme 3000', COMPLAINT, ...STORY.slice(0, 15), 'One owner got a refund.', ...STORY.slice(15)], 1_500);
  assert.match(atTheTop, /^## Acme 3000\nOwners say[^#]*\n…\n[^#]*One owner got a refund\.[^#]*$/);
});

test('on a page with a title for each product the second one is a heading like any other', () => {
  const page = ['# Acme 3000', ...STORY.slice(0, 10), '# Zenith 2', ...STORY.slice(10, 20), 'Noise 45 dB', ...STORY.slice(20)];

  assert.match(about('noise', page, 700), /^…\n# Zenith 2\n[^#]*Noise 45 dB/);
});

test('a heading stays in one piece', () => {
  const page = [...STORY.slice(0, 20), `The battery ${'of the others is not as good '.repeat(9)}as this one is`, '### 1. Acme 3000', ...STORY.slice(20), 'The battery lasted 31 hours.', ...STORY];

  const given = about('battery', page, 900);

  assert.match(given, /as this one is\n### 1\. Acme 3000\n…\n[^#…]*The battery lasted 31 hours\./);
});

test('what stands under a heading is about what the heading says', () => {
  const page = [...STORY.slice(0, 20), '## Noise', ...lines((name) => `${name} heard nothing from the next room.`).slice(0, 12), '## Price', ...STORY.slice(20)];

  const given = about('noise', page, 1_500);

  assert.match(given, /## Noise\n[\s\S]*Dark heard nothing[\s\S]*Derk heard nothing/);
  assert.doesNotMatch(given, /went to H[eiou]rk/);
});

test('a table is about what its head says', () => {
  const table = (head: string) => [`| Model | ${head} |`, '|---|---|', ...lines((name) => `| ${name} | ${head.length} |`)];

  const given = about('fridge runtime', [...table('Price'), ...STORY, ...table('Fridge runtime')], 700);

  assert.ok(given.includes('| Model | Fridge runtime |\n| Aark | 14 |'), given);
  assert.doesNotMatch(given, /Price|\| 5 \|/);
});

test('rows from the middle of a table stand under its head, and what follows the table does not', () => {
  const HEAD = '| Power station | Measured capacity | Fridge runtime |';
  const rows = lines((name) => `| ${name} 2000 | about the same | not measured |`);
  const acme = '| Acme 3000 | 2,610 Wh | 186 hours |';
  const page = ['## All results', HEAD, '| --- | --- | --- |', ...rows.slice(0, 25), acme, ...rows.slice(25), ...STORY, 'Acme was founded in a garage.'];

  const given = about('Acme', page, 1_000);

  assert.ok(given.startsWith(`## All results\n${HEAD}\n…\n| `) && given.includes(acme), given);
  assert.equal(given.split(HEAD).length - 1, 1, given);
  assert.doesNotMatch(given, /---/);
  assert.match(given, / \|\n…\n[^|]*Acme was founded in a garage\.$/);
});

test('an empty row makes no head of the row above it', () => {
  const HEAD = '| Power station | Measured capacity |';
  const rows = lines((name) => `| ${name} 2000 | about the same |`);
  const page = [HEAD, '| --- | --- |', ...rows.slice(0, 10), '| | |', ...rows.slice(10, 20), '| Zenith-2 | about the same |', ...rows.slice(20), '| Acme 3000 | 2,610 Wh |', ...STORY];

  const given = about('Acme', page, 600);

  assert.ok(given.startsWith(`${HEAD}\n…\n| `) && given.includes('| Acme 3000 | 2,610 Wh |'), given);
});

test('of two tables in a row each has its own head only', () => {
  const head = (season: string) => `| Tested in ${season}, ${'in our own lab, '.repeat(15)}| Capacity |`;
  const table = (season: string, name: string) => [head(season), '|---|---|', ...lines((row) => `| ${row} of ${season} | none |`), `| ${name} | 42 Wh |`];
  const page = [...table('spring', 'Acme'), ...table('autumn', 'Zenith')];

  for (const [query, own, other] of [['Acme', 'spring', 'autumn'], ['Zenith', 'autumn', 'spring']]) {
    const given = about(query, page, 620);
    assert.ok(given.includes(`${head(own)}\n…\n| `) && !given.includes(`Tested in ${other}`), `${query}: ${given}`);
  }
});

test('a row stays in one piece, however much stands in it', () => {
  const HEAD = '| Model | Verdict | Capacity |';
  const row = (name: string, wh: string) => `| ${name} | ${'One of the better ones we have had here. '.repeat(18)}| ${wh} Wh |`;
  const page = [HEAD, '|---|---|---|', row('Acme 3000', '2,610'), row('Zenith 2', '1,480'), ...STORY];

  assert.ok(about('Zenith', page, 1_200).includes(`${HEAD}\n…\n${row('Zenith 2', '1,480')}`));
});

test('a page laid out in a table or in a heading is cut like any other', () => {
  for (const [open, close] of [['| ', ' |'], ['## ', '']]) {
    const given = about('battery', `${open}${STORY.join(' ')} ${TESTED} ${STORY.join(' ')}${close}`, 700);

    assert.ok(given.includes(TESTED), given);
  }
});

test('a table without a head, or with one as long as a page, gives its rows alone', () => {
  const rows = [...lines((name) => `| ${name} nothing of note to report here | none |`), '| Acme | 42 Wh |'];
  const wide = `| ${'every word of a page laid out in one table '.repeat(30)}|`;

  for (const table of [rows, ['Not every word before a table is its head.', '|---|---|', ...rows], [wide, '|---|', ...rows]]) {
    const given = about('Acme', table, 400);
    assert.ok(given.includes('| Acme | 42 Wh |') && !given.includes('every word'), given);
  }
});

test('a value stays beside its label', () => {
  const table = ['Weight', '250 g', 'Battery life', '31 hours', 'Charging time', '45 minutes'];

  assert.ok(about('battery life', [...STORY, ...table, ...STORY], 700).includes('Battery life\n31 hours'));
});

test('a part the page repeats is given once, and the lines two parts share stand in both', () => {
  const offer = `Battery pack now $199 ${'with free delivery to every city '.repeat(8)}`.trim();
  const shop = (city: string) => ['Battery pack with a bag $249', ...STORY.slice(0, 2), `Pick it up in ${city}`, ...STORY.slice(2, 5)];

  const given = about('battery pack', [...Array.from({ length: 9 }, () => [offer, ...STORY.slice(0, 5)]).flat(), ...shop('Perth'), ...shop('Cairns')], 2_500);

  assert.ok(given.startsWith(offer), given);
  assert.equal(given.split(offer).length - 1, 1, given);
  assert.equal(given.split('Battery pack with a bag $249').length - 1, 2, given);
});

test('the limit holds, whatever the text is made of', () => {
  const texts = [
    `${STORY.join('\n')}\n${TESTED}`,
    `${STORY.join(' ')} ${TESTED}`,
    'battery 31 '.repeat(2_000),
    `${'battery'.repeat(500)} ${TESTED} ${'y'.repeat(900)}`,
    lines((name) => `battery 31\n${name}${'x'.repeat(290)}`).join('\n'),
    lines((name) => `## battery ${name}\n### of ${name}\n${'x'.repeat(290)}\n31 hours`).join('\n'),
    `| battery ${'head '.repeat(50)}|\n|---|\n${lines((name) => `| battery 31 |\n| ${name}${'x'.repeat(285)} |`).join('\n')}`,
  ];
  for (const text of texts) {
    for (const maxChars of [700, 1_000, 4_000]) {
      const { length } = about('battery test hours', text, maxChars);
      assert.ok(length > 0 && length <= maxChars, `${length} of ${maxChars} for ${text.slice(0, 40)}`);
    }
  }
});

test('a page made to be slow to read is not', () => {
  const started = performance.now();
  for (const text of [`${'|'.repeat(60_000)}x`, `|${' -:|'.repeat(15_000)}x`, '| battery '.repeat(6_000), '1.'.repeat(30_000), 'battery\n'.repeat(7_500)]) {
    passagesFor('battery', text, 4_000);
  }
  assert.ok(performance.now() - started < 1_000);
});
