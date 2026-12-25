/**
 * The edition home's layout. The site has no layout harness (the page was
 * measured in Chromium at 1280, 834 and 390px), so these guard the markup
 * order and the declarations that keep games on the first screen, every
 * column's first ticket in line, words whole and motion opt-in.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentStyles, cssRule, mediaBlock, readSource, withoutMotionBlocks } from '../../lib/source-test.ts';

const home = readSource('../components/listing/EditionHome.astro');
const boardSource = readSource('../components/listing/GamesBoard.astro');
const board = componentStyles(boardSource);
const sports = componentStyles(readSource('../components/listing/SportsIndex.astro'));
const masthead = componentStyles(readSource('../components/listing/Masthead.astro'));
const postCard = componentStyles(readSource('../components/listing/PostCard.astro'));

test('the home runs masthead, games board, Offers, Guides and articles, then Sports', () => {
  const sections = ['<Masthead', '<GamesBoard', '<OfferBoard layout="home" placement="home"', 'id="guides"', '<SportsIndex'];
  const positions = sections.map((section) => home.indexOf(section, home.indexOf('<ListingPage>')));
  assert.ok(positions.every((position) => position > 0), `every section is on the home: ${sections.join(', ')}`);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  assert.doesNotMatch(home, /<OfferBoard[^>]*\bsport=/, 'the home board covers every sport, so its stubs stay neutral');
  assert.ok(
    boardSource.indexOf('id="games"') < boardSource.indexOf('data-games-board'),
    'the games board opens with its Upcoming previews heading',
  );
});

test('the home leaves out the Upcoming previews section, heading and all, when it has no upcoming previews', () => {
  assert.match(home, /\{listing\.upcoming\.length > 0 && <GamesBoard /);
  assert.doesNotMatch(home + boardSource, /EmptyPanel|No upcoming previews|slot name="empty"/);
});

test('the masthead band never widens the page, even while its highlight slaps in', () => {
  assert.match(withoutMotionBlocks(masthead), /overflow-x:\s*clip/);
});

test('the games board runs three day columns, two on tablets and one on phones', () => {
  assert.match(cssRule(board, '.board'), /grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(mediaBlock(board, 1020, '.board'), /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(mediaBlock(board, 640, '.board'), /grid-template-columns:\s*minmax\(0, 1fr\)/);
});

test('a day heading is one row tall enough for its marker, so every first ticket lines up', () => {
  const head = cssRule(board, '.day-head');
  assert.match(head, /box-sizing:\s*content-box/, 'the min-height is the row itself, not the row less its rule and padding');
  assert.match(head, /min-height:\s*24px/);
  assert.match(head, /align-items:\s*center/);
  const marker = cssRule(board, '.marker');
  assert.match(marker, /margin-left:\s*auto/, 'the marker sits at the row\'s right, never on a row of its own');
  assert.match(marker, /white-space:\s*nowrap/);
  assert.match(marker, /font:\s*800 var\(--text-label-sm\) \/ 1\.2/, 'an 11px label at 1.2 with 3px padding and a 2px border is under 24px');
  assert.match(marker, /padding:\s*3px 7px/);
});

test("a card's edition tag follows its eyebrow at the row's start, whether it fits beside it or wraps under it", () => {
  assert.doesNotMatch(postCard, /justify-content:\s*(?:space-between|flex-end|end)|margin-(?:left|inline-start):\s*auto/);
});

test('names and headings on the home never break inside a word', () => {
  assert.match(cssRule(board, '.weekday'), /white-space:\s*nowrap/);
  assert.match(cssRule(board, '.date'), /white-space:\s*nowrap/);
  const unconfirmed = cssRule(board, '.weekday[data-unconfirmed]');
  assert.match(unconfirmed, /white-space:\s*normal/, "'Start to be confirmed' may wrap between its words");
  const name = cssRule(sports, '.name');
  for (const declaration of [/overflow-wrap:\s*normal/, /word-break:\s*normal/, /hyphens:\s*manual/]) assert.match(name, declaration);
  assert.doesNotMatch(board + sports, /overflow-wrap:\s*(?:anywhere|break-word)|word-break:\s*break-all/);
});

test('sports run three or four across, two on tablets with a lone last card spanning the row, and one on phones', () => {
  assert.match(cssRule(sports, ".sports[data-columns='3']"), /--sports-columns:\s*3/);
  assert.match(cssRule(sports, ".sports[data-columns='4']"), /--sports-columns:\s*4/);
  assert.match(mediaBlock(sports, 1020, '.sports'), /--sports-columns:\s*2/);
  assert.match(mediaBlock(sports, 640, '.sports'), /--sports-columns:\s*1/);
  assert.match(sports, /@media \(min-width: 641px\) and \(max-width: 1020px\) \{\s*\.sport:last-child:nth-child\(odd\) \{\s*grid-column: 1 \/ -1;/);
});

test('picks rise, cards lift and the highlight slaps in only when the visitor allows motion', () => {
  for (const [name, css] of Object.entries({ board, sports, masthead, postCard })) {
    const still = withoutMotionBlocks(css);
    assert.doesNotMatch(still, /\banimation(?:-[a-z]+)?:|\btransition:/, `${name} moves outside a no-preference block`);
    assert.doesNotMatch(still, /:hover\s*\{[^}]*transform:/, `${name} lifts on hover outside a no-preference block`);
  }
  assert.match(board, /animation:\s*games-rise/);
  assert.match(masthead, /animation:\s*masthead-slap/);
});
