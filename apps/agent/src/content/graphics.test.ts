import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CALLOUT_TONES,
  GRAPHIC_FENCE,
  graphicBlocks,
  graphicProblems,
  graphicTypesFor,
  graphicTypesOn,
  ILLUSTRATIVE_LABEL,
  IMPLIED_CHANCE_LABEL,
  isIllustrative,
  numbersIn,
  parseGraphic,
  PROGRESSION_AXIS,
  PROGRESSION_KINDS,
  SCORE_SCALE,
  SURFACE_ZONES,
  SURFACES,
  TIMELINE_STYLES,
} from './graphics.js';
import type { GraphicCheckContext, GraphicEvidence } from './graphics.js';
import type { ComplianceContext } from './compliance.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';

// The literals below are pinned the same way by apps/peakodds/src/lib/graphic-spec.test.ts
// and apps/sleekdrops/src/lib/graphic-spec.test.ts, so a change here fails until each
// site's mirror matches ([repo.mirrored-code]).

test('the graphic fence, labels and score scale are the ones both sites mirror', () => {
  assert.equal(GRAPHIC_FENCE, 'graphic');
  assert.equal(ILLUSTRATIVE_LABEL, 'Illustrative figures');
  assert.equal(IMPLIED_CHANCE_LABEL, 'Chance implied by the odds');
  assert.equal(SCORE_SCALE, 10);
  assert.deepEqual(TIMELINE_STYLES, ['steps', 'timeline']);
  assert.deepEqual(CALLOUT_TONES, ['note', 'risk']);
});

test('PunterGang may use the general graphics and its own three, and SleekDrops the general ones and its own six', () => {
  const general = ['key-takeaways', 'stat-tiles', 'bar-chart', 'comparison', 'timeline', 'worked-example', 'callout'];
  assert.deepEqual(graphicTypesOn('peakodds'), [...general, 'implied-chance', 'progression', 'surface-placement']);
  assert.deepEqual(graphicTypesOn('sleekdrops'), [
    ...general,
    'spec-comparison',
    'score-bars',
    'value-chart',
    'pros-cons',
    'who-its-for',
    'price-snapshot',
  ]);
});

test('the sport graphics are offered only for sports they can be drawn for', () => {
  assert.deepEqual(graphicTypesFor('peakodds', 'Golf').slice(-1), ['implied-chance']);
  assert.deepEqual(graphicTypesFor('peakodds', 'Cricket'), graphicTypesOn('peakodds'));
  assert.deepEqual(graphicTypesFor('sleekdrops'), graphicTypesOn('sleekdrops'));
  assert.ok(graphicTypesFor('peakodds', 'Tennis').includes('surface-placement'));
  assert.ok(!graphicTypesFor('peakodds', 'Tennis').includes('progression'));
  assert.ok(graphicTypesFor('peakodds', 'AFL').includes('progression'));
  assert.ok(!graphicTypesFor('peakodds', 'AFL').includes('surface-placement'));
  assert.ok(!graphicTypesFor('peakodds', null).includes('progression'));
});

test('the progression kinds, their axes and the surface zones are the ones PunterGang mirrors', () => {
  assert.deepEqual(PROGRESSION_KINDS, ['worm', 'manhattan', 'scoring-worm', 'xg-race']);
  assert.deepEqual(PROGRESSION_AXIS, { worm: 'over', manhattan: 'over', 'scoring-worm': 'minute', 'xg-race': 'minute' });
  assert.deepEqual(SURFACES, ['wagon-wheel', 'pitch-map', 'shot-map', 'shot-chart', 'serve-placement']);
  assert.deepEqual(SURFACE_ZONES, {
    'wagon-wheel': ['fine-leg', 'square-leg', 'mid-wicket', 'long-on', 'long-off', 'cover', 'point', 'third-man'],
    'pitch-map': ['short', 'short-of-length', 'good-length', 'full', 'yorker'],
    'shot-map': ['six-yard-box', 'penalty-area', 'outside-box'],
    'shot-chart': ['restricted-area', 'paint', 'mid-range', 'corner-three', 'above-break-three'],
    'serve-placement': ['deuce-wide', 'deuce-body', 'deuce-t', 'ad-wide', 'ad-body', 'ad-t'],
  });
});

test('a worked example, or any graphic with an assumption, is illustrative', () => {
  assert.equal(isIllustrative({ type: 'worked-example', assumptions: [] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: ['A 70-minute player is assumed.'] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: [] }), false);
});

// ------------------------------------------------------------------ parsing

const takeaways = {
  type: 'key-takeaways',
  title: 'Key takeaways',
  alt: 'Two takeaways.',
  sources: [],
  assumptions: [],
  data: { items: ['Battery is the standout.', 'Bass is the weak spot.'] },
};

test('a graphic that fits its type parses', () => {
  const parsed = parseGraphic(takeaways);
  assert.equal(parsed.ok, true);
});

test('a graphic is refused naming the field it breaks', () => {
  const problems = (value: unknown) => {
    const parsed = parseGraphic(value);
    return parsed.ok ? [] : parsed.problems;
  };
  assert.deepEqual(problems({ ...takeaways, type: 'pie-chart' }), [
    "type: Invalid enum value. Expected 'key-takeaways' | 'stat-tiles' | 'bar-chart' | 'comparison' | 'timeline' | 'worked-example' | 'callout' | 'implied-chance' | 'progression' | 'surface-placement' | 'spec-comparison' | 'score-bars' | 'value-chart' | 'pros-cons' | 'who-its-for' | 'price-snapshot', received 'pie-chart'",
  ]);
  assert.deepEqual(problems({ ...takeaways, data: { items: ['<b>Loud</b>', 'Fine'] } }), ['data.items.0: must be plain text, not HTML']);
  assert.deepEqual(problems({ ...takeaways, data: { items: ['a', 'b', 'c', 'd', 'e', 'f'] } }), [
    'data.items: Array must contain at most 5 element(s)',
  ]);
  assert.deepEqual(problems({ ...takeaways, alt: undefined }), ['alt: Required']);
});

test('a sport graphic is refused off its surface, and a running total that falls is refused', () => {
  const surface = {
    ...takeaways,
    type: 'surface-placement',
    data: { surface: 'pitch-map', measure: 'Balls', zones: [{ zone: 'cover', value: 3 }] },
  };
  const parsed = parseGraphic(surface);
  assert.deepEqual(parsed.ok ? [] : parsed.problems, [
    'data.zones.0.zone: must be one of the pitch-map zones: short, short-of-length, good-length, full, yorker',
  ]);

  const worm = {
    ...takeaways,
    type: 'progression',
    data: { kind: 'worm', series: [{ name: 'Team A', points: [{ at: 1, value: 8 }, { at: 2, value: 6 }] }] },
  };
  const falling = parseGraphic(worm);
  assert.deepEqual(falling.ok ? [] : falling.problems, ['data.series.0.points.1.value: is a running total in a worm, so it never falls']);
  const manhattan = parseGraphic({ ...worm, data: { ...worm.data, kind: 'manhattan' } });
  assert.equal(manhattan.ok, true);
});

test('a price needs its currency and day on SleekDrops, and odds need their time with an offset on PunterGang', () => {
  const spec = parseGraphic({
    ...takeaways,
    type: 'spec-comparison',
    data: {
      products: [{ name: 'Go 2', price: 139 }, { name: 'Splash' }],
      rows: [{ label: 'Battery', values: ['20 h', '12 h'] }],
    },
  });
  assert.deepEqual(spec.ok ? [] : spec.problems, [
    'data.currency: is required when a price is shown',
    'data.seenOn: is required when a price is shown',
  ]);

  const chance = parseGraphic({
    ...takeaways,
    type: 'implied-chance',
    data: { market: 'Head to head', selections: [{ label: 'Swans', odds: 1.85, seenAt: '2026-10-03 14:00' }] },
  });
  assert.deepEqual(chance.ok ? [] : chance.problems, [
    'data.selections.0.seenAt: must be the time the price was seen with its UTC offset, such as 2026-10-03T14:00:00+10:00',
  ]);
});

test('numbers glued to a letter before them are names, not figures', () => {
  assert.deepEqual(numbersIn('IP67, T20 and the Galaxy S24'), []);
  assert.deepEqual(numbersIn('A$1,299 for 20h, +0.08 goals and 47%'), [1299, 20, 0.08, 47]);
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

// ------------------------------------------------------------------ the publish check

const FACT_URL = 'https://fbref.com/en/comps/9/Premier-League-Stats';
const PRICE_URL = 'https://odds.example.com/afl/swans-lions';
const SHOP_URL = 'https://retailer.example.com/wavecast-go-2';

const EVIDENCE: GraphicEvidence = {
  summary: 'A side has 990 minutes in a match.',
  facts: [
    { fact: 'Team A made 176 in 20 overs; Team B 172.', sourceUrl: FACT_URL, tier: 'primary', date: '2026-12-01', publisher: 'FBref' },
  ],
  products: [{ name: 'Wavecast Go 2', brand: 'Wavecast', approxPrice: 'A$139', amazonUrl: null, goSlug: 'wavecast-go-2', notes: '' }],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [
    {
      product: 'Swans',
      value: 1.85,
      currency: 'unknown',
      retailer: 'Odds Example',
      dateChecked: '2026-10-03',
      sourceUrl: PRICE_URL,
      observedAt: '2026-10-03T14:00:00+10:00',
    },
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
    now: new Date('2026-12-24T00:00:00Z'),
  };
}

const SLEEKDROPS_COMPLIANCE: ComplianceContext = {
  platform: { id: 'sleekdrops', name: 'SleekDrops', blockedLinkDomains: [] },
  edition: { complianceFooter: '', currency: 'AUD' },
};

function sleekdrops(ownScores: number[] = []): GraphicCheckContext {
  return { platform: 'sleekdrops', sport: null, evidence: EVIDENCE, compliance: SLEEKDROPS_COMPLIANCE, ownScores };
}

const bars = {
  type: 'bar-chart',
  title: 'Runs after 20 overs',
  alt: 'Team A 176, Team B 172.',
  sources: [{ name: 'FBref', url: FACT_URL }],
  assumptions: [],
  data: { measure: 'Runs', bars: [{ label: 'Team A', value: 176 }, { label: 'Team B', value: 172 }] },
};

test('a graphic whose figures all come from the research and cite it passes', () => {
  assert.deepEqual(graphicProblems(fenced(bars), peakodds('Cricket')), []);
});

test('a figure in neither the research nor the assumptions is refused, in data and in text', () => {
  const invented = { ...bars, alt: 'Team A 176, Team B 168.', data: { ...bars.data, bars: [bars.data.bars[0], { label: 'Team B', value: 168 }] } };
  assert.deepEqual(graphicProblems(fenced(invented), peakodds('Cricket')), [
    "graphic 1 (line 1): data.bars.1.value 168 is not in the research notes or the graphic's assumptions",
    "graphic 1 (line 1): alt quotes 168, which is not in the research notes or the graphic's assumptions",
  ]);
});

test('an assumed figure passes when an assumption states it, with no source needed', () => {
  const assumed = {
    type: 'worked-example',
    title: 'What a new striker adds',
    alt: 'An assumed 0.10 more expected goals per 90, over 70 of 90 minutes, adds about 0.08 a match.',
    sources: [],
    assumptions: ['An xG gap of 0.10 per 90 and 70 minutes a match are assumed.', 'The result, about 0.08, follows.'],
    data: {
      inputs: [
        { label: 'xG per 90 above the incumbent', value: 0.1 },
        { label: 'Minutes he plays, of 90', value: 70 },
      ],
      working: '0.10 × (70 ÷ 90) = 0.078',
      resultLabel: 'Goals a match',
      result: 0.078,
    },
  };
  assert.deepEqual(graphicProblems(fenced(assumed), peakodds('Football')), []);
});

test('figures from the research must cite one of its sources, and only its sources', () => {
  assert.deepEqual(graphicProblems(fenced({ ...bars, sources: [] }), peakodds('Cricket')), [
    "graphic 1 (line 1): takes figures from the research but cites none of the research's sources by URL",
  ]);
  assert.deepEqual(graphicProblems(fenced({ ...bars, sources: [...bars.sources, { name: 'Blog', url: 'https://blog.example.com/' }] }), peakodds('Cricket')), [
    "graphic 1 (line 1): cites https://blog.example.com/, which is not one of the research's sources",
  ]);
});

const chance = {
  type: 'implied-chance',
  title: 'Swans v Lions, head to head',
  alt: 'Swans 1.85.',
  sources: [{ name: 'Odds Example', url: PRICE_URL }],
  assumptions: [],
  data: { market: 'Head to head', selections: [{ label: 'Swans', odds: 1.85, seenAt: '2026-10-03T14:00:00+10:00' }] },
};

test('odds pass only when the research saw that price at that minute, and never in the future', () => {
  assert.deepEqual(graphicProblems(fenced(chance), peakodds('AFL')), []);

  const later = { ...chance, data: { ...chance.data, selections: [{ ...chance.data.selections[0], seenAt: '2026-10-03T15:00:00+10:00' }] } };
  assert.deepEqual(graphicProblems(fenced(later), peakodds('AFL')), [
    'graphic 1 (line 1): data.selections.0.odds 1.85 has no matching price and observation time in the research',
  ]);

  const future = { ...chance, data: { ...chance.data, selections: [{ ...chance.data.selections[0], seenAt: '2027-01-01T10:00:00+10:00' }] } };
  assert.deepEqual(graphicProblems(fenced(future), peakodds('AFL')), [
    'graphic 1 (line 1): data.selections.0.odds 1.85 was seen in the future, at 2027-01-01T10:00:00+10:00',
  ]);
});

test('a graphic is refused on a platform or sport it is not drawn for', () => {
  assert.deepEqual(graphicProblems(fenced(chance), sleekdrops()), ['graphic 1 (line 1): implied-chance is not drawn on SleekDrops']);
  const worm = {
    ...bars,
    type: 'progression',
    data: { kind: 'worm', series: [{ name: 'Team A', points: [{ at: 1, value: 172 }, { at: 20, value: 176 }] }] },
  };
  assert.deepEqual(graphicProblems(fenced(worm), peakodds('Cricket')), []);
  assert.deepEqual(graphicProblems(fenced(worm), peakodds('Football')), ['graphic 1 (line 1): a worm fits only Cricket, not Football']);
});

test('graphic text is held to the platform compliance rules', () => {
  const certain = { ...chance, title: 'Swans are a certainty' };
  assert.deepEqual(graphicProblems(fenced(certain), peakodds('AFL')), [
    'graphic 1 (line 1): certainty language: "certainty" (certainty) in "Swans are a certainty"',
  ]);
});

const snapshot = {
  type: 'price-snapshot',
  title: 'What it costs',
  alt: 'Wavecast Go 2 at Retailer, A$139, seen 24 December 2026.',
  sources: [{ name: 'Retailer', url: SHOP_URL }],
  assumptions: [],
  data: { currency: 'AUD', seenOn: '2026-12-24', prices: [{ product: 'Wavecast Go 2', retailer: 'Retailer', price: 139 }] },
};

test('a shop price passes only when the research saw it that day in that currency', () => {
  assert.deepEqual(graphicProblems(fenced(snapshot), sleekdrops()), []);
  assert.deepEqual(graphicProblems(fenced({ ...snapshot, data: { ...snapshot.data, seenOn: '2026-12-20' } }), sleekdrops()), [
    'graphic 1 (line 1): data.prices.0.price AUD 139 has no price seen on 2026-12-20 in the research',
    "graphic 1 (line 1): alt quotes 24, which is not in the research notes or the graphic's assumptions",
  ]);
});

test('a SleekDrops graphic may not quote a price in its text, other than its own dated prices', () => {
  const pros = {
    type: 'pros-cons',
    title: 'Pros and cons',
    alt: 'Pros and cons.',
    sources: [],
    assumptions: [],
    data: { pros: ['The Go 2 is loud for its size'], cons: ['Costs A$40 more than the Splash'] },
  };
  assert.deepEqual(graphicProblems(fenced(pros), sleekdrops()), [
    "graphic 1 (line 1): data.cons.0 quotes 40, which is not in the research notes or the graphic's assumptions",
    'graphic 1 (line 1): data.cons.0 quotes a price in text ("A$40") - put it in a price field with its currency and the day it was seen',
  ]);
});

test("score bars show only SleekDrops' own scores", () => {
  const scores = {
    type: 'score-bars',
    title: 'Our scores',
    alt: 'Sound and battery.',
    sources: [],
    assumptions: [],
    data: { scores: [{ label: 'Sound', score: 7.6 }, { label: 'Battery', score: 9.2 }] },
  };
  assert.deepEqual(graphicProblems(fenced(scores), sleekdrops([7.6, 9.2])), []);
  assert.deepEqual(graphicProblems(fenced(scores), sleekdrops([7.6])), [
    "graphic 1 (line 1): data.scores.1.score 9.2 is not one of SleekDrops' own scores for this article",
  ]);
});

test('a block that is not JSON or not a graphic is reported by its number', () => {
  const body = ['```graphic', '{"type": ', '```', '', fenced({ ...takeaways, title: '' })].join('\n');
  const problems = graphicProblems(body, sleekdrops());
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^graphic 1 \(line 1\): is not valid JSON: /);
  assert.equal(problems[1], 'graphic 2 (line 5): title: String must contain at least 1 character(s)');
});
