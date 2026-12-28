// Graphics the agents choose, through the real runner against Postgres seeded
// the way boot seeds it: a new PunterGang football guide and a new SleekDrops
// article each run outline -> write -> seo_review -> assemble with a model
// stub answering as an agent would. The outliner and writer are offered the
// catalogue for their platform and sport, the review accepts the key
// takeaways drawn as a graphic, and assembly repairs a graphic with a figure
// the research does not carry and drops one it cannot back. The SleekDrops
// article then publishes, and the stored post carries the graphics. A
// database of its own, where every stage runs on a Gemini model: that needs
// no credential, so the stub answers every call wherever the suite runs.
import '../lib/testOffline.js';
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { dispatched, fakeGitHub } from '../tools/githubFake.js';

/** Stand-ins for the SleekDrops site: config reads them at import, the publish target when it publishes. */
const SITE_ENV = { GITHUB_TOKEN: 'test-token', GITHUB_REPO: 'example/sleekdrops', SITE_URL: 'https://sleekdrops.com' };

const scratch = scratchDatabase('agent_graphics_pipeline');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url, ...SITE_ENV } : {}, () => import('../db/pool.js'));

const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { runStage } = await import('./runner.js');
const { claimNext } = await import('./worker.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { deleteInsertedArticles, insertArticle } = await import('../db/testFixtures.js');
const { articleGraphicMenu, graphicBlockMarkdown, graphicBlocks, graphicProblems, isTakeawaysBlock } = await import(
  '../content/graphics.js'
);
const { promptContextFromSeed } = await import('../agents/context.js');
const { peakoddsSeed } = await import('../platform/peakodds/index.js');
const { sleekdropsSeed } = await import('../platform/sleekdrops/index.js');

import type { StubbedCall } from '../llm/modelStub.js';
import type { ArticleRow, ContentBrief, EditorialAngle, KeywordPlan, ResearchDossier } from './types.js';

const GEMINI = 'gemini-2.5-flash';
const STAGE_MODELS = { outliner: GEMINI, writer: GEMINI, seo_reviewer: GEMINI, editor: GEMINI, approver: GEMINI };

if (reachable) {
  await migrate();
  await seedPlatforms();
  for (const platformId of ['peakodds', 'sleekdrops']) await setSetting(platformId, 'models', STAGE_MODELS);
  await setSetting('sleekdrops', 'publish_mode', 'auto');
}

afterEach(async () => {
  if (reachable) {
    await q("DELETE FROM posts WHERE slug LIKE 'graphics-pipeline-%'");
    await deleteInsertedArticles();
  }
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

async function reload(id: string): Promise<ArticleRow> {
  return (await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]))[0];
}

/** Claim the queued article the way the worker does and run its stage, recording every prompt it sends. */
async function runNext(platformId: string, reply: (call: StubbedCall) => string): Promise<StubbedCall[]> {
  const claimed = await claimNext([platformId]);
  assert.ok(claimed, 'a queued article to claim');
  const calls: StubbedCall[] = [];
  await withModelStub(
    async (call) => {
      calls.push(call);
      return reply(call);
    },
    () => runStage(claimed),
  );
  const ran = await reload(claimed.id);
  assert.notEqual(ran.status, 'failed', ran.error ?? '');
  return calls;
}

async function latestSummary(articleId: string, agent: string): Promise<string> {
  const [session] = await q<{ summary: string }>(
    'SELECT summary FROM agent_sessions WHERE article_id = $1 AND agent = $2 ORDER BY started_at DESC LIMIT 1',
    [articleId, agent],
  );
  return session.summary;
}

/** What a reviewer that finds nothing to fix answers each review call with. */
function passingReview(call: StubbedCall): string {
  if (call.prompt.startsWith('Audit every specific')) return '{"claims": [], "notes": ""}';
  if (call.prompt.startsWith('Grade one thing')) return '{"additions": [], "missing": [], "verdict": "ahead"}';
  return JSON.stringify({
    dimensions: { evidence: 90, position: 90, structure: 90, citability: 90, links: 90 },
    score: 90,
    pass: true,
    issues: [],
    position: { takesStance: true, stance: 'Totals move slowly.', recommendsEverythingEqually: false, picks: [], notes: '' },
    summary: 'Ready.',
  });
}

const sharedPlan = {
  rationale: 'Top results skip the numbers.',
  intent: 'Informational',
  difficulty: 'Moderate',
  zeroClickRisk: 'Low',
  serpFeatures: [],
  secondaryKeywords: [],
  paaQuestions: [],
  entities: [],
  competitors: [],
  contentGaps: [],
  snippetTarget: { question: '', format: 'paragraph', answer: '' },
  rejected: [],
};

const sharedAngle = {
  contrarianTake: '',
  defensible: true,
  weakness: '',
  informationGain: [],
  shapeRationale: 'The numbers carry it.',
  bylineRationale: 'The site has one voice for this.',
};

// ------------------------------------------------------------------ PunterGang

const WINDOW_URL = 'https://www.premierleague.com/news/transfer-window-dates';
const STATS_URL = 'https://www.premierleague.com/stats/clubs';

const footballResearch = {
  summary: 'The January window opens on 1 January 2027 with Arsenal and Chelsea the top scorers.',
  facts: [
    { fact: 'The Premier League January transfer window runs from 1 January to 2 February 2027.', sourceUrl: WINDOW_URL, tier: 'primary', date: '2026-11', publisher: 'Premier League' },
    { fact: 'Arsenal have scored 31 league goals in 17 matches this season.', sourceUrl: STATS_URL, tier: 'primary', date: '2026-12', publisher: 'Premier League' },
    { fact: 'Chelsea have scored 25 league goals in 17 matches this season.', sourceUrl: STATS_URL, tier: 'primary', date: '2026-12', publisher: 'Premier League' },
  ],
  products: [],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  keywords: { primary: 'january transfer window team totals', secondary: [] },
  competitorNotes: 'Top pages list rumours.',
  faqIdeas: [],
} as ResearchDossier;

const footballSources = [{ label: 'Premier League club stats', url: STATS_URL }];

const footballTakeaways = {
  type: 'key-takeaways',
  title: 'Key takeaways',
  alt: 'The window runs from 1 January to 2 February 2027, and Arsenal have 31 league goals in 17 matches.',
  sources: [{ label: 'Premier League', url: WINDOW_URL }, ...footballSources],
  assumptions: [],
  data: {
    points: [
      'The window runs from 1 January to 2 February 2027.',
      'Arsenal have 31 league goals in 17 matches.',
      'A new striker rarely changes a team total in its first month.',
    ],
  },
};

const goalBars = {
  type: 'bar-chart',
  title: 'League goals after 17 matches',
  alt: 'Arsenal have 31 league goals and Chelsea 25.',
  sources: footballSources,
  assumptions: [],
  data: { unit: 'goals', bars: [{ label: 'Arsenal', value: 31 }, { label: 'Chelsea', value: 25 }] },
};

const arsenalTiles = (goals: number) => ({
  type: 'stat-tiles',
  title: 'Arsenal so far',
  alt: `Arsenal have ${goals} league goals in 17 matches.`,
  sources: footballSources,
  assumptions: [],
  data: { tiles: [{ label: 'League goals', value: goals }, { label: 'Matches', value: 17 }] },
});

const footballDraft = [
  graphicBlockMarkdown(footballTakeaways),
  '## Where January transfer window team totals stand',
  'January transfer window team totals start from where the clubs are now. The window opens on 1 January.',
  'Arsenal lead the scoring, with Chelsea next, on the Premier League club stats.',
  graphicBlockMarkdown(goalBars),
  '## What it means for team totals',
  'A signing needs time to settle. Arsenal start from a high base.',
  graphicBlockMarkdown(arsenalTiles(33)),
  'Totals move slowly in the first month of a new signing.',
].join('\n\n');

const footballBrief = {
  seoTitle: 'January transfer window team totals: a betting guide',
  dek: 'What a new striker does to team total markets in its first month, from the January transfer window dates and the goals each club has scored so far.',
  slug: 'graphics-pipeline-january-window-totals',
  kind: 'Season guide',
  searchIntent: 'Informational',
  primaryKeyword: 'january transfer window team totals',
  secondaryKeywords: [],
  tags: ['premier league', 'transfers', 'team totals', 'football'],
  wordCountTarget: 600,
  sections: [
    { heading: 'Key takeaways', kind: 'key-takeaways', extractable: false, points: ['Window dates', 'Scoring rates'] },
    { heading: 'Where things stand', kind: 'state-of-play', extractable: true, points: ['Window dates'] },
  ],
  faq: [],
  graphics: [
    { type: 'key-takeaways', section: 'opening', title: 'Key takeaways', data: 'The window dates and the Arsenal scoring rate.' },
    { type: 'bar-chart', section: 'Where things stand', title: 'League goals after 17 matches', data: 'Arsenal 31 and Chelsea 25.' },
    { type: 'stat-tiles', section: 'What it means for team totals', title: 'Arsenal so far', data: '31 goals in 17 matches.' },
  ],
};

test('a PunterGang football guide is outlined and written with graphics, and assembles with every one passing', { skip }, async () => {
  const article = await insertArticle({
    platform_id: 'peakodds',
    edition_id: 'au',
    title: 'January transfer window and team totals',
    category: 'Football',
    post_type: 'guide',
    stage: 'outline',
    status: 'queued',
    lease_expires_at: null,
    research: JSON.stringify(footballResearch),
    keyword_plan: JSON.stringify({
      ...sharedPlan,
      primaryKeyword: 'january transfer window team totals',
      winningFormat: 'Season guide',
      wordCountTarget: 600,
      titleOptions: ['January transfer window and Premier League team totals'],
      metaDescription: 'What the January window means for team totals.',
    } satisfies KeywordPlan),
    editorial_angle: JSON.stringify({
      ...sharedAngle,
      thesis: 'A January signing rarely moves a team total in its first month.',
      reader: 'Someone who bets team goal totals through winter.',
      shape: 'punter-guide',
      byline: 'puntergang',
    } satisfies EditorialAngle),
  });

  const outline = await runNext('peakodds', () => JSON.stringify(footballBrief));
  assert.match(outline[0].prompt, /Graphic types for this piece, and the data each needs:\n- key-takeaways:/);
  assert.match(outline[0].prompt, /"sport": "Football", "kind": "xg-race"/, "the progression kinds narrowed to the article's sport");
  assert.doesNotMatch(outline[0].prompt, /- spec-comparison:/, 'no SleekDrops graphic is offered on PunterGang');
  assert.match(outline[0].prompt, /The shape's Key takeaways section is drawn as a key-takeaways graphic/);
  const outlined = await reload(article.id);
  assert.deepEqual(
    (outlined.outline as ContentBrief).graphics?.map((graphic) => graphic.type),
    ['key-takeaways', 'bar-chart', 'stat-tiles'],
  );

  const write = await runNext('peakodds', () => footballDraft);
  assert.match(write[0].prompt, /- The piece opens with its Key takeaways as a key-takeaways graphic titled "Key takeaways"/);
  assert.match(write[0].prompt, /"graphics": \[\s*\{[^}]*"type": "key-takeaways"/, 'the plan reaches the writer on the brief');

  await runNext('peakodds', passingReview);
  const reviewed = await reload(article.id);
  assert.equal(reviewed.stage, 'assemble', JSON.stringify(reviewed.seo_review?.issues));

  const assemble = await runNext('peakodds', (call) => {
    assert.match(call.prompt, /^Repair each graphic below/);
    return JSON.stringify({ graphics: [{ block: 3, graphic: arsenalTiles(31) }] });
  });
  assert.equal(assemble.length, 1, 'one repair call');
  assert.match(assemble[0].prompt, /Block 3, as written:\n.*\n {2}- fails: data\.tiles\.0\.value 33 is not in the research notes/);

  const assembled = await reload(article.id);
  assert.equal(assembled.stage, 'image');
  const body = assembled.draft_md ?? '';
  const blocks = graphicBlocks(body);
  assert.equal(blocks.length, 3);
  assert.ok(isTakeawaysBlock(blocks[0]) && body.startsWith(graphicBlockMarkdown(footballTakeaways)), 'the takeaways open the body');
  assert.deepEqual(JSON.parse(blocks[2].json ?? ''), arsenalTiles(31));
  const menu = articleGraphicMenu('peakodds', 'Football');
  assert.ok(menu);
  assert.deepEqual(
    graphicProblems(body, { platform: menu.platform, sport: menu.sport, evidence: footballResearch, compliance: promptContextFromSeed(peakoddsSeed, 'au') }),
    [],
  );
  assert.match(await latestSummary(article.id, 'assembler'), /; 2 graphics kept, 1 repaired$/);
});

// ------------------------------------------------------------------ SleekDrops

const CHOICE_URL = 'https://www.choice.com.au/stick-vacuums';
const SHOP_URL = 'https://www.jbhifi.com.au/products/shark-detect-pro';

const homeResearch = {
  summary: 'Battery life, not suction, splits the two stick vacuums.',
  facts: [
    { fact: 'Choice measured 61 minutes of run time on the Shark Detect Pro in eco mode.', sourceUrl: CHOICE_URL, tier: 'independent-test', date: '2026-05', publisher: 'Choice' },
    { fact: 'Choice measured 54 minutes of run time on the Dyson V15 Detect in eco mode.', sourceUrl: CHOICE_URL, tier: 'independent-test', date: '2026-05', publisher: 'Choice' },
  ],
  products: [],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [{ product: 'Shark Detect Pro', value: 699, currency: 'AUD', dateChecked: '2026-11-20', sourceUrl: SHOP_URL, retailer: 'JB Hi-Fi' }],
  testedClaims: [],
  keywords: { primary: 'stick vacuum battery life', secondary: [] },
  competitorNotes: 'Top pages compare suction.',
  faqIdeas: [],
} as unknown as ResearchDossier;

const homeTakeaways = {
  type: 'key-takeaways',
  title: 'Key takeaways',
  alt: 'Choice measured 61 minutes of eco run time on the Shark Detect Pro and 54 minutes on the Dyson V15 Detect.',
  sources: [{ label: 'Choice', url: CHOICE_URL }],
  assumptions: [],
  data: {
    points: [
      'The Shark Detect Pro ran 61 minutes in eco mode in Choice testing.',
      'The Dyson V15 Detect ran 54 minutes in the same test.',
      'Battery life, not suction, is what splits these two.',
    ],
  },
};

const runTimes = {
  type: 'spec-comparison',
  title: 'Run time in eco mode',
  alt: 'Choice measured 61 minutes on the Shark Detect Pro and 54 minutes on the Dyson V15 Detect.',
  sources: [{ label: 'Choice', url: CHOICE_URL }],
  assumptions: [],
  data: { products: ['Shark Detect Pro', 'Dyson V15 Detect'], rows: [{ label: 'Eco run time', values: ['61 minutes', '54 minutes'] }] },
};

const whoFor = {
  type: 'who-its-for',
  title: 'Who the Shark suits',
  alt: 'Good for flats with hard floors; not for big carpeted homes.',
  sources: [{ label: 'Choice', url: CHOICE_URL }],
  assumptions: [],
  data: { goodFor: ['Flats with mostly hard floors'], notFor: ['Large homes with deep carpet'] },
};

const staleSnapshot = {
  type: 'price-snapshot',
  title: 'What the Shark costs',
  alt: 'The Shark Detect Pro at JB Hi-Fi.',
  sources: [{ label: 'JB Hi-Fi', url: SHOP_URL }],
  assumptions: [],
  data: { date: '2026-12-01', currency: 'AUD', prices: [{ retailer: 'JB Hi-Fi', price: 649 }] },
};

const currentSnapshot = {
  ...staleSnapshot,
  data: { date: '2026-11-20', currency: 'AUD', prices: [{ retailer: 'JB Hi-Fi', price: 699 }] },
};

const homeDraft = [
  graphicBlockMarkdown(homeTakeaways),
  'Stick vacuum battery life decides which of these two lasts the week. Choice timed both in eco mode.[1]',
  graphicBlockMarkdown(runTimes),
  '## Stick vacuum battery life: who should buy the Shark',
  'The Shark ran longer on one charge.[1]',
  graphicBlockMarkdown(whoFor),
  '## What it costs',
  'Prices move, so check before you buy.',
  graphicBlockMarkdown(currentSnapshot),
  graphicBlockMarkdown(staleSnapshot),
].join('\n\n');

const homeBrief = {
  seoTitle: 'Stick vacuum battery life: Shark against Dyson',
  dek: 'Which stick vacuum runs longer on one charge, from the run times Choice measured in eco mode, and who each one suits in a flat with hard floors.',
  slug: 'graphics-pipeline-stick-vacuum-battery',
  kind: 'Comparison',
  searchIntent: 'Informational',
  primaryKeyword: 'stick vacuum battery life',
  secondaryKeywords: [],
  tags: ['vacuums', 'battery', 'home', 'cleaning'],
  wordCountTarget: 600,
  sections: [
    { heading: 'Key takeaways', kind: 'key-takeaways', extractable: false, points: ['Run times'] },
    { heading: 'Who should buy the Shark', kind: '', extractable: true, points: ['Run time'] },
  ],
  faq: [],
  graphics: [
    { type: 'key-takeaways', section: 'opening', title: 'Key takeaways', data: 'The Choice run times.' },
    { type: 'spec-comparison', section: 'opening', title: 'Run time in eco mode', data: 'The Choice run times.' },
    { type: 'who-its-for', section: 'Who should buy the Shark', title: 'Who the Shark suits', data: 'Run time against floor type.' },
  ],
};

test('a SleekDrops article is written with graphics, drops the one its research cannot back, and publishes them', { skip }, async (t) => {
  const github = fakeGitHub(t, dispatched);
  const article = await insertArticle({
    platform_id: 'sleekdrops',
    edition_id: 'au',
    title: 'Stick vacuum battery life',
    category: 'Home',
    post_type: 'article',
    stage: 'outline',
    status: 'queued',
    lease_expires_at: null,
    hero_image_url: 'https://images.sleekdrops.com/stick-vacuum.jpg',
    hero_alt: 'A stick vacuum on a timber floor.',
    research: JSON.stringify(homeResearch),
    keyword_plan: JSON.stringify({
      ...sharedPlan,
      primaryKeyword: 'stick vacuum battery life',
      winningFormat: 'Comparison',
      wordCountTarget: 600,
      titleOptions: ['Stick vacuum battery life: Shark against Dyson'],
      metaDescription: 'Which stick vacuum runs longer.',
    } satisfies KeywordPlan),
    editorial_angle: JSON.stringify({
      ...sharedAngle,
      thesis: 'Battery life decides which stick vacuum to buy.',
      reader: 'Someone in a flat with hard floors.',
      shape: 'question-led',
      byline: 'home',
    } satisfies EditorialAngle),
  });

  const outline = await runNext('sleekdrops', () => JSON.stringify(homeBrief));
  assert.match(outline[0].prompt, /- spec-comparison:/);
  assert.doesNotMatch(outline[0].prompt, /- score-bars:|- value-chart:/, 'no score graphic for an article with no scores of its own');
  assert.match(outline[0].prompt, /The shape's Key takeaways section is drawn as a key-takeaways graphic/);
  const write = await runNext('sleekdrops', () => homeDraft);
  assert.match(write[0].prompt, /- The piece opens with its Key takeaways as a key-takeaways graphic titled "Key takeaways"/);
  await runNext('sleekdrops', passingReview);
  const homeReviewed = await reload(article.id);
  assert.equal(homeReviewed.stage, 'assemble', JSON.stringify(homeReviewed.seo_review?.issues));

  const assemble = await runNext('sleekdrops', () => JSON.stringify({ graphics: [{ block: 5, graphic: null }] }));
  assert.match(assemble[0].prompt, /Block 5, as written:\n.*\n {2}- fails: data\.prices\.0\.price AUD 649 has no price seen on 2026-12-01 in the research/);
  const assembled = await reload(article.id);
  const homeGraphics = ['key-takeaways', 'spec-comparison', 'who-its-for', 'price-snapshot'];
  assert.deepEqual(graphicBlocks(assembled.draft_md ?? '').map((block) => JSON.parse(block.json ?? '').type), homeGraphics);
  const listedSources = assembled.frontmatter?.sources;
  assert.ok(Array.isArray(listedSources));
  assert.deepEqual(
    listedSources.map((source: { url: string }) => source.url),
    [CHOICE_URL, SHOP_URL],
    'the shop only the price graphic cites is listed, so its source line links to it',
  );
  assert.match(await latestSummary(article.id, 'assembler'), /; 3 graphics kept, dropped graphic 5 \(data\.prices\.0\.price AUD 649 has no price seen on 2026-12-01 in the research\)$/);
  const menu = articleGraphicMenu('sleekdrops', 'Home');
  assert.ok(menu);
  assert.deepEqual(
    graphicProblems(assembled.draft_md ?? '', { platform: menu.platform, sport: null, evidence: homeResearch, compliance: promptContextFromSeed(sleekdropsSeed, 'au') }),
    [],
  );

  await runNext('sleekdrops', () => {
    throw new Error('an operator-supplied hero needs no model');
  });
  await runNext('sleekdrops', () => JSON.stringify({ issues: [], problems: [], edits: [], canGoOut: true, summary: 'Every fact is in the research.' }));
  await withEnv(SITE_ENV, () =>
    runNext('sleekdrops', () => {
      throw new Error('publishing needs no model');
    }),
  );
  const published = await reload(article.id);
  assert.equal(published.stage, 'done');
  const [post] = await q<{ body_md: string }>("SELECT body_md FROM posts WHERE platform_id = 'sleekdrops' AND slug = $1", [homeBrief.slug]);
  const stored = graphicBlocks(post.body_md).map((block) => JSON.parse(block.json ?? '') as { type: string; alt: string; sources: unknown[] });
  assert.deepEqual(stored.map((graphic) => graphic.type), homeGraphics);
  assert.ok(stored.every((graphic) => graphic.alt.length > 0 && graphic.sources.length > 0), 'every stored graphic carries its alt text and sources');
  assert.equal(github.calls.length, 1, 'the site rebuilds with the new post');
});
