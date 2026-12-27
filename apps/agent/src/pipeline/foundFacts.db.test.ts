// A fact the writer or editor found by search, run the way the worker runs the
// stage: claimed, then runStage with the real executor, every model call
// answered by a stub that files facts as record_fact would. What it filed has
// to land at the end of the article's research in the same write as the draft,
// numbered where the stage was told, or review fails the very fact the stage
// was allowed to add. A database of this file's own, because the suite sets
// the site's engine credentials, which every suite on the shared database reads.
import '../lib/testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { TEST_ADMIN_TOKEN } from '../api/testClient.js';

const scratch = scratchDatabase('agent_found_facts');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(
  reachable ? { DATABASE_URL: scratch.url, ADMIN_TOKEN: TEST_ADMIN_TOKEN } : {},
  () => import('../db/pool.js'),
);
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertArticle } = await import('../db/testFixtures.js');
const { saveLlmSettings } = await import('../llm/index.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const { captureConsole } = await import('../lib/captureConsole.js');
const { sourceKey } = await import('../content/foundFacts.js');
const { dossierSources } = await import('../content/sources.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { runStage } = await import('./runner.js');

import type { FoundFact } from '../content/foundFacts.js';
import type { AgentEvent } from '../lib/productEvents.js';
import type { ModelStub } from '../llm/modelStub.js';
import type { ArticleRow, ResearchDossier, SeoReview } from './types.js';

const SITE = 'sleekdrops';

const SPEC_PAGE = 'https://www.sony.com.au/headphones/wh-1000xm6';
const LAB_PAGE = 'https://www.rtings.com/headphones/reviews/sony/wh-1000xm6';
const BATTERY_PAGE = 'https://www.sony.com.au/support/wh-1000xm6/battery';
const PRICE_PAGE = 'https://www.sony.com.au/store/wh-1000xm6';

const research = {
  summary: 'Sony WH-1000XM6.',
  facts: [{ fact: 'The XM6 weighs 254 g.', sourceUrl: SPEC_PAGE, tier: 'primary', date: '2026', publisher: 'Sony' }],
  claims: [
    {
      subject: 'Sony WH-1000XM6',
      metric: 'Battery life',
      measuredValue: '31 hours',
      measuredBy: 'RTINGS',
      conditions: 'ANC on',
      measuredOn: '2026-06-01',
      measuredSourceUrl: LAB_PAGE,
      withdrawnValue: null,
    },
  ],
  products: [],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  keywords: { primary: 'sony wh-1000xm6 review', secondary: [] },
  competitorNotes: '',
  faqIdeas: [],
} as unknown as ResearchDossier;

const outline = {
  seoTitle: 'Sony WH-1000XM6 review: the battery claim checked',
  dek: 'What Sony says the XM6 lasts, what testing found, and what it costs in Australia today.',
  slug: 'sony-wh-1000xm6-review',
  kind: 'Review',
  searchIntent: 'Commercial Investigation',
  primaryKeyword: 'sony wh-1000xm6 review',
  secondaryKeywords: [],
  tags: ['headphones', 'sony'],
  wordCountTarget: 600,
  sections: [],
  faq: [],
};

const SENT_BACK: SeoReview = {
  score: 70,
  pass: false,
  summary: 'The price is missing.',
  issues: [{ severity: 'high', issue: 'The Australian price is missing.', fix: 'Add the price from its source.' }],
};

const batteryFact: FoundFact = {
  fact: 'Sony rates the XM6 at 30 hours with noise cancelling on.',
  sourceUrl: BATTERY_PAGE,
  publisher: 'Sony',
  date: '2026-11',
  tier: 'primary',
};
const priceFact: FoundFact = {
  fact: 'Sony lists the XM6 at A$649.',
  sourceUrl: PRICE_PAGE,
  publisher: 'Sony',
  date: '2026-12',
  tier: 'primary',
};

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  // A Claude pick needs a credential to start; the stub answers every call, so none is ever used.
  await saveLlmSettings(SITE, { prose_engine: 'claude', claude_token: 'sk-ant-oat-found-facts' });
  await setSetting(SITE, 'models', {});
  clearSettingsCaches();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

const reread = async (id: string): Promise<ArticleRow> =>
  (await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]))[0];

/**
 * A model that reads `read`, files each of `facts` with record_fact, and
 * answers with a body citing the number each filing was given.
 */
const filing =
  (read: string[], facts: FoundFact[]): ModelStub =>
  async ({ recordFacts }) => {
    assert.ok(recordFacts, 'the stage offers record_fact on Claude');
    const pagesRead = new Set(read.map((url) => sourceKey(url) ?? url));
    const markers = facts.map((fact) => recordFacts.record(fact, pagesRead).reply.match(/\[\d+\]/)?.[0] ?? '');
    return facts.map((fact, index) => `${fact.fact}${markers[index]}`).join('\n\n');
  };

/** Run the article's stage as the worker would, and return the found-facts line it logged and the events it sent. */
async function runLogged(row: ArticleRow, model: ModelStub): Promise<{ line: Record<string, unknown>; events: AgentEvent[] }> {
  const logged = captureConsole(['log']);
  const events: AgentEvent[] = [];
  try {
    await withModelStub(model, () => runStage(row, undefined, { trackEvent: (event) => events.push(event) }));
  } finally {
    logged.restore();
  }
  const line = logged.lines.map((text) => JSON.parse(text) as Record<string, unknown>).find(({ message }) => message === 'found facts recorded');
  assert.ok(line, 'the stage logs what it found');
  return { line, events };
}

test('facts the writer and then the editor found join the research, numbered after its sources as they were cited', { skip }, async () => {
  const { id } = await insertArticle({
    platform_id: SITE,
    category: 'Audio',
    post_type: 'review',
    title: outline.seoTitle,
    slug: outline.slug,
    stage: 'write',
    status: 'queued',
    lease_expires_at: null,
    research: JSON.stringify(research),
    outline: JSON.stringify(outline),
  });

  const { line: writeLine, events: writeEvents } = await runLogged(await reread(id), filing([BATTERY_PAGE], [batteryFact, priceFact]));
  const written = await reread(id);
  assert.deepEqual([written.stage, written.status], ['seo_review', 'queued']);
  assert.equal(written.draft_md, `${batteryFact.fact}[3]\n\n${priceFact.fact}`, 'the unread page gave the price no number');
  assert.deepEqual(written.research?.facts.slice(1), [{ ...batteryFact, foundBy: 'write' }]);
  assert.deepEqual(
    [writeLine.stage, writeLine.engine, writeLine.recorded, writeLine.refused_unread_source, writeLine.refused_limit_reached],
    ['write', 'claude', 1, 1, 0],
  );
  assert.deepEqual(writeEvents, [
    {
      name: AGENT_EVENTS.researchFactsFound,
      distinctId: id,
      properties: {
        article_id: id,
        platform_id: SITE,
        edition_id: written.edition_id,
        post_type: 'review',
        stage: 'write',
        engine: 'claude',
        recorded: 1,
        refused: 1,
        refused_unread_source: 1,
        refused_limit_reached: 0,
      },
    },
  ]);

  await q("UPDATE articles SET stage = 'edit', status = 'queued', seo_review = $2 WHERE id = $1", [id, JSON.stringify(SENT_BACK)]);
  const { events: editEvents } = await runLogged(await reread(id), filing([PRICE_PAGE], [priceFact]));
  const edited = await reread(id);
  assert.deepEqual(
    editEvents.map(({ name, properties }) => [name, 'stage' in properties && properties.stage, 'recorded' in properties && properties.recorded]),
    [[AGENT_EVENTS.researchFactsFound, 'edit', 1]],
  );
  assert.equal(edited.draft_md, `${priceFact.fact}[4]`);
  assert.deepEqual(
    edited.research?.facts.slice(1).map(({ sourceUrl, foundBy }) => [sourceUrl, foundBy]),
    [
      [BATTERY_PAGE, 'write'],
      [PRICE_PAGE, 'edit'],
    ],
  );
  assert.deepEqual(
    dossierSources(edited.research, false).map((source) => source.url),
    [SPEC_PAGE, LAB_PAGE, BATTERY_PAGE, PRICE_PAGE],
    'each found page is the source its marker names',
  );
});

test('a writer on Gemini adds nothing to the research, whatever it was shown', { skip }, async () => {
  await setSetting(SITE, 'models', { writer: 'gemini-2.5-flash' });
  clearSettingsCaches();
  try {
    const { id } = await insertArticle({
      platform_id: SITE,
      category: 'Audio',
      post_type: 'review',
      title: outline.seoTitle,
      slug: `${outline.slug}-gemini`,
      stage: 'write',
      status: 'queued',
      lease_expires_at: null,
      research: JSON.stringify(research),
      outline: JSON.stringify(outline),
    });
    let offered: unknown = null;
    let system = '';
    const { line, events } = await runLogged(await reread(id), async (call) => {
      offered = call.recordFacts ?? null;
      system = call.system ?? '';
      return `${batteryFact.fact}`;
    });

    const written = await reread(id);
    assert.equal(offered, null, 'no ledger reaches an engine that cannot say which pages it read');
    assert.match(system, /Use only facts the\nresearch already carries/);
    assert.doesNotMatch(system, /record_fact/);
    assert.deepEqual(written.research, research);
    assert.deepEqual([line.engine, line.recorded], ['gemini', 0]);
    assert.deepEqual(events, [], 'an engine never offered record_fact sends no found-facts event');
  } finally {
    await setSetting(SITE, 'models', {});
    clearSettingsCaches();
  }
});
