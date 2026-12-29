// Every SleekDrops agent prompt, and PeakOdds' guide, compliance repair and art prompts, pinned byte for byte.
//
// Each case drives a real agent entry point with fixed inputs, a fixed clock
// and a model stub that records what the agent sent - system text and prompt -
// instead of calling an engine. The recording is compared with a fixture under
// __snapshots__/prompts/, as are the instructions that come with the Claude
// engine's search tools. The fixtures were captured before prompts became
// platform-aware, so a difference here is a change to what SleekDrops' agents
// are told, not a refactor.
//
// Regenerate deliberately, and read the diff: UPDATE_PROMPT_SNAPSHOTS=1.
import '../lib/testOffline.js';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

// No search, no published content and no image upload: every external read
// fails fast and the agents fall through to their empty-evidence paths, which
// is deterministic. SleekDrops' content store is DATABASE_URL, so that is the
// variable pinned empty - declared rather than deleted, so a developer's own
// .env cannot fill it back in (dotenv leaves keys that already exist alone).
// Otherwise the scout's published posts would be whatever other suites running
// beside this one had just written. The table reads that remain, the scout's
// topics and the review stages' published corpus, are answered by stubs below.
process.env.DATABASE_URL = '';
process.env.SUPABASE_URL = 'https://prompt-snapshot.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'prompt-snapshot-key';

const { UsageTracker } = await import('../llm/index.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { VERIFICATION_INSTRUCTIONS } = await import('../llm/searchTools.js');
const { promptContextFromSeed } = await import('./context.js');
const { runTopicScout } = await import('./topicScout.js');
const { runTopicPicker } = await import('./topicPicker.js');
const { runApprover, runClosingCheck } = await import('./approver.js');
const { pool } = await import('../db/pool.js');
const { runProductDiscovery, runResearcher } = await import('./researcher.js');
const { runKeywordStrategist } = await import('./keywordStrategist.js');
const { runAngleEditor } = await import('./angleEditor.js');
const { runOutliner } = await import('./outliner.js');
const { runWriter } = await import('./writer.js');
const { runSeoReviewer } = await import('./seoReviewer.js');
const { runEditor } = await import('./editor.js');
const { runImageAgent } = await import('./imageAgent.js');
const { runArtDirector } = await import('./artDirector.js');
const { runComplianceFixer } = await import('./complianceFixer.js');
const { runGraphicFixer } = await import('./graphicFixer.js');
const { draftDeal } = await import('./dealScout.js');
const { SLEEKDROPS_DEAL_SOURCES } = await import('../platform/sleekdrops/deals.js');
const { articleGraphicMenu, graphicBlockReports } = await import('../content/graphics.js');
const { complianceReport } = await import('../content/compliance.js');
const { peakoddsSeed } = await import('../platform/peakodds/index.js');
const { selectShape, shapeRecord } = await import('../content/shapes.js');
const { sleekdropsSeed } = await import('../platform/sleekdrops/index.js');
const { socialCopyWriter, writeHeadline } = await import('../distribution/render/copy.js');
const { channelSpec } = await import('../distribution/render/channels.js');

import type { StubbedCall } from '../llm/modelStub.js';
import type { ApproverInput } from './approver.js';
import type { AssemblyProblem } from './assembler.js';
import type { SweepDeps } from './researcher.js';
import type { TopicPickerInput } from './topicPicker.js';
import type { PublishedPostRow } from '../tools/contentStore.js';
import { resolvesPublicly } from '../tools/publicAddressFake.js';
import type {
  ApprovalEdit,
  ArticleRow,
  ContentBrief,
  EditorialAngle,
  KeywordPlan,
  ResearchDossier,
  TopicRow,
} from '../pipeline/types.js';

const SNAPSHOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '__snapshots__', 'prompts');
const UPDATE = process.env.UPDATE_PROMPT_SNAPSHOTS === '1';
const MODEL = 'snapshot-model';
/** A model on the one engine that offers record_fact, for the writing prompts that differ there. */
const CLAUDE_MODEL = 'claude-snapshot-model';
const ctx = promptContextFromSeed(sleekdropsSeed, 'au');

/** 12:00 in Sydney, so the audience's day and the server's day agree. */
const NOW = new Date('2026-07-13T02:00:00.000Z');

const dossier: ResearchDossier = {
  summary:
    'Cordless stick vacuums under A$800 split on battery longevity rather than suction. The Dyson V15 leads on measured suction, the Shark Detect Pro on value.',
  facts: [
    {
      fact: 'The Dyson V15 Detect is rated at 240AW of suction.',
      sourceUrl: 'https://www.dyson.com.au/v15-detect',
      tier: 'primary',
      date: '2026-03',
      publisher: 'Dyson',
    },
    {
      fact: 'Choice measured 61 minutes of run time on the Shark Detect Pro in eco mode.',
      sourceUrl: 'https://www.choice.com.au/stick-vacuums',
      tier: 'expert',
      date: '2026-05',
      publisher: 'Choice',
    },
  ],
  products: [
    {
      name: 'Dyson V15 Detect',
      brand: 'Dyson',
      approxPrice: 'about A$1,249',
      amazonUrl: 'https://www.amazon.com.au/dp/B09XYZ1234',
      goSlug: 'dyson-v15-detect',
      notes: 'Best measured suction.',
    },
    {
      name: 'Shark Detect Pro',
      brand: 'Shark',
      approxPrice: 'about A$799',
      amazonUrl: null,
      goSlug: 'shark-detect-pro',
      notes: 'Longest eco run time.',
    },
  ],
  failureModes: [
    {
      product: 'Dyson V15 Detect',
      failure: 'Battery capacity drops noticeably',
      timeframe: 'after 18-24 months',
      sourceUrl: 'https://www.productreview.com.au/listings/dyson-v15-detect',
      tier: 'owner',
    },
  ],
  whoShouldNotBuy: [
    {
      audience: 'Homes that are mostly thick carpet',
      reason: 'Run time on boost mode is under 10 minutes on both, per Choice.',
      sourceUrl: 'https://www.choice.com.au/stick-vacuums',
    },
  ],
  ownerComplaints: [
    {
      product: 'Shark Detect Pro',
      complaint: 'Brush roll jams on long hair',
      volume: 'recurring',
      recency: '2026',
      denominator: '41 of 388 reviews',
      kind: 'aggregate',
      sourceUrl: 'https://www.productreview.com.au/listings/shark-detect-pro',
    },
  ],
  priceObservations: [
    {
      product: 'Shark Detect Pro',
      value: 799,
      currency: 'AUD',
      retailer: 'JB Hi-Fi',
      dateChecked: '2026-07-10',
      sourceUrl: 'https://www.jbhifi.com.au/products/shark-detect-pro',
    },
  ],
  testedClaims: [
    {
      claim: 'Shark Detect Pro ran 61 minutes in eco mode',
      source: 'Choice',
      year: 2026,
      sourceUrl: 'https://www.choice.com.au/stick-vacuums',
    },
  ],
  keywords: { primary: 'best cordless stick vacuum', secondary: ['stick vacuum australia'] },
  competitorNotes: 'Top pages list specs and skip battery longevity.',
  faqIdeas: [{ question: 'How long do stick vacuum batteries last?', answerHint: '18-24 months' }],
};

const plan: KeywordPlan = {
  primaryKeyword: 'best cordless stick vacuum australia',
  rationale: 'Top results are thin on battery longevity.',
  intent: 'Commercial Investigation',
  difficulty: 'Moderate',
  zeroClickRisk: 'Low',
  serpFeatures: ['People Also Ask'],
  winningFormat: 'Buyer segments guide',
  wordCountTarget: 1800,
  secondaryKeywords: ['stick vacuum battery life'],
  paaQuestions: ['How long do cordless vacuums last?'],
  entities: ['Dyson V15 Detect', 'Shark Detect Pro', 'Choice'],
  competitors: [
    {
      url: 'https://example.com/best-stick-vacuums',
      format: 'listicle',
      angle: 'spec roundup',
      strength: 'breadth',
    },
  ],
  contentGaps: ['Battery replacement cost'],
  snippetTarget: {
    question: 'What is the best cordless stick vacuum in Australia?',
    format: 'paragraph',
    answer: 'The Shark Detect Pro for most homes.',
  },
  titleOptions: ['Best cordless stick vacuums in Australia (2026)'],
  metaDescription: 'Which cordless stick vacuum lasts.',
  rejected: [{ keyword: 'dyson v15', reason: 'brand-only query' }],
};

const angle: EditorialAngle = {
  thesis: 'Battery longevity, not suction, decides which stick vacuum is worth buying.',
  reader: 'Someone in a two-bedroom flat with mostly hard floors.',
  contrarianTake: 'The cheaper Shark outlasts the Dyson on owner evidence.',
  defensible: true,
  weakness: '',
  informationGain: [
    {
      claim: 'Battery replacement cost over three years',
      absentFrom: 'https://example.com/best-stick-vacuums',
      evidence: '41 of 388 owner reviews',
    },
  ],
  shape: 'segmented-buyers',
  shapeRationale: 'The pick changes with floor type.',
  byline: 'home',
  bylineRationale: 'A live-with-it question.',
};

const article = (overrides: Partial<ArticleRow> = {}): ArticleRow =>
  ({
    id: '11111111-2222-3333-4444-555555555555',
    topic_id: '99999999-8888-7777-6666-555555555555',
    title: 'Best cordless stick vacuums',
    slug: 'best-cordless-stick-vacuums',
    category: 'Home',
    post_type: 'guide',
    stage: 'research',
    status: 'running',
    revision_round: 0,
    assembly_rewrite_round: 0,
    research: dossier,
    keyword_plan: plan,
    editorial_angle: angle,
    structure_shape: null,
    outline: null,
    draft_md: null,
    seo_review: null,
    frontmatter: null,
    affiliate_links: null,
    hero_image_url: null,
    hero_alt: null,
    hero_image_source: null,
    feedback: null,
    error: null,
    claimed_by: null,
    claimed_at: null,
    heartbeat_at: null,
    lease_expires_at: null,
    lease_requeues: 0,
    attempt: 1,
    stale_from_stage: null,
    pub_date: null,
    published_digest: null,
    published_at: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    ...overrides,
  }) as ArticleRow;

const topic: TopicRow = {
  id: '99999999-8888-7777-6666-555555555555',
  title: 'Best cordless stick vacuums',
  category: 'Home',
  post_type: 'guide',
  angle: 'Battery longevity over suction',
  keywords: ['cordless stick vacuum', 'stick vacuum battery'],
  why_trending: 'EOFY sales.',
  sources: ['https://www.choice.com.au/stick-vacuums'],
  status: 'approved',
  source: 'manual',
  instructions: 'Lead with battery replacement cost.',
  research_notes: [{ name: 'notes.md', content: 'Shark battery packs cost A$129.' }],
  hero_image_url: null,
  hero_alt: null,
} as TopicRow;

// As the outliner records it on the brief and the article.
const shape = shapeRecord(
  selectShape({ platform: ctx.platform, postType: 'guide', angle, winningFormat: plan.winningFormat }),
);

const brief: ContentBrief = {
  seoTitle: 'Best cordless stick vacuums in Australia (2026)',
  dek: 'Which stick vacuum lasts, by floor type.',
  slug: 'best-cordless-stick-vacuums',
  author: 'home',
  kind: 'Buying guide',
  searchIntent: 'Commercial Investigation',
  primaryKeyword: 'best cordless stick vacuum australia',
  secondaryKeywords: ['stick vacuum battery life'],
  tags: ['vacuums'],
  wordCountTarget: 1800,
  sections: [{ heading: 'Hard floors', kind: 'segment', points: ['Shark Detect Pro'] }],
  faq: [{ question: 'How long do stick vacuum batteries last?' }],
  structureShape: shape,
  graphics: [
    { type: 'spec-comparison', section: 'Hard floors', title: 'Dyson V15 and Shark Detect Pro', data: 'Suction and eco run time from the facts.' },
    { type: 'pros-cons', section: 'Hard floors', title: 'Shark Detect Pro', data: 'Run time against the battery replacement cost.' },
  ],
} as ContentBrief;

const draft = `## Hard floors

The [Shark Detect Pro](/go/shark-detect-pro) ran 61 minutes in eco mode.[1]

## FAQ

### How long do stick vacuum batteries last?

Owners report 18-24 months.`;

// A reply is read when the call is made, so it may name a fixture declared further down.
const replies: Array<[RegExp, string | (() => string)]> = [
  [/You are the Topic Scout/, '{"topics": []}'],
  [/^Choose the ONE topic/, '{"choice": 1, "reason": "Choice has timed them."}'],
  [
    /^You are the Approver .* The last changes/,
    '{"checks": [{"number": 1, "ok": true}, {"number": 2, "ok": true}, {"number": 3, "ok": true}]}',
  ],
  [/^You are the Approver .* Your last answer/, '{"checks": [{"number": 1, "ok": true}]}'],
  [/^You are the Approver/, '{"issues": [], "problems": [], "edits": [], "canGoOut": true, "summary": "Every fact is in the research."}'],
  [/^Plan web research/, '{"primary": ["dyson v15 specs"], "expert": ["choice stick vacuum test"]}'],
  [/^Synthesize a research dossier/, JSON.stringify(dossier)],
  [/^Propose the search queries/, '{"candidates": ["best cordless stick vacuum australia"]}'],
  [/You are a senior SEO strategist/, JSON.stringify(plan)],
  [/You are the commissioning editor/, JSON.stringify(angle)],
  [/Create the SEO content brief[\s\S]*Category: Football/, () => JSON.stringify(pgBrief)],
  [/Create the SEO content brief/, JSON.stringify(brief)],
  [/^Grade one thing, hard/, '{"additions": [], "missing": [], "verdict": "on par"}'],
  [/^Audit every specific/, '{"claims": [], "notes": ""}'],
  [
    /Return JSON:\n\{"dimensions"/,
    JSON.stringify({
      dimensions: { evidence: 85, position: 85, structure: 85, citability: 85, links: 85 },
      score: 85,
      pass: true,
      issues: [],
      position: {
        takesStance: true,
        stance: 'The Shark outlasts the Dyson.',
        recommendsEverythingEqually: false,
        picks: [],
        notes: '',
      },
      summary: 'Solid.',
    }),
  ],
  [/^Reword each flagged sentence/, '{"replacements": []}'],
  [/^Repair each graphic below/, '{"graphics": [{"block": 1, "graphic": null}]}'],
  [/^Name the image searches[\s\S]*These searches found nothing/, '{"searches": [{"query": "Dyson V15 Detect", "of": "product"}]}'],
  [/^Name the image searches/, '{"searches": [{"query": "Shark Detect Pro", "of": "product"}]}'],
  [/^Pick the photograph/, '{"pick": null, "alt": null, "reason": "Every photo has words laid over it."}'],
  [/products/i, '{"products": []}'],
];

function stubbed(calls: StubbedCall[]) {
  return async (call: StubbedCall): Promise<string> => {
    calls.push(call);
    if (call.kind === 'image') throw new Error('stubbed image model returns no image');
    const reply = replies.find(([pattern]) => pattern.test(call.prompt))?.[1] ?? '{}';
    return typeof reply === 'function' ? reply() : reply;
  };
}

function render(calls: StubbedCall[], outcome: string): string {
  const blocks = calls.map((call, i) =>
    [
      `=== call ${i + 1}: ${call.kind} model=${call.model} temperature=${call.temperature ?? '-'} ` +
        `maxTokens=${call.maxTokens ?? '-'} json=${call.jsonMode ?? false} search=${call.search ?? false}` +
        (call.recordFacts ? ' record_fact' : '') +
        (call.images ? ` images=${call.images.map(({ label }) => label).join(', ')}` : ''),
      '--- system',
      call.system ?? '',
      '--- prompt',
      call.prompt,
    ].join('\n'),
  );
  return `${blocks.join('\n\n')}\n\n=== outcome: ${outcome}\n`;
}

async function capture(name: string, run: () => Promise<unknown>, stub = stubbed): Promise<void> {
  const calls: StubbedCall[] = [];
  mock.timers.enable({ apis: ['Date'], now: NOW });
  let outcome = 'ok';
  try {
    await withModelStub(stub(calls), run);
  } catch (err) {
    outcome = `threw: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`;
  } finally {
    mock.timers.reset();
  }
  pin(name, render(calls, outcome));
}

function pin(name: string, actual: string): void {
  const file = join(SNAPSHOT_DIR, `${name}.txt`);
  if (UPDATE) {
    mkdirSync(SNAPSHOT_DIR, { recursive: true });
    writeFileSync(file, actual);
    return;
  }
  assert.equal(actual, readFileSync(file, 'utf8'), `${name} prompt changed - see ${file}`);
}

const tracker = () => new UsageTracker();

// The fixture was captured against empty topics and posts tables and a sweep
// with no search key. The tables are read through a stub rather than a live
// database, so another test file's rows can never reach the avoid-list.
test('scout', async () => {
  const reads: Array<{ sql: string; params: unknown }> = [];
  const query = mock.method(pool, 'query', async (sql: string, params?: unknown) => {
    reads.push({ sql, params });
    return { rows: [] };
  });
  try {
    await capture('scout', () => runTopicScout(ctx, MODEL, tracker()));
  } finally {
    query.mock.restore();
  }
  assert.deepEqual(
    reads.map((read) => read.params),
    [['sleekdrops'], ['sleekdrops']],
    'two avoid-list reads, both scoped to SleekDrops',
  );
  assert.ok(reads.some((read) => /FROM posts WHERE platform_id = \$1/.test(read.sql)), 'its published posts');
  assert.ok(reads.some((read) => /FROM topics WHERE platform_id = \$1/.test(read.sql)), 'its earlier suggestions');
});

const pickable = (fields: Partial<TopicPickerInput['topics'][number]>): TopicPickerInput['topics'][number] => ({
  id: 'topic',
  title: 'Best cordless stick vacuums',
  post_type: 'guide',
  category: 'Home',
  edition_id: 'au',
  angle: 'Battery longevity over suction',
  why_trending: 'EOFY sales.',
  keywords: ['cordless stick vacuum', 'stick vacuum battery'],
  sources: ['https://www.choice.com.au/stick-vacuums', 'https://www.choice.com.au/about'],
  event_starts_at: null,
  created_at: new Date(NOW.getTime() - 5 * 3_600_000),
  ...fields,
});

test('topic picker', async () => {
  const input: TopicPickerInput = {
    topics: [
      pickable({}),
      pickable({ title: 'The phone everyone is talking about', post_type: 'article', category: 'Tech', angle: null, why_trending: null, keywords: [], sources: [] }),
    ],
    published: [{ title: 'Robot vacuums that map a flat', post_type: 'guide', category: 'Home', pub_date: '2026-07-11' }],
    inProgress: ['Air fryers under $200'],
    failures: [{ title: 'A drone with no reviews yet', post_type: 'guide', reason: 'Evidence is too thin to write a guide from: owner reviews 0/3.' }],
    now: NOW,
  };
  await capture('topic_picker', () => runTopicPicker(ctx.platform, input, MODEL, tracker()));
});

const nothingFound: SweepDeps = { search: async (queries) => queries.map((query) => ({ query, results: [] })) };

test('research', async () => {
  await capture('research', () => runResearcher(ctx, article({ research: null }), topic, MODEL, tracker(), nothingFound));
});

test('research product discovery', async () => {
  await capture('research-discovery', () =>
    runProductDiscovery(ctx, article(), topic, 'cordless stick vacuum', MODEL, tracker(), nothingFound),
  );
});

test('keyword', async () => {
  await capture('keyword', () => runKeywordStrategist(ctx, article(), topic, MODEL, tracker()));
});

test('angle', async () => {
  await capture('angle', () => runAngleEditor(ctx, article(), topic, MODEL, tracker()));
});

test('outline', async () => {
  await capture('outline', () => runOutliner(ctx, article(), MODEL, tracker()));
});

test('write', async () => {
  await capture('write', () => runWriter(ctx, article({ outline: brief }), topic, MODEL, tracker()));
});

test('outline on claude', async () => {
  await capture('outline-claude', () => runOutliner(ctx, article(), CLAUDE_MODEL, tracker()));
});

test('write on claude', async () => {
  await capture('write-claude', () => runWriter(ctx, article({ outline: brief }), topic, CLAUDE_MODEL, tracker()));
});

/**
 * Run a review stage with the published corpus read through a stub that finds
 * nothing, so another test file's posts can never reach the scan, and return
 * the corpus reads it sent.
 */
async function withEmptyCorpus(run: () => Promise<void>): Promise<Array<{ sql: string; params: unknown }>> {
  const reads: Array<{ sql: string; params: unknown }> = [];
  const query = mock.method(pool, 'query', async (sql: string, params?: unknown) => {
    reads.push({ sql, params });
    return { rows: [] };
  });
  try {
    await run();
  } finally {
    query.mock.restore();
  }
  return reads;
}

test('seo_review', async () => {
  const reads = await withEmptyCorpus(() =>
    capture('seo_review', () =>
      runSeoReviewer(
        ctx,
        article({ outline: brief, draft_md: draft, structure_shape: shape }),
        MODEL,
        tracker(),
      ),
    ),
  );
  assert.equal(reads.length, 1, 'one corpus read');
  assert.match(reads[0].sql, /FROM posts/);
  assert.ok((reads[0].params as unknown[]).includes('sleekdrops'), "scoped to SleekDrops' own posts");
});

const sentBackForEdit = (): ArticleRow =>
  article({
    outline: brief,
    draft_md: draft,
    structure_shape: shape,
    feedback: 'Name the battery price.',
    seo_review: {
      score: 72,
      pass: false,
      dimensions: { evidence: 70 },
      issues: [
        { severity: 'high', issue: 'Battery cost is missing', fix: 'Add the A$129 battery' },
        {
          severity: 'high',
          issue: 'Keyword - primary keyword "best cordless stick vacuum australia" is missing from the first paragraph',
          fix: 'Work "best cordless stick vacuum australia" into the first paragraph where it reads naturally.',
        },
        {
          severity: 'high',
          issue: 'Assembly - a table carries a forbidden column: "Rating"',
          fix: 'Change the draft so it meets what this names.',
        },
      ],
    } as never,
  });

test('edit', async () => {
  const reads = await withEmptyCorpus(() => capture('edit', () => runEditor(ctx, sentBackForEdit(), MODEL, tracker())));
  assert.equal(reads.length, 1, 'one corpus read');
  assert.match(reads[0].sql, /FROM posts/);
  assert.ok((reads[0].params as unknown[]).includes('sleekdrops'), "scoped to SleekDrops' own posts");
});

test('edit on claude', async () => {
  await withEmptyCorpus(() => capture('edit-claude', () => runEditor(ctx, sentBackForEdit(), CLAUDE_MODEL, tracker())));
});

test('approve', async () => {
  const input: ApproverInput = {
    page: {
      title: brief.seoTitle,
      dek: brief.dek,
      body: draft,
      tags: brief.tags,
      heroAlt: 'A stick vacuum on a timber floor.',
      beside: { picks: [{ label: 'Best overall', product: 'Shark Detect Pro', price: 'A$799' }] },
      sources: [{ url: 'https://www.choice.com.au/stick-vacuums', publisher: 'Choice', date: '2026-05', tier: 'expert' }],
    },
    evidence: { summary: dossier.summary, facts: dossier.facts } as ApproverInput['evidence'],
    issues: ['Unsupported specific - [number] "18-24 months" - Only one owner says so.', 'The opening restates the title.'],
    mayEdit: true,
    notes: [],
  };
  await capture('approve', async () => {
    await runApprover(ctx, input, MODEL, tracker());
    // Asked again, on a page that may no longer change.
    const notes = ['Issue 1: the approver gave no verdict on it.'];
    await runApprover(ctx, { ...input, mayEdit: false, notes }, MODEL, tracker());
    const points = ['Not in the research: "18-24 months" - Only one owner says so.'];
    const changes: ApprovalEdit[] = [
      { field: 'body', before: ' It lasts 18-24 months.', after: '' },
      { field: 'dek', before: 'and lasts for years', after: 'and lasts' },
    ];
    await runClosingCheck(ctx, { page: input.page, evidence: input.evidence, points, changes }, MODEL, tracker());
    // Asked about what it called removed, with no edit made.
    await runClosingCheck(ctx, { page: input.page, evidence: input.evidence, points, changes: [] }, MODEL, tracker());
  });
});

// Both rounds of looking for a photo, and the picture asked for when neither finds one.
test('image', async () => {
  const photo = (shade: number) => sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: shade, g: 90, b: 160 } } }).jpeg().toBuffer();
  let shade = 0;
  await capture('image', () =>
    runImageAgent(ctx, article({ outline: brief }), MODEL, 'gemini-2.5-flash-image', tracker(), {
      listPosts: async () => [{ slug: 'pet-shampoo', hero_image: null, hero_alt: 'A small shaggy dog in a bath' } as PublishedPostRow],
      searchImages: async (query) => [
        { url: `https://cdn.example/${encodeURIComponent(query)}.jpg`, page: 'https://www.example.com/page', description: `${query} | Example` },
      ],
      fetch: async () => new Response(new Uint8Array(await photo((shade += 40)))),
      resolve: resolvesPublicly,
    }),
  );
});

// PeakOdds is the platform with compliance rules, so it is the one whose
// repair prompt is pinned: a body sentence with a citation marker and a title.
test('compliance repair', async () => {
  const peakodds = promptContextFromSeed(peakoddsSeed, 'au');
  const asProblems = (text: string, field: AssemblyProblem['field']): AssemblyProblem[] =>
    complianceReport(text, peakodds).map(({ message, rule, repairable, hits }) => ({
      message,
      rule,
      field,
      repairable,
      hits,
    }));
  const problems = [
    ...asProblems(
      'Fields stay at 144.[1] The 2027 changes bring more schedule certainty for players.[2] Compare at Sportsbet.',
      'body',
    ),
    ...asProblems('2027 PGA Tour schedule: a lock for the majors', 'title'),
  ];
  await capture('compliance_repair', () => runComplianceFixer(peakodds, problems, MODEL, tracker()));
});

// PunterGang's guide prompts: its own shape, voice and byline, and the
// readability issue class the editor is told how to fix.
const puntergang = promptContextFromSeed(peakoddsSeed, 'au');

test('puntergang topic picker', async () => {
  const input: TopicPickerInput = {
    topics: [
      pickable({
        title: 'Arsenal v Chelsea preview',
        post_type: 'preview',
        category: 'Football',
        angle: 'Both sides score early.',
        why_trending: 'Kicks off on Wednesday.',
        keywords: ['arsenal v chelsea odds'],
        sources: ['https://www.premierleague.com/match/1'],
        event_starts_at: new Date(NOW.getTime() + 48 * 3_600_000),
      }),
      pickable({ title: 'How team totals work', category: 'Football', angle: null, why_trending: null, keywords: [], sources: [] }),
    ],
    published: [],
    inProgress: [],
    failures: [],
    now: NOW,
  };
  await capture('puntergang-topic_picker', () => runTopicPicker(puntergang.platform, input, MODEL, tracker()));
});

const pgDossier: ResearchDossier = {
  summary: 'The January transfer window opens on 1 January 2027; two clubs have already signed strikers.',
  facts: [
    {
      fact: 'The Premier League January transfer window runs from 1 January to 2 February 2027.',
      sourceUrl: 'https://www.premierleague.com/news/transfer-window-dates',
      tier: 'primary',
      date: '2026-11',
      publisher: 'Premier League',
    },
    {
      fact: 'Arsenal have scored 31 league goals in 17 matches this season.',
      sourceUrl: 'https://www.premierleague.com/stats/clubs',
      tier: 'primary',
      date: '2026-12',
      publisher: 'Premier League',
    },
  ],
  products: [],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  keywords: { primary: 'january transfer window team totals', secondary: ['premier league team goals'] },
  competitorNotes: 'Top pages list rumours and skip the scoring numbers.',
  faqIdeas: [{ question: 'When does the January window close?', answerHint: '2 February 2027' }],
};

const pgPlan: KeywordPlan = {
  ...plan,
  primaryKeyword: 'january transfer window team totals',
  rationale: 'Top results are rumour lists.',
  intent: 'Informational',
  winningFormat: 'Season guide',
  wordCountTarget: 1100,
  secondaryKeywords: ['premier league team goals'],
  paaQuestions: ['When does the January transfer window close?'],
  entities: ['Premier League', 'Arsenal'],
  competitors: [
    {
      url: 'https://example.com/january-transfer-rumours',
      format: 'listicle',
      angle: 'rumour roundup',
      strength: 'breadth',
    },
  ],
  contentGaps: ['Goals per match before and after the window'],
  snippetTarget: { question: 'When does the January transfer window close?', format: 'list', answer: '2 February 2027' },
  titleOptions: ['January transfer window and Premier League team totals'],
  metaDescription: 'What the January window means for team goal totals.',
  rejected: [],
};

const pgAngle: EditorialAngle = {
  thesis: 'A January striker signing rarely moves a team total in its first month.',
  reader: 'Someone who bets team goal totals through the winter fixtures.',
  contrarianTake: 'New signings take weeks to change scoring rates.',
  defensible: true,
  weakness: '',
  informationGain: [],
  shape: 'punter-guide',
  shapeRationale: 'The numbers table carries the argument.',
  byline: 'puntergang',
  bylineRationale: 'PunterGang has one voice.',
};

const pgShape = shapeRecord(
  selectShape({ platform: puntergang.platform, postType: 'guide', angle: pgAngle, winningFormat: pgPlan.winningFormat }),
);

const pgBrief: ContentBrief = {
  seoTitle: 'January transfer window and Premier League team totals',
  dek: 'What a new striker does to a team total, and when.',
  slug: 'january-transfer-window-team-totals',
  author: 'puntergang',
  kind: 'Guide',
  searchIntent: 'Informational',
  primaryKeyword: 'january transfer window team totals',
  secondaryKeywords: ['premier league team goals'],
  tags: ['premier league'],
  wordCountTarget: 1100,
  sections: [{ heading: 'Key takeaways', kind: 'key-takeaways', points: ['Window dates', 'Scoring rates'] }],
  faq: [],
  structureShape: pgShape,
  graphics: [
    { type: 'key-takeaways', section: 'opening', title: 'Key takeaways', data: 'The window dates and the Arsenal scoring rate.' },
    { type: 'stat-tiles', section: 'Where things stand', title: 'Arsenal so far', data: '31 league goals in 17 matches, from the Premier League stats.' },
  ],
} as ContentBrief;

const pgDraft = `## Key takeaways

- The window runs from 1 January to 2 February 2027.[1]
- Arsenal have 31 league goals in 17 matches.[2]
- A new striker rarely changes a total in the first month.

## Where things stand

The window opens on 1 January.[1]`;

const pgArticle = (overrides: Partial<ArticleRow> = {}): ArticleRow =>
  article({
    title: 'January transfer window and Premier League team totals',
    slug: 'january-transfer-window-team-totals',
    category: 'Football',
    post_type: 'guide',
    research: pgDossier,
    keyword_plan: pgPlan,
    editorial_angle: pgAngle,
    ...overrides,
  });

test('puntergang research', async () => {
  const [{ fact: content, sourceUrl: url }] = pgDossier.facts;
  const oneResult: SweepDeps = {
    search: async (queries) => queries.map((query) => ({ query, results: [{ title: 'Window dates', url, content }] })),
    readPage: async () => ({ text: content, readAt: NOW.toISOString() }),
  };
  await capture('puntergang-research', () =>
    runResearcher(puntergang, pgArticle({ research: null }), null, MODEL, tracker(), oneResult),
  );
});

test('puntergang angle', async () => {
  await capture('puntergang-angle', () => runAngleEditor(puntergang, pgArticle(), null, MODEL, tracker()));
});

test('puntergang outline', async () => {
  await capture('puntergang-outline', () => runOutliner(puntergang, pgArticle(), MODEL, tracker()));
});

test('puntergang write', async () => {
  await capture('puntergang-write', () => runWriter(puntergang, pgArticle({ outline: pgBrief }), null, MODEL, tracker()));
});

test('puntergang write on claude', async () => {
  await capture('puntergang-write-claude', () =>
    runWriter(puntergang, pgArticle({ outline: pgBrief }), null, CLAUDE_MODEL, tracker()),
  );
});

test('puntergang seo_review', async () => {
  await withEmptyCorpus(() =>
    capture('puntergang-seo_review', () =>
      runSeoReviewer(puntergang, pgArticle({ outline: pgBrief, draft_md: pgDraft, structure_shape: pgShape }), MODEL, tracker()),
    ),
  );
});

test('puntergang edit', async () => {
  await withEmptyCorpus(() =>
    capture('puntergang-edit', () =>
      runEditor(
        puntergang,
        pgArticle({
          outline: pgBrief,
          draft_md: pgDraft,
          structure_shape: pgShape,
          seo_review: {
            score: 70,
            pass: false,
            dimensions: { evidence: 80 },
            issues: [
              {
                severity: 'high',
                issue: 'Readability - 6 paragraphs in a row from line 9 with no list, table or graphic between them.',
                fix: 'Break the run so no more than 4 paragraphs follow each other.',
              },
              {
                severity: 'high',
                issue: 'Betting term - the SEO title carries no betting term.',
                fix: 'Work one of the betting terms into the SEO title where it reads naturally.',
              },
              {
                severity: 'high',
                issue: 'Citation marker - the draft carries 3 citation marker(s): [1] x2, [2].',
                fix: 'Delete every bracketed number.',
              },
            ],
          } as never,
        }),
        MODEL,
        tracker(),
      ),
    ),
  );
});

test('puntergang approve', async () => {
  const input: ApproverInput = {
    page: {
      title: pgBrief.seoTitle,
      dek: pgBrief.dek,
      body: pgDraft,
      tags: pgBrief.tags,
      heroAlt: 'A football on a pitch.',
      beside: {},
      sources: [{ url: pgDossier.facts[0].sourceUrl, publisher: 'Premier League', date: '2026-11', tier: 'primary' }],
    },
    evidence: { summary: pgDossier.summary, facts: pgDossier.facts } as ApproverInput['evidence'],
    issues: ['Unsupported specific - [number] "31 league goals" - The dossier has 31 goals in 17 matches.'],
    mayEdit: true,
    notes: [],
  };
  await capture('puntergang-approve', () => runApprover(puntergang, input, MODEL, tracker()));
});

test('puntergang scout', async () => {
  const query = mock.method(pool, 'query', async () => ({ rows: [] }));
  try {
    await capture('puntergang-scout', () => runTopicScout(puntergang, MODEL, tracker()));
  } finally {
    query.mock.restore();
  }
});

const pgExplainerTopic: TopicRow = {
  ...topic,
  title: 'Why backing the favourite every time still loses',
  category: 'Football',
  post_type: 'article',
  angle: 'The bookmaker margin, worked on a real price',
  keywords: ['backing favourites', 'bookmaker margin'],
  why_trending: 'Punters keep asking whether favourites are a safe long-run bet.',
  sources: ['https://www.oddschecker.com/football/english/premier-league'],
  instructions: null,
  research_notes: [],
} as TopicRow;

test('puntergang keyword', async () => {
  await capture('puntergang-keyword', () =>
    runKeywordStrategist(puntergang, pgArticle({ title: pgExplainerTopic.title, post_type: 'article' }), pgExplainerTopic, MODEL, tracker()),
  );
});

test('puntergang outline myth-buster', async () => {
  const mythAngle: EditorialAngle = {
    ...pgAngle,
    thesis: 'Backing the favourite every time loses because every price carries the margin.',
    reader: 'Someone who backs the favourite in most games and wonders why the season ends behind.',
    contrarianTake: 'A favourite winning more often than not still pays less than its fair price.',
    shape: 'myth-buster',
    shapeRationale: 'The belief is answered first, then shown with the maths.',
  };
  await capture('puntergang-outline-myth-buster', () =>
    runOutliner(
      puntergang,
      pgArticle({ title: pgExplainerTopic.title, post_type: 'article', editorial_angle: mythAngle }),
      MODEL,
      tracker(),
    ),
  );
});

// The graphics repair at assembly: a tile with a figure the dossier does not
// carry, as the check reports it.
test('puntergang graphics repair', async () => {
  const tiles = {
    type: 'stat-tiles',
    title: 'Arsenal so far',
    alt: 'Arsenal have 33 league goals in 17 matches.',
    sources: [{ label: 'Premier League', url: 'https://www.premierleague.com/stats/clubs' }],
    assumptions: [],
    data: { tiles: [{ label: 'League goals', value: 33 }, { label: 'Matches', value: 17 }] },
  };
  const menu = articleGraphicMenu(puntergang.platform.id, 'Football')!;
  const body = ['```graphic', JSON.stringify(tiles), '```'].join('\n');
  const failing = graphicBlockReports(body, { platform: menu.platform, sport: menu.sport, evidence: pgDossier, compliance: puntergang }).map(
    (report) => ({ block: report.index + 1, json: report.block.json, problems: report.problems }),
  );
  await capture('puntergang-graphics_repair', () => runGraphicFixer(puntergang, menu, failing, pgDossier, MODEL, tracker()));
});

// PunterGang's art: the concept, the drawing, a check that turns it down, the
// drawing again told why, and the check that passes it.
test('puntergang art', async () => {
  const drawing = (
    await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 255, g: 90, b: 31 } } }).png().toBuffer()
  ).toString('base64');
  const verdicts = [
    '{"accept": false, "reason": "The scoreboard behind the striker shows letters."}',
    '{"accept": true, "reason": "Anonymous figures in plain kits, and no text."}',
  ];
  const art = (calls: StubbedCall[]) => async (call: StubbedCall): Promise<string> => {
    calls.push(call);
    if (call.kind === 'image') return drawing;
    if (call.images) return verdicts.shift() ?? assert.fail('the picture was checked a third time');
    return JSON.stringify({
      concept: 'A striker in red rises above two defenders for a header, the ball a halftone sun against a stormy sky.',
      alt: 'A footballer heading the ball between two defenders under a stormy sky',
    });
  };
  await capture(
    'puntergang-art',
    () =>
      runArtDirector(
        puntergang,
        pgArticle({ outline: pgBrief, event_starts_at: new Date('2027-01-01T15:00:00.000Z') }),
        MODEL,
        'gemini-2.5-flash-image',
        tracker(),
        {
          listPosts: async () => [
            { slug: 'ashes-fifth-test', hero_image: null, hero_alt: 'AI illustration: A fast bowler mid-stride under grey skies' } as PublishedPostRow,
          ],
          uploadImage: async (name) => `https://storage.example/${name}`,
        },
      ),
    art,
  );
});

// The deal scout's draft of one JB Hi-Fi product page, read with its offer data.
test('deal scout', async () => {
  const [jbHiFi] = SLEEKDROPS_DEAL_SOURCES.retailers;
  const page = {
    url: 'https://www.jbhifi.com.au/products/dyson-v12-detect-slim-cordless-vacuum',
    title: 'Dyson V12 Detect Slim Cordless Vacuum | JB Hi-Fi',
    text: [
      'Dyson V12 Detect Slim Cordless Vacuum',
      'Was $1,199.00 Now $899.00',
      'Laser reveals microscopic dust. Up to 60 minutes of run time.',
      'In stock online. Free delivery on orders over $50.',
    ].join('\n'),
  };
  await capture('deal_scout', () =>
    draftDeal(ctx.platform, jbHiFi, page, SLEEKDROPS_DEAL_SOURCES.categorySlugs, MODEL, tracker()),
  );
});

test('search tool instructions', () => pin('search_tools', `${VERIFICATION_INSTRUCTIONS}\n`));

// The social copy for one channel, with and without the site's voice notes.
const socialCopyRequest = {
  platformId: 'sleekdrops',
  title: 'The best cordless stick vacuums under $800',
  dek: 'The Shark Detect Pro ran 61 minutes in eco mode; the Dyson V15 leads on suction.',
  keyword: 'best cordless stick vacuum',
  channel: channelSpec('instagram'),
  budget: 180,
};

test('social copy', async () => {
  await capture('social_copy', () => writeHeadline({ ...socialCopyRequest, voiceNotes: '' }, socialCopyWriter(MODEL)));
});

test('social copy with voice notes', async () => {
  await capture('social_copy-voice', () =>
    writeHeadline(
      { ...socialCopyRequest, voiceNotes: 'Dry and practical, like a mate who read the spec sheets. Two short sentences at most.' },
      socialCopyWriter(MODEL),
    ),
  );
});
