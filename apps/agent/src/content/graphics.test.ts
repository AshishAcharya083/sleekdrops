import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  articleGraphicMenu,
  CALLOUT_TONES,
  GRAPHIC_FENCE,
  GRAPHIC_TYPES,
  graphicBlockMarkdown,
  graphicBlocks,
  graphicMenuText,
  graphicProblems,
  graphicTexts,
  graphicTypesFor,
  graphicTypesOffered,
  graphicTypesOn,
  ILLUSTRATIVE_LABEL,
  IMPLIED_CHANCE_LABEL,
  isIllustrative,
  mapOutsideGraphicBlocks,
  numbersIn,
  openingTakeawayPoints,
  parseGraphic,
  PROGRESSION_KIND_SPORTS,
  PROGRESSION_KINDS,
  SCORE_SCALE,
  SURFACE_SPORTS,
  SURFACES,
  rewriteGraphicBlocks,
  rewriteGraphicTexts,
  takeawaysAsList,
} from './graphics.js';
import type { GraphicCheckContext, GraphicEvidence, GraphicPlatform } from './graphics.js';
import type { ComplianceContext } from './compliance.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';

// The literals and blocks below are pinned the same way by
// apps/peakodds/src/lib/graphic-spec.test.ts and apps/sleekdrops/src/lib/graphic-spec.test.ts,
// so a change here fails until each site's mirror matches ([repo.mirrored-code]).

test('the graphic fence, labels, closed sets and score scale are the ones both sites mirror', () => {
  assert.equal(GRAPHIC_FENCE, 'graphic');
  assert.equal(ILLUSTRATIVE_LABEL, 'Illustrative figures');
  assert.equal(IMPLIED_CHANCE_LABEL, 'Chance implied by the odds');
  assert.equal(SCORE_SCALE, 5);
  assert.deepEqual(CALLOUT_TONES, ['note', 'tip', 'warning']);
  assert.deepEqual(PROGRESSION_KINDS, ['worm', 'manhattan', 'scoring-worm', 'xg-race']);
  assert.deepEqual(PROGRESSION_KIND_SPORTS, {
    worm: ['Cricket'],
    manhattan: ['Cricket'],
    'scoring-worm': ['AFL', 'NRL', 'Rugby Union', 'Basketball'],
    'xg-race': ['Football'],
  });
  assert.deepEqual(SURFACES, ['wagon-wheel', 'pitch-map', 'shot-map', 'shot-chart', 'serve-placement']);
  assert.deepEqual(SURFACE_SPORTS, {
    'wagon-wheel': ['Cricket'],
    'pitch-map': ['Cricket'],
    'shot-map': ['Football'],
    'shot-chart': ['Basketball'],
    'serve-placement': ['Tennis'],
  });
});

test('PunterGang draws the general graphics and its own three, and SleekDrops key takeaways and its own six', () => {
  assert.deepEqual(graphicTypesOn('peakodds'), [
    'key-takeaways',
    'stat-tiles',
    'bar-chart',
    'comparison',
    'steps',
    'worked-example',
    'callout',
    'implied-chance-bar',
    'progression-chart',
    'surface-placement',
  ]);
  assert.deepEqual(graphicTypesOn('sleekdrops'), [
    'key-takeaways',
    'spec-comparison',
    'score-bars',
    'value-chart',
    'pros-cons',
    'who-its-for',
    'price-snapshot',
  ]);
});

test('the sport graphics are offered only for sports they can be drawn for', () => {
  assert.deepEqual(graphicTypesFor('peakodds', 'Golf'), graphicTypesOn('peakodds').slice(0, 8));
  assert.deepEqual(graphicTypesFor('peakodds', 'Cricket'), graphicTypesOn('peakodds'));
  assert.deepEqual(graphicTypesFor('sleekdrops'), graphicTypesOn('sleekdrops'));
  assert.ok(graphicTypesFor('peakodds', 'Tennis').includes('surface-placement'));
  assert.ok(!graphicTypesFor('peakodds', 'Tennis').includes('progression-chart'));
  assert.ok(graphicTypesFor('peakodds', 'AFL').includes('progression-chart'));
  assert.ok(!graphicTypesFor('peakodds', 'AFL').includes('surface-placement'));
  assert.ok(!graphicTypesFor('peakodds', null).includes('progression-chart'));
});

test('each catalogue entry gives a writer its type, data schema, description, platforms and sports', () => {
  for (const entry of GRAPHIC_TYPES) {
    assert.deepEqual(Object.keys(entry).sort(), ['data', 'description', 'platforms', 'sports', 'type'], entry.type);
    assert.ok(entry.description.length > 0, entry.type);
    assert.equal(typeof entry.data.safeParse, 'function', entry.type);
  }
  const progression = GRAPHIC_TYPES.find((entry) => entry.type === 'progression-chart');
  assert.deepEqual(progression?.sports, ['AFL', 'NRL', 'Cricket', 'Football', 'Rugby Union', 'Basketball']);
  assert.equal(GRAPHIC_TYPES.find((entry) => entry.type === 'callout')?.sports, 'all');
});

test('a writer is told the orientation of each playing area in the words the sites draw from', () => {
  const description = GRAPHIC_TYPES.find((entry) => entry.type === 'surface-placement')?.description ?? '';
  for (const line of [
    'x and y are in 0..1 inclusive. x runs left to right and y top to bottom, as the drawing is seen:',
    "- wagon-wheel: the ground from above, batter at (0.5, 0.5), bowler's end towards y=0. A mark is where the shot finished.",
    "- pitch-map: the strip seen from behind the bowler, y=0 at the bowler's popping crease, y=1 at the batter's stumps, x=0.5 on middle stump. A mark is where the ball pitched.",
    '- shot-map: the attacking half, goal centred at the top (y=0), halfway line at y=1. A mark is where the shot was taken.',
    '- shot-chart: a half court, basket centred at the top (y=0), halfway line at y=1.',
    "- serve-placement: the receiver's service boxes seen from behind the server, service line at y=0, net at y=1, centre service line at x=0.5.",
  ]) {
    assert.ok(description.split('\n').includes(line), line);
  }
});

test('a worked example, or any graphic with an assumption, is illustrative', () => {
  assert.equal(isIllustrative({ type: 'worked-example', assumptions: [] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: ['A 70-minute player is assumed.'] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: [] }), false);
});

// ------------------------------------------------------------------ the pinned blocks

const PUNTERGANG_BLOCKS = {
  'key-takeaways': {
    type: 'key-takeaways',
    title: 'Key takeaways',
    alt: 'Two takeaways from the preview.',
    sources: [{ label: 'Research notes' }],
    assumptions: [],
    data: { points: ['The Swans have won four of their last five.', 'Rain is forecast for the second half.'] },
  },
  'stat-tiles': {
    type: 'stat-tiles',
    title: 'The season so far',
    alt: 'Swans 14 wins, 82 points a game.',
    sources: [{ label: 'AFL Tables', url: 'https://afltables.com/afl/seas/2026.html' }],
    assumptions: [],
    data: { tiles: [{ label: 'Wins', value: 14 }, { label: 'Points a game', value: 82, unit: 'pts', note: 'Home and away' }] },
  },
  'bar-chart': {
    type: 'bar-chart',
    title: 'Runs after 20 overs',
    alt: 'Team A 176, Team B 172.',
    sources: [{ label: 'ESPNcricinfo', url: 'https://www.espncricinfo.com/series/scorecard' }],
    assumptions: [],
    data: { unit: 'runs', bars: [{ label: 'Team A', value: 176 }, { label: 'Team B', value: 172 }] },
  },
  comparison: {
    type: 'comparison',
    title: 'Head to head',
    alt: 'Swans and Lions compared on form and travel.',
    sources: [{ label: 'AFL Tables', url: 'https://afltables.com/afl/seas/2026.html' }],
    assumptions: [],
    data: { columns: ['Swans', 'Lions'], rows: [{ label: 'Last five', values: ['W W L W W', 'L W L L W'] }] },
  },
  steps: {
    type: 'steps',
    title: 'How the window works',
    alt: 'The window opens, deals are lodged, then it shuts.',
    sources: [{ label: 'Premier League', url: 'https://www.premierleague.com/news/transfer-window' }],
    assumptions: [],
    data: { steps: [{ label: 'Window opens', when: '1 January' }, { label: 'Window shuts', detail: 'Deals lodged late may still clear.' }] },
  },
  'worked-example': {
    type: 'worked-example',
    title: 'What a $10 bet returns',
    alt: 'A $10 bet at 1.85 returns $18.50.',
    sources: [{ label: 'PunterGang' }],
    assumptions: ['A $10 stake at odds of 1.85 is made up for the example.'],
    data: { lines: [{ label: 'Stake times odds', working: '$10 × 1.85' }], result: '$18.50 back, $8.50 of it profit' },
  },
  callout: {
    type: 'callout',
    title: 'Before you bet',
    alt: 'Set a limit before you bet.',
    sources: [{ label: 'PunterGang' }],
    assumptions: [],
    data: { tone: 'warning', text: 'Set a deposit limit before you bet.' },
  },
  'implied-chance-bar': {
    type: 'implied-chance-bar',
    title: 'Swans v Lions, head to head',
    alt: 'Swans 1.85, Lions 2.05.',
    sources: [{ label: 'Odds Example', url: 'https://odds.example.com/afl/swans-lions' }],
    assumptions: [],
    data: {
      seenAt: '2026-12-24T19:30:00+11:00',
      timeZone: 'Australia/Sydney',
      selections: [{ label: 'Swans', decimalOdds: 1.85 }, { label: 'Lions', decimalOdds: 2.05 }],
    },
  },
  'progression-chart': {
    type: 'progression-chart',
    title: 'The run chase',
    alt: 'Team A and Team B over by over.',
    sources: [{ label: 'ESPNcricinfo', url: 'https://www.espncricinfo.com/series/scorecard' }],
    assumptions: [],
    data: {
      sport: 'Cricket',
      kind: 'worm',
      periodLabel: 'Over',
      series: [{ label: 'Team A', values: [8, 6, 12] }, { label: 'Team B', values: [4, 11, 9] }],
      markers: [{ series: 1, period: 2, label: 'Wicket' }],
    },
  },
  'surface-placement': {
    type: 'surface-placement',
    title: 'Where the ball pitched',
    alt: 'Three balls, two on a good length.',
    sources: [{ label: 'ESPNcricinfo', url: 'https://www.espncricinfo.com/series/scorecard' }],
    assumptions: [],
    data: {
      sport: 'Cricket',
      surface: 'pitch-map',
      marks: [{ x: 0.5, y: 0.6, outcome: 'Dot' }, { x: 0.45, y: 0.62, outcome: 'Dot' }, { x: 0.52, y: 1, outcome: 'Wicket', label: 'Bowled' }],
    },
  },
};

const SLEEKDROPS_BLOCKS = {
  'key-takeaways': PUNTERGANG_BLOCKS['key-takeaways'],
  'spec-comparison': {
    type: 'spec-comparison',
    title: 'Specs side by side',
    alt: 'Go 2 and Splash compared on battery.',
    sources: [{ label: 'Wavecast', url: 'https://wavecast.example.com/go-2' }],
    assumptions: [],
    data: { products: ['Wavecast Go 2', 'Splash'], rows: [{ label: 'Battery', values: ['20 h', '12 h'] }] },
  },
  'score-bars': {
    type: 'score-bars',
    title: 'Our scores',
    alt: 'Sound 3.8, battery 4.6.',
    sources: [{ label: 'SleekDrops review' }],
    assumptions: [],
    data: { product: 'Wavecast Go 2', scores: [{ label: 'Sound', score: 3.8 }, { label: 'Battery', score: 4.6 }] },
  },
  'value-chart': {
    type: 'value-chart',
    title: 'Price against our score',
    alt: 'Three speakers by price and score.',
    sources: [{ label: 'Retailer', url: 'https://retailer.example.com/speakers' }],
    assumptions: [],
    data: {
      date: '2026-12-24',
      currency: 'AUD',
      items: [
        { product: 'Wavecast Go 2', price: 139, score: 4.4 },
        { product: 'Splash', price: 99, score: 3.6 },
        { product: 'Boom Mini', price: 179, score: 4.1 },
      ],
    },
  },
  'pros-cons': {
    type: 'pros-cons',
    title: 'Pros and cons',
    alt: 'Loud for its size, but the bass is thin.',
    sources: [{ label: 'SleekDrops review' }],
    assumptions: [],
    data: { pros: ['Loud for its size'], cons: ['Thin bass'] },
  },
  'who-its-for': {
    type: 'who-its-for',
    title: "Who it's for",
    alt: 'Good for the beach, not for parties.',
    sources: [{ label: 'SleekDrops review' }],
    assumptions: [],
    data: { goodFor: ['Beach days'], notFor: ['Big parties'] },
  },
  'price-snapshot': {
    type: 'price-snapshot',
    title: 'What it costs',
    alt: 'Wavecast Go 2 at Retailer.',
    sources: [{ label: 'Retailer', url: 'https://retailer.example.com/wavecast-go-2' }],
    assumptions: [],
    data: { date: '2026-12-24', currency: 'AUD', prices: [{ retailer: 'Retailer', price: 139, note: 'Free delivery' }] },
  },
};
const takeaways = PUNTERGANG_BLOCKS['key-takeaways'];
const chance = PUNTERGANG_BLOCKS['implied-chance-bar'];
const worm = PUNTERGANG_BLOCKS['progression-chart'];
const pitchMap = PUNTERGANG_BLOCKS['surface-placement'];

/** Blocks neither side accepts on PunterGang, by what is wrong with them. */
const PUNTERGANG_REFUSED: Record<string, unknown> = {
  'not JSON': '{"type": ',
  'an unknown type': { ...takeaways, type: 'pie-chart' },
  'an extra top-level key': { ...takeaways, html: '<b>Bet now</b>' },
  'no source': { ...takeaways, sources: [] },
  'a source that is not https': { ...takeaways, sources: [{ label: 'Blog', url: 'http://blog.example.com/' }] },
  'HTML in its text': { ...takeaways, data: { points: ['<b>Lock</b> it in', 'Fine'] } },
  'a seenAt without an offset': { ...chance, data: { ...chance.data, seenAt: '2026-12-24T19:30:00' } },
  'a time zone that is not an IANA name': { ...chance, data: { ...chance.data, timeZone: '+11:00' } },
  'odds that show as 1.00': { ...chance, data: { ...chance.data, selections: [{ label: 'Swans', decimalOdds: 1.004 }] } },
  'odds quoted to three places': { ...chance, data: { ...chance.data, selections: [{ label: 'Swans', decimalOdds: 1.855 }] } },
  'a kind that does not fit its sport': { ...worm, data: { ...worm.data, sport: 'Football' } },
  'series of different lengths': { ...worm, data: { ...worm.data, series: [worm.data.series[0], { label: 'Team B', values: [4, 11] }] } },
  'a marker outside the chart': { ...worm, data: { ...worm.data, markers: [{ series: 0, period: 3, label: 'Wicket' }] } },
  'a mark outside 0..1': { ...pitchMap, data: { ...pitchMap.data, marks: [{ x: 1.2, y: 0.5, outcome: 'Dot' }] } },
  'a surface that does not fit its sport': { ...pitchMap, data: { ...pitchMap.data, surface: 'shot-map' } },
  'a worked example with no assumptions': { ...PUNTERGANG_BLOCKS['worked-example'], assumptions: [] },
  'a SleekDrops type': SLEEKDROPS_BLOCKS['score-bars'],
};
const scores = SLEEKDROPS_BLOCKS['score-bars'];
const snapshot = SLEEKDROPS_BLOCKS['price-snapshot'];
const specs = SLEEKDROPS_BLOCKS['spec-comparison'];

/** Blocks neither side accepts on SleekDrops, by what is wrong with them. */
const SLEEKDROPS_REFUSED: Record<string, unknown> = {
  'not JSON': '{"type": ',
  'an unknown type': { ...scores, type: 'pie-chart' },
  'an extra top-level key': { ...scores, html: '<b>Buy now</b>' },
  'no source': { ...scores, sources: [] },
  'a score above 5': { ...scores, data: { ...scores.data, scores: [{ label: 'Sound', score: 7.6 }, { label: 'Battery', score: 4.6 }] } },
  'a price with no date': { ...snapshot, data: { currency: 'AUD', prices: snapshot.data.prices } },
  'a price with a currency that is not a code': { ...snapshot, data: { ...snapshot.data, currency: 'A$' } },
  'a row without a value for each product': { ...specs, data: { ...specs.data, rows: [{ label: 'Battery', values: ['20 h'] }] } },
  'a PunterGang type': PUNTERGANG_BLOCKS['stat-tiles'],
};

/** Whether a fence body is a block the platform's site draws, the agent's side of each site's parseGraphicBlock. */
function drawnOn(platform: GraphicPlatform, block: unknown): boolean {
  const body = typeof block === 'string' ? block : JSON.stringify(block);
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return false;
  }
  const parsed = parseGraphic(value);
  return parsed.ok && graphicTypesOn(platform).includes(parsed.graphic.type);
}

test('one block of each type a site draws passes the catalogue', () => {
  assert.deepEqual(Object.keys(PUNTERGANG_BLOCKS), graphicTypesOn('peakodds'));
  assert.deepEqual(Object.keys(SLEEKDROPS_BLOCKS), graphicTypesOn('sleekdrops'));
  for (const [type, block] of Object.entries(PUNTERGANG_BLOCKS)) assert.equal(drawnOn('peakodds', block), true, type);
  for (const [type, block] of Object.entries(SLEEKDROPS_BLOCKS)) assert.equal(drawnOn('sleekdrops', block), true, type);
});

test('a block that breaks the contract is refused on the site it was written for', () => {
  for (const [what, block] of Object.entries(PUNTERGANG_REFUSED)) assert.equal(drawnOn('peakodds', block), false, what);
  for (const [what, block] of Object.entries(SLEEKDROPS_REFUSED)) assert.equal(drawnOn('sleekdrops', block), false, what);
});

// ------------------------------------------------------------------ parsing

const problemsOf = (value: unknown): string[] => {
  const parsed = parseGraphic(value);
  return parsed.ok ? [] : parsed.problems;
};

test('a graphic is refused naming the field it breaks', () => {
  assert.deepEqual(problemsOf({ ...takeaways, type: 'pie-chart' }), [
    "type: Invalid enum value. Expected 'key-takeaways' | 'stat-tiles' | 'bar-chart' | 'comparison' | 'steps' | 'worked-example' | 'callout' | 'implied-chance-bar' | 'progression-chart' | 'surface-placement' | 'spec-comparison' | 'score-bars' | 'value-chart' | 'pros-cons' | 'who-its-for' | 'price-snapshot', received 'pie-chart'",
  ]);
  assert.deepEqual(problemsOf({ ...takeaways, html: '<b>Bet now</b>' }), ['html: is not a field of this graphic']);
  assert.deepEqual(problemsOf({ ...takeaways, data: { ...takeaways.data, colour: 'red' } }), ['data.colour: is not a field of this graphic']);
  assert.deepEqual(problemsOf({ ...takeaways, sources: [] }), ['sources: Array must contain at least 1 element(s)']);
  assert.deepEqual(problemsOf({ ...takeaways, sources: [{ label: 'Blog', url: 'http://blog.example.com/' }] }), [
    'sources.0.url: must be an https URL',
  ]);
  assert.deepEqual(problemsOf({ ...takeaways, data: { points: ['<b>Lock</b> it in', 'Fine'] } }), ['data.points.0: must be plain text, not HTML']);
  assert.deepEqual(problemsOf({ ...takeaways, data: { points: ['a', 'b', 'c', 'd', 'e', 'f'] } }), [
    'data.points: Array must contain at most 5 element(s)',
  ]);
  assert.deepEqual(problemsOf({ ...takeaways, alt: undefined }), ['alt: Required']);
  assert.deepEqual(problemsOf({ ...PUNTERGANG_BLOCKS['worked-example'], assumptions: [] }), [
    'assumptions: must state at least one assumption, because a worked example is made up',
  ]);
});

test('a sport graphic is refused off its sport, and its markers and marks must sit on the chart', () => {
  assert.deepEqual(problemsOf(PUNTERGANG_REFUSED['a kind that does not fit its sport']), ['data.kind: a worm fits only Cricket, not Football']);
  assert.deepEqual(problemsOf(PUNTERGANG_REFUSED['series of different lengths']), [
    'data.series.1.values: must hold one value for each of the 3 periods, as the first series does',
  ]);
  assert.deepEqual(problemsOf(PUNTERGANG_REFUSED['a marker outside the chart']), [
    'data.markers.0.period: must name a period by its position, from 0 to 2',
  ]);
  assert.deepEqual(problemsOf(PUNTERGANG_REFUSED['a surface that does not fit its sport']), [
    'data.surface: a shot-map fits only Football, not Cricket',
  ]);
  assert.deepEqual(problemsOf(PUNTERGANG_REFUSED['a mark outside 0..1']), ['data.marks.0.x: Number must be less than or equal to 1']);
});

test('odds need the time they were seen with its offset and an IANA time zone, and shop prices a day and currency', () => {
  assert.deepEqual(problemsOf(PUNTERGANG_REFUSED['a seenAt without an offset']), [
    'data.seenAt: must be the time the price was seen with its UTC offset, such as 2026-12-24T19:30:00+11:00',
  ]);
  assert.deepEqual(problemsOf(PUNTERGANG_REFUSED['a time zone that is not an IANA name']), [
    'data.timeZone: must be an IANA time zone such as Australia/Sydney',
  ]);
  assert.deepEqual(problemsOf(SLEEKDROPS_REFUSED['a price with no date']), ['data.date: Required']);
  assert.deepEqual(problemsOf({ ...snapshot, data: { ...snapshot.data, date: '2026-02-30' } }), [
    'data.date: must be the day the price was seen, as YYYY-MM-DD',
  ]);
  assert.deepEqual(problemsOf(SLEEKDROPS_REFUSED['a score above 5']), ['data.scores.0.score: Number must be less than or equal to 5']);
});

test('numbers glued to a letter before them are names, not figures', () => {
  assert.deepEqual(numbersIn('IP67, T20 and the Galaxy S24'), []);
  assert.deepEqual(numbersIn('A$1,299 for 20h, +0.08 goals and 47%'), [1299, 20, 0.08, 47]);
  assert.deepEqual(numbersIn('A$1,200, down from A$1,299.'), [1200, 1299]);
});

// ------------------------------------------------------------------ blocks in a body

const fenced = (graphic: unknown): string => ['```graphic', JSON.stringify(graphic, null, 2), '```'].join('\n');

test('every graphic block in a body is found, and one left open is reported', () => {
  const body = ['Intro.', fenced(takeaways), '', '```ts', 'code', '```', '', '```graphic', '{}'].join('\n');
  const blocks = graphicBlocks(body);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].line, 2);
  assert.deepEqual(JSON.parse(blocks[0].json ?? ''), takeaways);
  assert.equal(blocks[1].json, null);
});

test('a graphic fenced any other way a markdown processor would read is refused, not skipped', () => {
  const json = JSON.stringify(takeaways);
  for (const opening of ['~~~graphic', '  ```graphic', '- ```graphic', '> ```graphic', '````graphic', '``` graphic']) {
    const closing = opening.includes('~') ? '~~~' : opening.includes('````') ? '````' : '```';
    assert.deepEqual(
      graphicProblems([opening, json, closing].join('\n'), sleekdrops()),
      ['graphic 1 (line 1): must open with a line of exactly ```graphic, outside any list or quote'],
      opening,
    );
  }
  assert.deepEqual(graphicBlocks('```graphics\n{}\n```'), []);
});

test('a graphic fenced inside nested lists and quotes is refused, not skipped', () => {
  const json = JSON.stringify(takeaways);
  for (const opening of ['- - ```graphic', '- > ```graphic', '1. > ```graphic']) {
    assert.deepEqual(
      graphicProblems(['Intro.', opening, json, '```'].join('\n'), sleekdrops()),
      ['graphic 1 (line 2): must open with a line of exactly ```graphic, outside any list or quote'],
      opening,
    );
  }
});

test('a graphic whose fence spells graphic with escapes or character references is refused, not skipped', () => {
  const json = JSON.stringify(takeaways);
  for (const opening of ['```&#103;raphic', '~~~gr&#x61;phic', '```\\graphic']) {
    const closing = opening.startsWith('~') ? '~~~' : '```';
    assert.deepEqual(
      graphicProblems([opening, json, closing].join('\n'), sleekdrops()),
      ['graphic 1 (line 1): must open with a line of exactly ```graphic, outside any list or quote'],
      opening,
    );
  }
});

test('a graphic is found on lines ended by a lone carriage return', () => {
  const body = ['Intro.', '- > ```graphic', JSON.stringify(takeaways), '```'].join('\r');
  assert.deepEqual(graphicProblems(body, sleekdrops()), [
    'graphic 1 (line 2): must open with a line of exactly ```graphic, outside any list or quote',
  ]);
  const invented = { ...takeaways, alt: 'Takeaways with 999 in them.' };
  assert.deepEqual(graphicProblems(['Intro.', fenced(invented)].join('\r').replaceAll('\n', '\r'), sleekdrops()), [
    "graphic 1 (line 2): alt quotes 999, which is not in the research notes or the graphic's assumptions",
  ]);
});

// ------------------------------------------------------------------ the publish check

const SCORECARD_URL = 'https://www.espncricinfo.com/series/scorecard';
const PRICE_URL = 'https://odds.example.com/afl/swans-lions';
const SHOP_URL = 'https://retailer.example.com/wavecast-go-2';

const EVIDENCE: GraphicEvidence = {
  summary: 'Four of the last five went the Swans way.',
  facts: [
    { fact: 'Team A made 176 in 20 overs; Team B 172.', sourceUrl: SCORECARD_URL, tier: 'primary', date: '2026-12-01', publisher: 'ESPNcricinfo' },
    { fact: 'Runs per over: Team A 8, 6, 12; Team B 4, 11, 9.', sourceUrl: SCORECARD_URL, tier: 'primary', date: '2026-12-01', publisher: 'ESPNcricinfo' },
  ],
  products: [{ name: 'Wavecast Go 2', brand: 'Wavecast', approxPrice: 'A$139', amazonUrl: null, goSlug: 'wavecast-go-2', notes: '' }],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [
    { product: 'Swans', value: 1.85, currency: 'unknown', retailer: 'Odds Example', dateChecked: '2026-12-24', sourceUrl: PRICE_URL, observedAt: '2026-12-24T19:30:00+11:00' },
    { product: 'Lions', value: 2.05, currency: 'unknown', retailer: 'Odds Example', dateChecked: '2026-12-24', sourceUrl: PRICE_URL, observedAt: '2026-12-24T08:30:00Z' },
    { product: 'Wavecast Go 2', value: 139, currency: 'AUD', retailer: 'Retailer', dateChecked: '2026-12-24', sourceUrl: SHOP_URL },
  ],
  testedClaims: [],
  claims: [],
  competitorNotes: '',
};

function peakodds(sport: string | null): GraphicCheckContext {
  const edition = peakoddsSeed.editions.find((e) => e.id === 'au')!;
  return {
    platform: 'peakodds',
    sport,
    evidence: EVIDENCE,
    compliance: { platform: peakoddsSeed.platform, edition },
    now: new Date('2026-12-24T22:00:00Z'),
  };
}

const SLEEKDROPS_COMPLIANCE: ComplianceContext = {
  platform: { id: 'sleekdrops', name: 'SleekDrops', blockedLinkDomains: [] },
  edition: { complianceFooter: '', currency: 'AUD' },
};

function sleekdrops(ownScores: number[] = []): GraphicCheckContext {
  return { platform: 'sleekdrops', sport: null, evidence: EVIDENCE, compliance: SLEEKDROPS_COMPLIANCE, ownScores };
}

const bars = PUNTERGANG_BLOCKS['bar-chart'];

test('a graphic whose figures all come from the research and cite it passes', () => {
  assert.deepEqual(graphicProblems(fenced(bars), peakodds('Cricket')), []);
  assert.deepEqual(graphicProblems(fenced(worm), peakodds('Cricket')), []);
  assert.deepEqual(graphicProblems(fenced(takeaways), peakodds('AFL')), []);
});

test('a figure in neither the research nor the assumptions is refused, in data and in text', () => {
  const invented = { ...bars, alt: 'Team A 176, Team B 168.', data: { ...bars.data, bars: [bars.data.bars[0], { label: 'Team B', value: 168 }] } };
  assert.deepEqual(graphicProblems(fenced(invented), peakodds('Cricket')), [
    "graphic 1 (line 1): data.bars.1.value 168 is not in the research notes or the graphic's assumptions",
    "graphic 1 (line 1): alt quotes 168, which is not in the research notes or the graphic's assumptions",
  ]);
  const unsure = { ...worm, data: { ...worm.data, series: [{ label: 'Team A', values: [8, 6, 13] }] , markers: [] } };
  assert.deepEqual(graphicProblems(fenced(unsure), peakodds('Cricket')), [
    "graphic 1 (line 1): data.series.0.values.2 13 is not in the research notes or the graphic's assumptions",
  ]);
});

test('a negative figure is grounded by the research or an assumption that states it without its sign', () => {
  const tiles = PUNTERGANG_BLOCKS['stat-tiles'];
  const goalDifference = {
    ...tiles,
    alt: 'Arsenal on a goal difference of -3.',
    sources: [{ label: 'League table', url: SCORECARD_URL }],
    data: { tiles: [{ label: 'Goal difference', value: -3 }] },
  };
  const researched: GraphicCheckContext = {
    ...peakodds('Football'),
    evidence: {
      ...EVIDENCE,
      facts: [{ fact: 'Arsenal sit on a goal difference of -3.', sourceUrl: SCORECARD_URL, tier: 'primary', date: '2026-12-01', publisher: 'League' }],
    },
  };
  assert.deepEqual(graphicProblems(fenced(goalDifference), researched), []);

  const lineMove = {
    ...tiles,
    alt: 'The line moved -2.5 points.',
    sources: [{ label: 'Example line' }],
    assumptions: ['A line move of 2.5 points, for illustration'],
    data: { tiles: [{ label: 'Line move', value: -2.5, unit: 'pts' }] },
  };
  assert.deepEqual(graphicProblems(fenced(lineMove), peakodds('NRL')), []);
  assert.deepEqual(graphicProblems(fenced({ ...lineMove, assumptions: [] }), peakodds('NRL')), [
    "graphic 1 (line 1): data.tiles.0.value -2.5 is not in the research notes or the graphic's assumptions",
    "graphic 1 (line 1): alt quotes 2.5, which is not in the research notes or the graphic's assumptions",
  ]);
});

test('a worked example passes on its stated assumptions, with no research source needed', () => {
  assert.deepEqual(graphicProblems(fenced(PUNTERGANG_BLOCKS['worked-example']), peakodds('Football')), []);
});

test('figures from the research must cite one of its sources, and only its sources', () => {
  const unsourced = { ...bars, sources: [{ label: 'ESPNcricinfo' }] };
  assert.deepEqual(graphicProblems(fenced(unsourced), peakodds('Cricket')), [
    "graphic 1 (line 1): takes figures from the research but cites none of the research's sources by URL",
  ]);
  assert.deepEqual(graphicProblems(fenced({ ...bars, sources: [...bars.sources, { label: 'Blog', url: 'https://blog.example.com/' }] }), peakodds('Cricket')), [
    "graphic 1 (line 1): cites https://blog.example.com/, which is not one of the research's sources",
  ]);
  assert.deepEqual(graphicProblems(fenced({ ...pitchMap, sources: [{ label: 'Scorecard' }] }), peakodds('Cricket')), [
    "graphic 1 (line 1): takes figures from the research but cites none of the research's sources by URL",
  ]);
});

test('odds pass only when the research saw that price at that minute, and never in the future', () => {
  assert.deepEqual(graphicProblems(fenced(chance), peakodds('AFL')), []);
  assert.deepEqual(graphicProblems(fenced({ ...chance, alt: 'Swans 1.85, about 54%; Lions 2.05, about 49%.' }), peakodds('AFL')), []);

  const later = { ...chance, data: { ...chance.data, seenAt: '2026-12-24T20:30:00+11:00' } };
  assert.deepEqual(graphicProblems(fenced(later), peakodds('AFL')), [
    'graphic 1 (line 1): data.selections.0.decimalOdds 1.85 has no matching price seen at 2026-12-24T20:30:00+11:00 in the research',
    'graphic 1 (line 1): data.selections.1.decimalOdds 2.05 has no matching price seen at 2026-12-24T20:30:00+11:00 in the research',
  ]);

  const future = { ...chance, data: { ...chance.data, seenAt: '2027-01-01T10:00:00+11:00' } };
  assert.deepEqual(graphicProblems(fenced(future), peakodds('AFL')), ['graphic 1 (line 1): data.seenAt 2027-01-01T10:00:00+11:00 is in the future']);
});

test('a graphic is refused on a platform or sport it is not drawn for', () => {
  assert.deepEqual(graphicProblems(fenced(chance), sleekdrops()), ['graphic 1 (line 1): implied-chance-bar is not drawn on SleekDrops']);
  assert.deepEqual(graphicProblems(fenced(worm), peakodds('Football')), ['graphic 1 (line 1): data.sport is Cricket, but the article is about Football']);
  assert.deepEqual(graphicProblems(fenced(worm), peakodds('Golf')), [
    'graphic 1 (line 1): progression-chart fits only AFL, NRL, Cricket, Football, Rugby Union, Basketball, not Golf',
  ]);
});

test('graphic text is held to the platform compliance rules', () => {
  const certain = { ...chance, title: 'Swans are a certainty' };
  assert.deepEqual(graphicProblems(fenced(certain), peakodds('AFL')), [
    'graphic 1 (line 1): certainty language: "certainty" (certainty) in "Swans are a certainty"',
  ]);
});

test('a shop price passes only when the research saw it that day in that currency', () => {
  assert.deepEqual(graphicProblems(fenced(snapshot), sleekdrops()), []);
  assert.deepEqual(graphicProblems(fenced({ ...snapshot, data: { ...snapshot.data, date: '2026-12-20' } }), sleekdrops()), [
    'graphic 1 (line 1): data.prices.0.price AUD 139 has no price seen on 2026-12-20 in the research',
  ]);
});

test('a graphic may not cite a raw merchant link, even one the research took a price from', () => {
  const amazonUrl = 'https://www.amazon.com.au/dp/B0C1234567';
  const seenOnAmazon: GraphicCheckContext = {
    ...sleekdrops(),
    evidence: {
      ...EVIDENCE,
      priceObservations: [{ product: 'Wavecast Go 2', value: 139, currency: 'AUD', retailer: 'Amazon', dateChecked: '2026-12-24', sourceUrl: amazonUrl }],
    },
  };
  const fromAmazon = { ...snapshot, sources: [{ label: 'Amazon', url: amazonUrl }] };
  assert.deepEqual(graphicProblems(fenced(fromAmazon), seenOnAmazon), [
    `graphic 1 (line 1): cites ${amazonUrl}, a raw merchant link a published body may not carry`,
  ]);
});

test('a SleekDrops graphic may not quote a price in its text, other than its own dated prices', () => {
  const pros = { ...SLEEKDROPS_BLOCKS['pros-cons'], data: { pros: ['Loud for its size'], cons: ['Costs A$40 more than the Splash'] } };
  assert.deepEqual(graphicProblems(fenced(pros), sleekdrops()), [
    "graphic 1 (line 1): data.cons.0 quotes 40, which is not in the research notes or the graphic's assumptions",
    'graphic 1 (line 1): data.cons.0 quotes a price in text ("A$40") - put it in a price field with its currency and the day it was seen',
  ]);
  assert.deepEqual(graphicProblems(fenced({ ...snapshot, alt: 'Wavecast Go 2 at Retailer for A$139.' }), sleekdrops()), []);
});

test("score bars show only SleekDrops' own scores", () => {
  assert.deepEqual(graphicProblems(fenced(scores), sleekdrops([3.8, 4.6])), []);
  assert.deepEqual(graphicProblems(fenced(scores), sleekdrops([3.8])), [
    "graphic 1 (line 1): data.scores.1.score 4.6 is not one of SleekDrops' own scores for this article",
  ]);
});

test('a block that is not JSON or not a graphic is reported by its number', () => {
  const body = ['```graphic', '{"type": ', '```', '', fenced({ ...takeaways, title: '' })].join('\n');
  const problems = graphicProblems(body, sleekdrops());
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^graphic 1 \(line 1\): is not valid JSON: /);
  assert.equal(problems[1], 'graphic 2 (line 5): title: String must contain at least 1 character(s)');
});

// ------------------------------------------------------------------ what a writer is offered

test("an article is offered its platform's types for its sport, and no score graphic while it has no scores of its own", () => {
  const cricket = articleGraphicMenu('peakodds', 'Cricket');
  assert.deepEqual(cricket, { platform: 'peakodds', sport: 'Cricket', ownScores: [] });
  assert.deepEqual(graphicTypesOffered(cricket!), graphicTypesOn('peakodds'));
  assert.deepEqual(articleGraphicMenu('peakodds', 'Racing')?.sport, null);

  const sleekdrops = articleGraphicMenu('sleekdrops', 'Home')!;
  assert.deepEqual(graphicTypesOffered(sleekdrops), ['key-takeaways', 'spec-comparison', 'pros-cons', 'who-its-for', 'price-snapshot']);
  assert.ok(graphicTypesOffered({ ...sleekdrops, ownScores: [4.2] }).includes('score-bars'));
  assert.equal(articleGraphicMenu('another-site', 'Home'), null);
});

test("the menu gives each type's data fields, narrowed to the kinds and surfaces the article's sport is drawn on", () => {
  const football = graphicMenuText(articleGraphicMenu('peakodds', 'Football')!);
  assert.ok(football.includes('  data: {"tiles": [{"label": text, "value": number, "unit"?: text, "note"?: text}, ...]}'));
  assert.ok(football.includes('"sport": "Football", "kind": "xg-race", "periodLabel": text'));
  assert.ok(football.includes('"sport": "Football", "surface": "shot-map", "marks": [{"x": number, "y": number, "outcome": text, "label"?: text}, ...]'));
  assert.ok(!graphicMenuText(articleGraphicMenu('peakodds', 'Golf')!).includes('- progression-chart:'));
});

const TWO_BLOCKS = ['Intro.', '', fenced(takeaways), '', 'Middle [3].', '', fenced(worm), '', 'End.'].join('\n');

test('a graphic block is replaced or removed in place, and the prose around it is left as written', () => {
  const replaced = rewriteGraphicBlocks(TWO_BLOCKS, (_, index) => (index === 1 ? graphicBlockMarkdown(bars) : undefined));
  assert.equal(replaced, TWO_BLOCKS.replace(fenced(worm), ['```graphic', JSON.stringify(bars), '```'].join('\n')));

  const removed = rewriteGraphicBlocks(TWO_BLOCKS, (_, index) => (index === 0 ? '' : undefined));
  assert.equal(removed, ['Intro.', '', 'Middle [3].', '', fenced(worm), '', 'End.'].join('\n'));
});

test('a graphic left open is replaced up to the blank line that ends its JSON, not to the end of the body', () => {
  const body = ['Intro.', '```graphic', JSON.stringify(takeaways), '', 'The rest of the piece.'].join('\n');
  assert.equal(rewriteGraphicBlocks(body, () => graphicBlockMarkdown(takeaways)), [
    'Intro.',
    graphicBlockMarkdown(takeaways),
    '',
    'The rest of the piece.',
  ].join('\n'));
});

test("a graphic's words are its title, its text version and what its data prints", () => {
  assert.deepEqual(graphicTexts(TWO_BLOCKS), [
    takeaways.title,
    takeaways.alt,
    ...takeaways.data.points,
    worm.title,
    worm.alt,
    'Over',
    'Team A',
    'Team B',
    'Wicket',
  ]);
  assert.deepEqual(graphicTexts(fenced({ ...takeaways, type: 'pie-chart' })), [], 'a graphic no site draws prints nothing');
});

/** What a page with this one graphic keeps of it once these texts are cut; null when the graphic went. */
function withoutTexts(graphic: unknown, ...texts: string[]): unknown {
  const body = rewriteGraphicTexts(`Before.\n\n${fenced(graphic)}\n\nAfter.`, (printed) => (texts.includes(printed) ? '' : undefined));
  assert.match(body, /^Before\.\n\n[^]*After\.$/);
  const [block] = graphicBlocks(body);
  return block ? JSON.parse(block.json ?? '') : null;
}

test('a text is changed where it stands, and the rest of the page is left as written', () => {
  const [marker] = worm.data.markers;
  const renamed = { ...worm, data: { ...worm.data, markers: [{ ...marker, label: 'Out' }] } };
  assert.equal(
    rewriteGraphicTexts(TWO_BLOCKS, (printed) => (printed === 'Wicket' ? 'Out' : undefined)),
    TWO_BLOCKS.replace(fenced(worm), graphicBlockMarkdown(renamed)),
  );
  assert.equal(rewriteGraphicTexts(TWO_BLOCKS, () => undefined), TWO_BLOCKS);
  const unknown = fenced({ ...takeaways, type: 'pie-chart' });
  assert.equal(rewriteGraphicTexts(unknown, () => ''), unknown, 'a graphic no site draws is not touched');
});

test('a text that is cut takes along only what cannot do without it', () => {
  const tiles = PUNTERGANG_BLOCKS['stat-tiles'];
  const [wins, points] = tiles.data.tiles;
  const noteless = { label: points.label, value: points.value, unit: points.unit };
  assert.deepEqual(withoutTexts(tiles, 'Home and away'), { ...tiles, data: { tiles: [wins, noteless] } });
  assert.deepEqual(withoutTexts(tiles, 'Points a game'), { ...tiles, data: { tiles: [wins] } }, 'a tile goes with its label');
  assert.deepEqual(withoutTexts(tiles, 'Wins', 'Home and away'), { ...tiles, data: { tiles: [noteless] } });
  assert.deepEqual(withoutTexts(tiles, 'pts'), { ...tiles, data: { tiles: [wins] } }, 'a unit goes with the figure it measures');

  const steps = PUNTERGANG_BLOCKS.steps;
  const three = { ...steps, data: { steps: [...steps.data.steps, { label: 'Clubs file their lists', when: '3 February' }] } };
  assert.deepEqual(withoutTexts(three, 'Window opens', '1 January', '3 February'), {
    ...steps,
    data: { steps: [steps.data.steps[1], { label: 'Clubs file their lists' }] },
  });

  const [battery] = specs.data.rows;
  const twoRows = { ...specs, data: { ...specs.data, rows: [battery, { label: 'Weight', values: ['640 g', '900 g'] }] } };
  assert.deepEqual(withoutTexts(twoRows, '900 g'), specs, 'a row has a value for every product or goes');
  const rows = twoRows.data.rows.map(({ label, values: [splash, wave] }) => ({ label, values: [splash, 'Unknown', wave] }));
  const [splash, wave] = specs.data.products;
  const threeProducts = { ...twoRows, data: { products: [splash, 'Drift', wave], rows } };
  assert.deepEqual(withoutTexts(threeProducts, 'Drift'), twoRows, 'a product takes its value out of every row');

  assert.deepEqual(withoutTexts(worm, 'Wicket'), { ...worm, data: { ...worm.data, markers: [] } });
  const [dot, second, wicket] = pitchMap.data.marks;
  assert.deepEqual(withoutTexts(pitchMap, 'Dot'), { ...pitchMap, data: { ...pitchMap.data, marks: [wicket] } });
  assert.deepEqual(withoutTexts(pitchMap, 'Wicket', 'Bowled'), { ...pitchMap, data: { ...pitchMap.data, marks: [dot, second] } });
});

test('a graphic goes with a text it is nothing without', () => {
  for (const graphic of [takeaways, worm, specs, snapshot]) {
    assert.equal(withoutTexts(graphic, graphic.title), null, `the title of ${graphic.type}`);
    assert.equal(withoutTexts(graphic, graphic.alt), null, `the text version of ${graphic.type}`);
  }
  assert.equal(withoutTexts(takeaways, takeaways.data.points[0]), null, 'one point is no list');
  assert.equal(withoutTexts(specs, '12 h'), null, 'its only row');
  assert.equal(withoutTexts(specs, 'Splash'), null, 'one product is no comparison');
  assert.equal(withoutTexts(bars, 'runs'), null, 'the unit of every bar');
  const oneTile = { ...PUNTERGANG_BLOCKS['stat-tiles'], data: { tiles: [{ label: 'Points a game', value: 82, unit: 'pts' }] } };
  assert.equal(withoutTexts(oneTile, 'pts'), null, 'the unit of its only tile');
  const unmarked = { ...worm, data: { ...worm.data, markers: [] } };
  assert.equal(withoutTexts(unmarked, 'Team B'), null, 'a chart of two sides says something else with one');
  const sum = PUNTERGANG_BLOCKS['worked-example'];
  const longer = { ...sum, data: { ...sum.data, lines: [...sum.data.lines, { label: 'Less the stake', working: '$18.50 − $10' }] } };
  assert.equal(withoutTexts(longer, 'Less the stake'), null, 'a sum without one of its lines is wrong');
  const points = [...takeaways.data.points, 'A third point.'];
  assert.equal(withoutTexts({ ...takeaways, data: { points } }, points[0], points[2]), null, 'either point can go, not both');
});

test("an edit to the prose never reaches a graphic's JSON", () => {
  const oneValue = { ...worm, data: { ...worm.data, series: [{ label: 'Australia', values: [12] }] } };
  const body = ['Middle [3].', fenced(oneValue), 'End [4].'].join('\n');
  const stripped = mapOutsideGraphicBlocks(body, (prose) => prose.replace(/ ?\[\d+\]/g, ''));
  assert.equal(stripped, ['Middle.', fenced(oneValue), 'End.'].join('\n'));
  assert.equal(mapOutsideGraphicBlocks('No graphics [2].', (prose) => prose.toUpperCase()), 'NO GRAPHICS [2].');

  const opening = `${fenced(oneValue)}\n\nIntro [1].\n\n${fenced(oneValue)}\n\nEnd.`;
  assert.equal(
    mapOutsideGraphicBlocks(opening, (prose) => prose.replace(/ ?\[\d+\]/g, '').trim()),
    `${fenced(oneValue)}\n\nIntro.\n\n${fenced(oneValue)}\n\nEnd.`,
    'a body that opens with a graphic still does, and a trimming transform keeps the blank lines around a fence',
  );
});

test('the takeaways a body opens with are read from its opening graphic, and kept as a list when it is dropped', () => {
  assert.deepEqual(openingTakeawayPoints(`\n${fenced(takeaways)}\n\nIntro.`), takeaways.data.points);
  assert.equal(openingTakeawayPoints(TWO_BLOCKS), null, 'not the first thing in the body');
  assert.equal(openingTakeawayPoints(`${fenced(worm)}\n\nIntro.`), null, 'not a takeaways graphic');

  const [opening, chart] = graphicBlocks(`${fenced(takeaways)}\n\n${fenced(worm)}`);
  assert.equal(takeawaysAsList(opening), ['## Key takeaways', '', ...takeaways.data.points.map((point) => `- ${point}`)].join('\n'));
  assert.equal(takeawaysAsList(chart), null);
});
