// The graphics check at assembly: every block is checked, the failing ones go
// to one repair, and whatever still fails is dropped before the article is
// assembled.
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FailingGraphic, GraphicRepair } from '../agents/graphicFixer.js';
import { promptContextFromSeed } from '../agents/context.js';
import { graphicBlockMarkdown, graphicBlocks, graphicProblems } from '../content/graphics.js';
import { UnusableJsonError, UsageTracker } from '../llm/index.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { checkGraphicsWithRepair } from './graphicRepair.js';
import type { ArticleRow, ResearchDossier } from './types.js';

const ctx = promptContextFromSeed(peakoddsSeed, 'au');
const STATS_URL = 'https://www.premierleague.com/stats/clubs';

const research = {
  summary: 'Arsenal and Chelsea lead the scoring after 17 matches.',
  facts: [
    { fact: 'Arsenal have scored 31 league goals in 17 matches this season.', sourceUrl: STATS_URL, tier: 'primary', date: '2026-12', publisher: 'Premier League' },
    { fact: 'Chelsea have scored 25 league goals in 17 matches this season.', sourceUrl: STATS_URL, tier: 'primary', date: '2026-12', publisher: 'Premier League' },
  ],
  products: [],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  keywords: { primary: 'premier league team goals', secondary: [] },
  competitorNotes: '',
  faqIdeas: [],
} as ResearchDossier;

const sources = [{ label: 'Premier League club stats', url: STATS_URL }];

const takeaways = {
  type: 'key-takeaways',
  title: 'Key takeaways',
  alt: 'Arsenal have 31 league goals and Chelsea 25 after 17 matches.',
  sources,
  assumptions: [],
  data: { points: ['Arsenal have 31 league goals in 17 matches.', 'Chelsea have 25.', 'A January signing rarely moves a total in its first month.'] },
};

const bars = {
  type: 'bar-chart',
  title: 'League goals after 17 matches',
  alt: 'Arsenal 31 goals, Chelsea 25 goals.',
  sources,
  assumptions: [],
  data: { unit: 'goals', bars: [{ label: 'Arsenal', value: 31 }, { label: 'Chelsea', value: 25 }] },
};

const tiles = (value: number) => ({
  type: 'stat-tiles',
  title: 'Arsenal so far',
  alt: `Arsenal have ${value} league goals in 17 matches.`,
  sources,
  assumptions: [],
  data: { tiles: [{ label: 'League goals', value }, { label: 'Matches', value: 17 }] },
});

const comparison = (url: string) => ({
  type: 'comparison',
  title: 'Arsenal and Chelsea',
  alt: 'Arsenal 31 goals and Chelsea 25 goals.',
  sources: [{ label: 'A blog', url }],
  assumptions: [],
  data: { columns: ['Arsenal', 'Chelsea'], rows: [{ label: 'Goals', values: ['31', '25'] }] },
});

function article(draft: string, category = 'Football'): ArticleRow {
  return { id: 'b1d0e7c2-0f5a-4a55-9c5e-1f4a2c3d4e5f', platform_id: 'peakodds', category, research, draft_md: draft } as unknown as ArticleRow;
}

const body = (...graphics: unknown[]): string =>
  ['Intro.', ...graphics.flatMap((graphic, i) => [graphicBlockMarkdown(graphic), `Paragraph ${i + 1}.`])].join('\n\n');

const check = { platform: 'peakodds' as const, sport: 'Football' as const, evidence: research, compliance: ctx };

/** A fixer that answers from a table, recording what it was shown. */
function fixer(answers: Record<number, unknown>) {
  const shown: FailingGraphic[][] = [];
  const fix = async (_ctx: unknown, _menu: unknown, failing: readonly FailingGraphic[]): Promise<GraphicRepair[]> => {
    shown.push([...failing]);
    return failing.map((graphic) => ({ block: graphic.block, graphic: (answers[graphic.block] ?? null) as GraphicRepair['graphic'] }));
  };
  return { fix, shown };
}

const noModel = async (): Promise<string> => {
  throw new Error('a draft whose graphics pass needs no model');
};

test('a draft whose graphics all pass comes back as written, without asking for a model', async () => {
  const draft = body(takeaways, bars, tiles(31));
  const checked = await checkGraphicsWithRepair(ctx, article(draft), new UsageTracker(), noModel);
  assert.deepEqual(checked, { body: draft, kept: 2, repaired: 0, dropped: [] });
});

test('failing graphics go to one repair, a repaired one is kept and one the research cannot back is dropped', async () => {
  const draft = body(takeaways, tiles(99), comparison('https://blog.example.com/goals'), bars);
  const { fix, shown } = fixer({ 2: tiles(31) });
  const checked = await checkGraphicsWithRepair(ctx, article(draft), new UsageTracker(), async () => 'repair-model', { fix });

  assert.equal(shown.length, 1, 'one repair call for every failing block');
  assert.deepEqual(
    shown[0].map((graphic) => [graphic.block, graphic.problems]),
    [
      [2, ["data.tiles.0.value 99 is not in the research notes or the graphic's assumptions", "alt quotes 99, which is not in the research notes or the graphic's assumptions"]],
      [3, ["cites https://blog.example.com/goals, which is not one of the research's sources"]],
    ],
  );
  assert.equal(checked.body, draft.replace(graphicBlockMarkdown(tiles(99)), graphicBlockMarkdown(tiles(31))).replace(`${graphicBlockMarkdown(comparison('https://blog.example.com/goals'))}\n\n`, ''));
  assert.deepEqual(graphicProblems(checked.body, check), []);
  assert.deepEqual([checked.kept, checked.repaired, checked.dropped.map((graphic) => graphic.block)], [2, 1, [3]]);
});

test('a key takeaways graphic that still fails leaves the points the research backs as a heading and list', async () => {
  const invented = { ...takeaways, data: { points: ['Arsenal have 40 league goals.', 'Chelsea have 25.', 'Totals move slowly.'] } };
  const { fix } = fixer({ 1: invented });
  const checked = await checkGraphicsWithRepair(ctx, article(body(invented, bars)), new UsageTracker(), async () => 'repair-model', { fix });
  assert.equal(
    checked.body,
    ['Intro.', '## Key takeaways\n\n- Chelsea have 25.\n- Totals move slowly.', 'Paragraph 1.', graphicBlockMarkdown(bars), 'Paragraph 2.'].join('\n\n'),
    'the point with a figure the research does not carry is left out',
  );
  assert.deepEqual(checked.dropped.map((graphic) => graphic.block), [1]);
});

test('a repair reply that never fits its shape repairs nothing, and the failing graphics are dropped', async () => {
  const fix = async (): Promise<GraphicRepair[]> => {
    throw new UnusableJsonError('shape', 3, new Error('graphics.0.block: Required'));
  };
  const checked = await checkGraphicsWithRepair(ctx, article(body(takeaways, tiles(99), bars)), new UsageTracker(), async () => 'repair-model', { fix });
  assert.equal(
    checked.body,
    ['Intro.', graphicBlockMarkdown(takeaways), 'Paragraph 1.', 'Paragraph 2.', graphicBlockMarkdown(bars), 'Paragraph 3.'].join('\n\n'),
  );
  assert.deepEqual([checked.kept, checked.repaired, checked.dropped.map((graphic) => graphic.block)], [1, 0, [2]]);

  const outage = async (): Promise<GraphicRepair[]> => {
    throw new Error('the model is unreachable');
  };
  await assert.rejects(
    checkGraphicsWithRepair(ctx, article(body(tiles(99))), new UsageTracker(), async () => 'repair-model', { fix: outage }),
    /the model is unreachable/,
  );
});

test('graphics past the five an article carries besides its key takeaways are dropped, the last ones first', async () => {
  const six = Array.from({ length: 6 }, () => bars);
  const checked = await checkGraphicsWithRepair(ctx, article(body(takeaways, ...six)), new UsageTracker(), noModel);
  assert.equal(graphicBlocks(checked.body).length, 6, 'the takeaways and five others');
  assert.equal(checked.kept, 5);
  assert.deepEqual(checked.dropped, [{ block: 7, problems: ['is past the 5 graphics an article carries besides its key takeaways'] }]);
});

test('a price seen later than the moment of the check fails its graphic', async () => {
  const seenAt = '2026-12-24T19:30:00+11:00';
  const chance = {
    type: 'implied-chance-bar',
    title: 'Arsenal to win the league',
    alt: 'Arsenal 1.85.',
    sources,
    assumptions: [],
    data: { seenAt, timeZone: 'Australia/Sydney', selections: [{ label: 'Arsenal', decimalOdds: 1.85 }] },
  };
  const seen = { product: 'Arsenal', value: 1.85, currency: 'AUD', retailer: 'Odds Example', dateChecked: '2026-12-24', sourceUrl: STATS_URL, observedAt: seenAt };
  const priced = { ...article(body(chance)), research: { ...research, priceObservations: [seen] } };
  const keptAt = async (now: string): Promise<number> =>
    (await checkGraphicsWithRepair(ctx, priced, new UsageTracker(), async () => 'repair-model', { fix: fixer({}).fix, now: new Date(now) })).kept;

  assert.equal(await keptAt('2026-12-24T19:31:00+11:00'), 1);
  assert.equal(await keptAt('2026-12-24T17:00:00+11:00'), 0);
});

test('a sport graphic in an article about another sport is repaired or dropped like any failing graphic', async () => {
  const worm = {
    type: 'progression-chart',
    title: 'Runs by over',
    alt: 'Arsenal 31 and Chelsea 25.',
    sources,
    assumptions: [],
    data: { sport: 'Cricket', kind: 'worm', periodLabel: 'Over', series: [{ label: 'Arsenal', values: [31] }] },
  };
  const { fix, shown } = fixer({});
  const checked = await checkGraphicsWithRepair(ctx, article(body(worm, bars)), new UsageTracker(), async () => 'repair-model', { fix });
  assert.deepEqual(shown[0][0].problems, ['data.sport is Cricket, but the article is about Football']);
  assert.equal(checked.body, ['Intro.', 'Paragraph 1.', graphicBlockMarkdown(bars), 'Paragraph 2.'].join('\n\n'));
});
