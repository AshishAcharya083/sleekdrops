import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CALLOUT_TONES,
  GRAPHIC_FENCE,
  GRAPHIC_TYPES,
  ILLUSTRATIVE_LABEL,
  IMPLIED_CHANCE_LABEL,
  isGraphicType,
  isIllustrative,
  numbersIn,
  parseGraphicBlock,
  PROGRESSION_KIND_SPORTS,
  PROGRESSION_KINDS,
  SURFACE_SPORTS,
  SURFACES,
} from './graphic-spec.ts';
import { SITE_SPORTS } from '../data/site.ts';

// The same literals and blocks as apps/agent/src/content/graphics.test.ts, which
// pins the agent's catalogue: a change on either side fails until the other matches.

test('the graphic fence, labels and closed sets match the agent catalogue', () => {
  assert.equal(GRAPHIC_FENCE, 'graphic');
  assert.equal(ILLUSTRATIVE_LABEL, 'Illustrative figures');
  assert.equal(IMPLIED_CHANCE_LABEL, 'Chance implied by the odds');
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

test('every sport a graphic names is one PunterGang gives a sport page', () => {
  const named = [...Object.values(PROGRESSION_KIND_SPORTS), ...Object.values(SURFACE_SPORTS)].flat();
  assert.deepEqual(named.filter((sport) => !SITE_SPORTS.includes(sport)), []);
});

test('PunterGang draws the general graphics and its own three, as the agent catalogue offers it', () => {
  assert.deepEqual(GRAPHIC_TYPES, [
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
  assert.equal(isGraphicType('progression-chart'), true);
  assert.equal(isGraphicType('score-bars'), false);
});

test('a worked example, or any graphic with an assumption, is illustrative', () => {
  assert.equal(isIllustrative({ type: 'worked-example', assumptions: [] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: ['A 70-minute player is assumed.'] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: [] }), false);
});

test('the numbers in a text are read as the agent reads them', () => {
  assert.deepEqual(numbersIn('IP67, T20 and the Galaxy S24'), []);
  assert.deepEqual(numbersIn('A$1,299 for 20h, +0.08 goals and 47%'), [1299, 20, 0.08, 47]);
  assert.deepEqual(numbersIn('A$1,200, down from A$1,299.'), [1200, 1299]);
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

const bodyOf = (block: unknown): string => (typeof block === 'string' ? block : JSON.stringify(block));

test('one block of each type PunterGang draws parses to the block it holds', () => {
  assert.deepEqual(Object.keys(PUNTERGANG_BLOCKS), GRAPHIC_TYPES);
  for (const [type, block] of Object.entries(PUNTERGANG_BLOCKS)) assert.deepEqual(parseGraphicBlock(bodyOf(block)), block, type);
});

test('a block that breaks the contract or that PunterGang does not draw parses to null', () => {
  for (const [what, block] of Object.entries(PUNTERGANG_REFUSED)) assert.equal(parseGraphicBlock(bodyOf(block)), null, what);
  assert.equal(parseGraphicBlock(''), null);
  assert.equal(parseGraphicBlock('null'), null);
});

test('text in a block is trimmed as the agent stores it', () => {
  const padded = { ...takeaways, title: '  Key takeaways  ' };
  assert.equal(parseGraphicBlock(JSON.stringify(padded))?.title, 'Key takeaways');
});
