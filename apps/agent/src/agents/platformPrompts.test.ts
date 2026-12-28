// What a platform other than SleekDrops gets told. The SleekDrops prompts are
// pinned byte for byte in prompts.snapshot.test.ts; this file pins the other
// half of the change - that every brand-specific line follows the platform and
// edition a piece is written for, and that a platform's goal for a stage
// reaches that stage.
//
// The SEO reviewer and editor read the published corpus. noDatabase points
// them at no database at all, so this test never reads a real one - and an
// unreachable database only means no corpus (content/corpus.test.ts).
import '../lib/testOffline.js';
import '../db/noDatabase.js';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';

// The image stage stands down without somewhere to upload to; nothing is ever
// uploaded here, because the model stub answers before any image exists.
process.env.SUPABASE_URL = 'https://platform-prompts.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'platform-prompts-key';

const { UsageTracker } = await import('../llm/index.js');
const { withModelStub } = await import('../llm/modelStub.js');
const context = await import('./context.js');
const { scoutQueries, scoutRequest } = await import('./topicScout.js');
const researcher = await import('./researcher.js');
const { runKeywordStrategist } = await import('./keywordStrategist.js');
const { runAngleEditor } = await import('./angleEditor.js');
const { runOutliner } = await import('./outliner.js');
const { runWriter } = await import('./writer.js');
const { runSeoReviewer } = await import('./seoReviewer.js');
const { runEditor } = await import('./editor.js');
const { runImageAgent } = await import('./imageAgent.js');
const { runAssembler } = await import('./assembler.js');
const { peakoddsSeed } = await import('../platform/peakodds/index.js');
const { sleekdropsSeed } = await import('../platform/sleekdrops/index.js');
const { selectShape, shapeRecord, structureBrief } = await import('../content/shapes.js');
const { appendComplianceFooter } = await import('../content/compliance.js');

import type { SweepDeps } from './researcher.js';
import type { StubbedCall } from '../llm/modelStub.js';
import type { AgentId, PlatformSeed } from '../platform/types.js';
import { resolvesPublicly } from '../tools/publicAddressFake.js';
import type {
  ArticleRow,
  ContentBrief,
  EditorialAngle,
  KeywordPlan,
  ResearchDossier,
} from '../pipeline/types.js';

const { promptContextFromSeed, siteContext, withAgentGoal } = context;

const AGENTS: AgentId[] = [
  'scout',
  'research',
  'keyword',
  'angle',
  'outline',
  'write',
  'seo_review',
  'edit',
  'image',
];

const seed: PlatformSeed = {
  platform: {
    id: 'testbrand',
    name: 'Testbrand',
    bylineName: 'Testbrand Desk',
    brandText: 'Testbrand (testbrand.example) previews football for a worldwide audience.',
    audience: 'football fans',
    categories: ['AFL', 'NRL'],
    postTypes: ['guide', 'article'],
    articleShapes: ['question-led', 'head-to-head', 'ranked-list'],
    editorialRules: 'Testbrand rules: no promises about any result.',
    monetisation: 'none',
    blockedLinkDomains: [],
    blockedTopics: [],
    scoutQueries: ['platform query'],
    agentGoals: Object.fromEntries(AGENTS.map((agent) => [agent, `Goal for the ${agent} stage.`])),
    publishTarget: {
      githubRepoEnv: 'TESTBRAND_REPO',
      siteUrlEnv: 'TESTBRAND_URL',
      rebuildHookEnv: null,
      dispatchEventType: 'testbrand-content-updated',
    },
  },
  editions: [
    {
      id: 'global',
      name: 'Global',
      timeZone: 'UTC',
      currency: null,
      locale: 'en-GB',
      scoutQueries: ['edition query'],
      complianceFooter: '',
    },
  ],
};
const ctx = promptContextFromSeed(seed, 'global');

/** 06:00 in Sydney on the 13th, 20:00 UTC on the 12th: the edition decides the day. */
const NOW = new Date('2026-07-12T20:00:00.000Z');
const EVENT = '2026-07-18T09:35:00.000Z';

const dossier: ResearchDossier = {
  summary: 'Carlton host Collingwood with both sides in form.',
  facts: [
    {
      fact: 'Carlton have won four in a row.',
      sourceUrl: 'https://www.afl.com.au/news/1',
      tier: 'primary',
      date: '2026-07-10',
      publisher: 'AFL',
    },
  ],
  products: [],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  keywords: { primary: 'carlton vs collingwood tips', secondary: [] },
  competitorNotes: '',
  faqIdeas: [],
};

const plan = {
  primaryKeyword: 'carlton vs collingwood tips',
  rationale: 'Thin results.',
  intent: 'Informational',
  difficulty: 'Moderate',
  zeroClickRisk: 'Low',
  serpFeatures: [],
  winningFormat: 'Question-led explainer',
  wordCountTarget: 900,
  secondaryKeywords: [],
  paaQuestions: [],
  entities: [],
  competitors: [],
  contentGaps: [],
  snippetTarget: { question: '', format: 'paragraph', answer: '' },
  titleOptions: [],
  metaDescription: '',
  rejected: [],
} as KeywordPlan;

const angle = {
  thesis: 'Carlton cover the line.',
  reader: 'A fan picking a line bet.',
  contrarianTake: 'The favourite is overrated.',
  defensible: true,
  weakness: '',
  informationGain: [],
  shape: 'question-led',
  shapeRationale: 'Fans ask questions.',
  byline: 'desk',
  bylineRationale: 'House voice.',
} as EditorialAngle;

const shape = shapeRecord(selectShape({ platform: ctx.platform, postType: 'article', angle }));

const brief = {
  seoTitle: 'Carlton vs Collingwood tips',
  dek: 'Who covers the line.',
  slug: 'carlton-vs-collingwood-tips',
  author: 'desk',
  kind: 'Match preview',
  searchIntent: 'Informational',
  primaryKeyword: 'carlton vs collingwood tips',
  secondaryKeywords: [],
  tags: ['afl'],
  wordCountTarget: 900,
  sections: [{ heading: 'Who wins?', kind: 'question', points: ['form'] }],
  faq: [],
  structureShape: shape,
} as ContentBrief;

const article = (overrides: Partial<ArticleRow> = {}): ArticleRow =>
  ({
    id: '22222222-3333-4444-5555-666666666666',
    platform_id: 'testbrand',
    edition_id: 'global',
    event_starts_at: null,
    topic_id: null,
    title: 'Carlton vs Collingwood tips',
    slug: 'carlton-vs-collingwood-tips',
    category: 'AFL',
    post_type: 'article',
    research: dossier,
    keyword_plan: plan,
    editorial_angle: angle,
    structure_shape: shape,
    outline: brief,
    draft_md: '## Who wins?\n\nCarlton have won four in a row.[1]',
    seo_review: null,
    frontmatter: null,
    affiliate_links: null,
    hero_image_url: null,
    hero_alt: null,
    feedback: null,
    revision_round: 0,
    assembly_rewrite_round: 0,
    ...overrides,
  }) as ArticleRow;

const replies: Array<[RegExp, string]> = [
  [/^Name the image searches/, '{"searches": [{"query": "football under lights", "of": "product"}]}'],
  [/^Pick the photograph/, '{"pick": null, "alt": null, "reason": "It shows no football."}'],
  [/^Plan web research/, '{"primary": ["carlton team news"]}'],
  [/^Synthesize a research dossier/, JSON.stringify(dossier)],
  [/^Propose the search queries/, '{"candidates": ["carlton vs collingwood tips"]}'],
  [/You are a senior SEO strategist/, JSON.stringify(plan)],
  [/You are the commissioning editor/, JSON.stringify(angle)],
  [/Create the SEO content brief/, JSON.stringify(brief)],
  [/^Audit every specific/, '{"claims": [], "notes": ""}'],
  [
    /Return JSON:\n\{"dimensions"/,
    JSON.stringify({
      dimensions: { evidence: 90, position: 90, structure: 90, citability: 90, links: 90 },
      score: 90,
      pass: true,
      issues: [],
      position: { takesStance: true, stance: 'Carlton.', recommendsEverythingEqually: false, picks: [] },
      summary: 'Fine.',
    }),
  ],
];

/** The image agent with a web that has a new photo for every search, and a model that turns them all down. */
async function lookForAPhoto(): Promise<unknown> {
  let shade = 0;
  const photo = () => sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: (shade += 40), g: 90, b: 160 } } }).jpeg().toBuffer();
  return runImageAgent(ctx, article(), 'm', 'gemini-2.5-flash-image', tracker(), {
    listPosts: async () => [],
    searchImages: async () => [{ url: 'https://cdn.example/photo.jpg', page: 'https://www.example.com/', description: 'A photo' }],
    fetch: async () => new Response(new Uint8Array(await photo())),
    resolve: resolvesPublicly,
  });
}

/** A search with one result for every query and no page behind it: research stops at a search that finds nothing. */
const found: SweepDeps = {
  search: async (queries) =>
    queries.map((query) => ({ query, results: [{ title: 'Found', url: 'https://found.example', content: 'A page about it.' }] })),
  readPage: () => Promise.reject(new Error('there is no page to read in this test')),
};

/** Every call one agent run makes, with the clock at NOW. */
async function callsOf(
  run: () => Promise<unknown>,
  reply: (call: StubbedCall) => string = (call) =>
    replies.find(([pattern]) => pattern.test(call.prompt))?.[1] ?? '{}',
): Promise<StubbedCall[]> {
  const calls: StubbedCall[] = [];
  mock.timers.enable({ apis: ['Date'], now: NOW });
  try {
    await withModelStub(async (call) => {
      calls.push(call);
      if (call.kind === 'image') throw new Error('no image from a stub');
      return reply(call);
    }, run);
  } catch {
    // Whatever the agent made of the stub's replies, the calls are the subject.
  } finally {
    mock.timers.reset();
  }
  assert.ok(calls.length > 0, 'the agent made no model call');
  return calls;
}

/** Text only an Australian edition, or SleekDrops itself, may carry. */
const AUSTRALIAN = /SleekDrops|\bAUD\b|Sydney|Australia|\bAU\b|A\$/;

const tracker = () => new UsageTracker();
const goal = (agent: AgentId) => `Goal for the ${agent} stage.`;

test('siteContext is built from the platform and the edition', () => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  try {
    const text = siteContext(ctx);
    assert.ok(text.startsWith('Testbrand (testbrand.example) previews football'));
    assert.match(text, /Today's date is 2026-07-12\./, 'the UTC edition is still on the 12th');
    assert.match(text, /Categories: AFL, NRL\./);
    assert.match(text, /Post types the pipeline may produce: guide, article\.\n- guide: .*\n- article: /);
    assert.doesNotMatch(text, /roundup/);
    assert.match(text, /one accountable entity, Testbrand Desk,/);
    assert.doesNotMatch(text, AUSTRALIAN);
  } finally {
    mock.timers.reset();
  }
});

test('a platform goal is appended to a stage, and only to that stage', () => {
  const system = withAgentGoal(ctx, 'write', 'SYSTEM');
  assert.match(system, /^SYSTEM\n\nTESTBRAND GOAL FOR THIS STAGE/);
  assert.ok(system.endsWith(goal('write')));
  const noGoals = { ...ctx, platform: { ...ctx.platform, agentGoals: {} } };
  assert.equal(withAgentGoal(noGoals, 'write', 'SYSTEM'), 'SYSTEM');
});

test('the scout searches the platform queries, then the edition queries', () => {
  assert.deepEqual(scoutQueries(ctx), ['platform query', 'edition query']);
  const request = scoutRequest(ctx, [], '');
  assert.match(request.prompt ?? '', /content topics for Testbrand that are trending/);
  assert.match(request.prompt ?? '', /postType must be one of: guide, article\. category one of: AFL, NRL\./);
  assert.ok(request.system?.endsWith(goal('scout')));
  assert.doesNotMatch(`${request.system}\n${request.prompt}`, AUSTRALIAN);
  assert.match(request.prompt ?? '', /confirm they are current, still available, and not a rerun/);
});

test('every stage tells the model about this platform, with its goal', async () => {
  const runs: Array<[AgentId, () => Promise<unknown>]> = [
    ['research', () => researcher.runResearcher(ctx, article({ research: null }), null, 'm', tracker(), found)],
    ['keyword', () => runKeywordStrategist(ctx, article(), null, 'm', tracker())],
    ['angle', () => runAngleEditor(ctx, article(), null, 'm', tracker())],
    ['outline', () => runOutliner(ctx, article(), 'm', tracker())],
    ['write', () => runWriter(ctx, article(), null, 'm', tracker())],
    ['seo_review', () => runSeoReviewer(ctx, article(), 'm', tracker())],
    ['edit', () => runEditor(ctx, article(), 'm', tracker())],
    ['image', lookForAPhoto],
  ];
  for (const [agent, run] of runs) {
    for (const call of (await callsOf(run)).filter(({ kind }) => kind === 'chat')) {
      assert.match(call.system ?? '', /^Testbrand \(testbrand\.example\)/, `${agent} system text`);
      assert.ok(call.system?.endsWith(goal(agent)), `${agent} carries its goal`);
      assert.doesNotMatch(`${call.system}\n${call.prompt}`, AUSTRALIAN, agent);
    }
  }
});

test('the picture made when no photo will do carries the image goal', async () => {
  const calls = await callsOf(lookForAPhoto);
  assert.deepEqual(
    calls.map(({ kind, images }) => [kind, images?.length ?? 0]),
    [
      ['chat', 0],
      ['chat', 1],
      ['chat', 0],
      ['chat', 1],
      ['image', 0],
    ],
  );
  assert.ok(calls.at(-1)?.prompt.endsWith(goal('image')));
});

test('the angle stage and the outline choose only among the platform shapes', async () => {
  const [call] = await callsOf(() => runAngleEditor(ctx, article(), null, 'm', tracker()));
  // Only the platform's shapes offered for an article: ranked-list is a roundup and guide shape.
  assert.match(call.prompt, /"shape": one of "question-led" \| "head-to-head",/);
  assert.doesNotMatch(call.prompt, /verdict-first|ranked-list/);
  assert.match(call.prompt, /The piece publishes as Testbrand Desk whatever you choose/);
  for (const seedId of ['a', 'b', 'c', 'd', 'e']) {
    const picked = selectShape({ platform: ctx.platform, postType: 'newsletter', angle: null, seed: seedId });
    assert.ok(ctx.platform.articleShapes.includes(picked.id), picked.id);
  }
  assert.match(structureBrief(shape, ctx.platform), /stops two\nTestbrand articles sharing a silhouette/);
});

test('an edition with no currency is never asked for one', async () => {
  const research = await callsOf(() =>
    researcher.runResearcher(ctx, article({ research: null }), null, 'm', tracker(), found),
  );
  const synthesis = research.find((call) => /^Synthesize/.test(call.prompt));
  assert.ok(synthesis);
  assert.match(synthesis.prompt, /before it enters the dossier\. Prices\n  move weekly;/);
  assert.match(synthesis.prompt, /"currency": string \(ISO\),/);

  const [discovery] = await callsOf(() =>
    researcher.runProductDiscovery(ctx, article(), null, 'tips', 'm', tracker()),
  );
  assert.match(discovery.prompt, /- approxPrice is always "": this edition quotes no currency amounts\./);
  assert.doesNotMatch(`${discovery.system}\n${discovery.prompt}`, AUSTRALIAN);
  assert.match(discovery.prompt, /### Search: "best tips"\n/);

  const [writer] = await callsOf(() => runWriter(ctx, article(), null, 'm', tracker()));
  assert.match(writer.system ?? '', /no currency amounts/);
  assert.doesNotMatch(writer.prompt, /manufacturer's RRP|Product link slugs/);
});

for (const editionId of ['global', 'au']) {
  test(`PunterGang ${editionId} previews use the same price and table rules across writing, editing and review`, async () => {
    const sports = promptContextFromSeed(peakoddsSeed, editionId);
    // Older previews have no event_starts_at. Assembly still requires the table.
    const preview = article({
      platform_id: sports.platform.id,
      edition_id: editionId,
      post_type: 'preview',
      outline: { ...brief, author: 'value' }, // This beat otherwise asks for a retail price.
    });
    const [writer] = await callsOf(() => runWriter(sports, preview, null, 'm', tracker()));
    const [editor] = await callsOf(() => runEditor(sports, preview, 'm', tracker()));
    const review = await callsOf(() => runSeoReviewer(sports, preview, 'm', tracker()));
    const audit = review.find((call) => call.prompt.startsWith('Audit every specific'));
    const score = review.find((call) => call.prompt.includes('Score these dimensions'));
    assert.ok(audit && score);
    assert.match(audit.prompt, /exact fixture, market, selection, decimal price, source/);
    assert.match(score.prompt, /No links are required/);
    for (const call of [writer, editor, score]) {
      const text = `${call.system}\n${call.prompt}`;
      assert.match(text, /Market \| Selection \| Indicative odds \(decimal\) \| As at/);
      assert.match(text, /YYYY-MM-DD HH:MM with an explicit time zone/);
      assert.match(text, /odds-comparison or news source/);
      assert.match(text, /Never use placeholders/);
      assert.match(text, /odds from a different fixture/);
      assert.match(text, /Preserve only \/go\/ links attached by editors/);
      assert.doesNotMatch(text, /Amazon|Where to buy|link column|RRP|Product link slugs|Never cite, quote|ship a comparison table/);
      assert.equal(text.includes('no currency amounts anywhere, including ticket prices'), editionId === 'global');
      if (editionId === 'global') assert.doesNotMatch(text, /\$\d/);
    }
  });
}

test('the editor is not shown the footer of an assembled page, and hands the draft back as it got it', async () => {
  const sports = promptContextFromSeed(peakoddsSeed, 'au');
  const assembled = (body: string) => appendComplianceFooter(body, sports.edition);
  for (const [draft_md, expected] of [
    [assembled('Swans by a goal.'), assembled('Swans by two goals.')],
    ['Swans by a goal.', 'Swans by two goals.'],
  ]) {
    const { body } = await withModelStub(
      async ({ prompt }) => {
        assert.ok(prompt.includes('Swans by a goal.') && !prompt.includes(sports.edition.complianceFooter));
        return 'Swans by two goals.';
      },
      () => runEditor(sports, article({ draft_md }), 'm', tracker()),
    );
    assert.equal(body, expected);
  }
});

test('a PunterGang article without picks still follows its edition and link rules', async () => {
  const sports = promptContextFromSeed(peakoddsSeed, 'global');
  const [writer] = await callsOf(() => runWriter(sports, article(), null, 'm', tracker()));
  assert.match(writer.system ?? '', /no currency amounts/);
  assert.doesNotMatch(writer.system ?? '', /needs at least one sourced pick|Where to buy/);
});

const NEVER_FROM_MEMORY = `- Facts come from the research dossier / live search evidence you are given,
  never from memory. If the evidence doesn't say it, you don't know it.`;
const BACKGROUND_HEADING = 'Background knowledge - the one thing you may take from memory:';

for (const [name, seedForMode, editionId] of [
  ['shopping', sleekdropsSeed, 'au'],
  ['betting', peakoddsSeed, 'global'],
] as const) {
  test(`on a ${name} platform only the writer may use undated background, and never for a specific`, async () => {
    const modeCtx = promptContextFromSeed(seedForMode, editionId);
    const betting = name === 'betting';

    const [writer] = await callsOf(() => runWriter(modeCtx, article(), null, 'm', tracker()));
    const system = writer.system ?? '';
    assert.ok(!system.includes(NEVER_FROM_MEMORY), 'the writer is not told both never and sometimes');
    assert.match(system, /Every specific comes from the research dossier you are given, never from\n  memory\./);
    assert.match(system, /The one exception\n  is undated background explanation/);
    assert.ok(system.includes(BACKGROUND_HEADING));
    assert.match(
      system,
      /Every specific still comes only from the dossier: numbers or measurements,\n  prices or price movements, specs, model numbers or standards, dates, years\n  or recency words \("latest", "new", "this year"\), statements attributed to\n  any source, and anything about whether a product is still sold\./,
    );
    assert.match(system, /never makes a claim about a specific named product, never ranks\n  or recommends one/);
    assert.match(
      system,
      betting
        ? /names no source, and gives way to the dossier wherever\n  the two disagree\./
        : /carries no citation marker, and gives way to the dossier wherever\n  the two disagree\./,
    );
    assert.match(system, /never to reach the\n  word count\./);
    assert.match(writer.prompt, /your only source of specifics/);
    assert.doesNotMatch(writer.prompt, /ONLY source of facts/);
    if (betting) {
      assert.match(system, /how a market settles/);
      assert.match(system, /teams, players, coaches, form, injuries, fixtures, a venue's\n  current state or odds is dated/);
      assert.match(system, /never implies a bet is likely to win/);
      assert.doesNotMatch(system, /buying principles/);
    } else {
      assert.match(system, /how a technology works, what a term means and general\n  buying principles/);
      assert.match(system, /never suggests one is better, safer or the latest/);
      assert.doesNotMatch(system, /teams, players/);
    }

    const scout = scoutRequest(modeCtx, [], '');
    const others: Array<[AgentId, () => Promise<Array<Pick<StubbedCall, 'system' | 'prompt'>>>]> = [
      ['scout', async () => [{ system: scout.system, prompt: scout.prompt ?? '' }]],
      ['research', () => callsOf(() => researcher.runResearcher(modeCtx, article({ research: null }), null, 'm', tracker(), found))],
      ['keyword', () => callsOf(() => runKeywordStrategist(modeCtx, article(), null, 'm', tracker()))],
      ['angle', () => callsOf(() => runAngleEditor(modeCtx, article(), null, 'm', tracker()))],
      ['outline', () => callsOf(() => runOutliner(modeCtx, article(), 'm', tracker()))],
      ['seo_review', () => callsOf(() => runSeoReviewer(modeCtx, article(), 'm', tracker()))],
      ['edit', () => callsOf(() => runEditor(modeCtx, article(), 'm', tracker()))],
    ];
    for (const [agent, calls] of others) {
      for (const call of await calls()) {
        const text = `${call.system}\n${call.prompt}`;
        assert.ok(text.includes(NEVER_FROM_MEMORY), `${agent} keeps never from memory`);
        assert.ok(!text.includes(BACKGROUND_HEADING), `${agent} gets no background allowance`);
      }
    }
  });
}

test('a currency edition writes its own money in the examples', async () => {
  const gbp = { ...ctx, edition: { ...ctx.edition, currency: 'GBP' } };
  const [discovery] = await callsOf(() =>
    researcher.runProductDiscovery(gbp, article(), null, 'tips', 'm', tracker()),
  );
  assert.match(discovery.prompt, /approxPrice is GBP and approximate \("about £2,899"\)/);
});

test('a country edition is told about its own country, not Australia', async () => {
  const uk = {
    ...ctx,
    edition: { ...ctx.edition, id: 'uk', name: 'United Kingdom', currency: 'GBP', locale: 'en-GB' },
  };
  const [keyword] = await callsOf(() => runKeywordStrategist(uk, article(), null, 'm', tracker()));
  assert.match(keyword.prompt, /- British buyers are the audience; include a UK-qualified variant if it is natural\./);
  const [angleCall] = await callsOf(() => runAngleEditor(uk, article(), null, 'm', tracker()));
  assert.match(angleCall.prompt, /worth buying above £300,/);
  assert.match(angleCall.prompt, /"British shoppers aged 25-45"/);
  assert.match(scoutRequest(uk, [], '').prompt ?? '', /actually on sale in the United Kingdom,/);
  for (const call of [keyword, angleCall]) {
    assert.doesNotMatch(`${call.system}\n${call.prompt}`, AUSTRALIAN);
  }
});

test('assembly stamps the edition day, its currency and the platform lists', async () => {
  const assembled = await runAssembler(ctx, article({ draft_md: 'Carlton have won four in a row.' }));
  assert.equal(assembled.frontmatter.pubDate, new Date().toISOString().slice(0, 10));
  assert.equal(Object.hasOwn(assembled.frontmatter, 'currency'), false, 'no currency edition');
  assert.equal(assembled.frontmatter.category, 'AFL');
  await assert.rejects(
    runAssembler(ctx, article({ category: 'Tech' })),
    /frontmatter\.category: "Tech" is not a Testbrand category \(AFL, NRL\)/,
  );
});

// ------------------------------------------------------------ event-bound

const citedDossier = {
  ...dossier,
  priceObservations: [
    {
      product: 'Carlton -6.5',
      value: 1.91,
      currency: 'unknown',
      retailer: 'Oddschecker',
      dateChecked: '2026-07-12',
      sourceUrl: 'https://www.oddschecker.com/afl/carlton-v-collingwood',
      observedAt: '2026-07-12T19:40:00Z',
    },
  ],
  eventStart: {
    startsAt: '2026-07-18T19:35:00+10:00',
    sourceUrl: 'https://www.afl.com.au/fixture',
    observedAt: '2026-07-12T19:30:00+00:00',
  },
};

test('an event-bound piece is researched under the event rules', async () => {
  const calls = await callsOf(
    () =>
      researcher.runResearcher(
        ctx,
        article({ research: null, event_starts_at: EVENT }),
        null,
        'm',
        tracker(),
        found,
      ),
    (call) =>
      /^Synthesize/.test(call.prompt) && !/could not be used/.test(call.prompt)
        ? JSON.stringify(dossier)
        : /^Synthesize/.test(call.prompt)
          ? JSON.stringify(citedDossier)
          : '{"primary": ["fixture"]}',
  );
  const [first, retry] = calls.filter((call) => /^Synthesize/.test(call.prompt));
  // The start time in UTC and as the edition's readers tell the time.
  assert.match(
    first.prompt,
    /EVENT-BOUND PIECE\. It previews an event the topic says starts at\n2026-07-18T09:35:00\.000Z \(Saturday,? 18 July 2026 at 09:35 UTC\)/,
  );
  assert.match(first.prompt, /"eventStart": \{"startsAt": string/);
  assert.match(first.prompt, /"sourceUrl": string,\n\s+"observedAt": string \(ISO 8601/);
  // A dossier without the citations is sent back, saying what is missing.
  assert.ok(retry, 'the uncited dossier was reprompted');
  assert.match(retry.prompt, /"eventStart" is required for an event-bound piece/);
});

test('a piece that is not event-bound is not held to the event rules', async () => {
  const calls = await callsOf(() =>
    researcher.runResearcher(ctx, article({ research: null }), null, 'm', tracker(), found),
  );
  for (const call of calls) assert.doesNotMatch(call.prompt, /EVENT-BOUND|eventStart|observedAt/);
  assert.equal(researcher.dossierCheck('article')(dossier), null);
});

test('the event evidence check names each missing citation', () => {
  assert.deepEqual(researcher.eventEvidenceProblems(citedDossier), []);
  assert.equal(researcher.dossierCheck('article', true)(citedDossier), null);

  const problems = researcher.eventEvidenceProblems({
    ...citedDossier,
    eventStart: { startsAt: '2026-07-18 19:35', sourceUrl: 'javascript:alert(1)', observedAt: '' },
    priceObservations: [
      ...citedDossier.priceObservations,
      { ...citedDossier.priceObservations[0], observedAt: '2026-07-12' },
      { ...citedDossier.priceObservations[0], sourceUrl: '' },
    ],
  });
  assert.equal(problems.length, 4);
  assert.match(problems[0], /eventStart\.startsAt/);
  assert.match(problems[1], /eventStart\.sourceUrl/);
  assert.match(problems[2], /eventStart\.observedAt/);
  assert.match(problems[3], /^2 of 3 priceObservations lack a sourceUrl or an observedAt time/);

  for (const sourceUrl of ['http:///url?opi=1', 42 as never]) {
    const [problem] = researcher.eventEvidenceProblems({ ...citedDossier, eventStart: { ...citedDossier.eventStart!, sourceUrl } });
    assert.match(problem, /eventStart\.sourceUrl/);
  }
});

test('an observation time in the future was not observed', () => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  try {
    assert.equal(
      researcher.isCitedObservation({ sourceUrl: 'https://odds.example/x', observedAt: '2026-07-12T21:00:00Z' }),
      false,
    );
    assert.equal(
      researcher.isCitedObservation({ sourceUrl: 'https://odds.example/x', observedAt: '2026-07-12T19:59:00Z' }),
      true,
    );
  } finally {
    mock.timers.reset();
  }
});

test('an event-bound piece quotes no approximate price', async () => {
  const problems = researcher.eventEvidenceProblems({
    ...citedDossier,
    products: [
      { name: 'Carlton', brand: '', approxPrice: '$1.91', amazonUrl: null, goSlug: 'carlton', notes: '' },
      { name: 'Collingwood', brand: '', approxPrice: '', amazonUrl: null, goSlug: 'collingwood', notes: '' },
    ],
  });
  assert.deepEqual(problems, [
    '1 product(s) carry an approxPrice - in an event-bound piece a price is quoted only as a cited priceObservation, so approxPrice is ""',
  ]);

  let products: ResearchDossier['products'] = [];
  const [discovery] = await callsOf(
    async () => {
      products = await researcher.runProductDiscovery(
        ctx,
        article({ event_starts_at: EVENT }),
        null,
        'tips',
        'm',
        tracker(),
      );
    },
    () => '{"products": [{"name": "Carlton", "brand": "", "approxPrice": "$1.91", "goSlug": "carlton", "notes": ""}]}',
  );
  assert.match(discovery.prompt, /approxPrice is always "": an event-bound piece quotes a price only where it is cited/);
  assert.deepEqual(products.map((product) => product.approxPrice), ['']);
});

test('a re-sweep keeps only the prices it can cite to the minute', () => {
  const [cited] = citedDossier.priceObservations;
  const kept = researcher.withCitedPricesOnly({
    priceObservations: [cited, { ...cited, observedAt: undefined }],
  });
  assert.deepEqual(kept.priceObservations, [cited]);
  assert.deepEqual(researcher.withCitedPricesOnly({ facts: [] }), { facts: [] });
});
