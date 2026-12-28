// One day of a site set to one article a day: from two waiting topics to a
// page on the live site, with nobody asked. The scheduler picks and the worker
// runs every stage in turn, all of it the real code. Only the network is stood
// in for: the models by a stub that answers as each agent would, and the search
// service, the pages it finds and GitHub by one fake fetch.
import '../lib/testOffline.js';
import { after, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { call, TEST_OPERATOR_AUTH } from '../api/testClient.js';

const SEARCH_SERVICE = 'http://search.test';
/** Stand-ins for the site: config reads them at import, and the publish target when it publishes. */
const SITE_ENV = { GITHUB_TOKEN: 'test-token', GITHUB_REPO: 'example/sleekdrops', SITE_URL: 'https://sleekdrops.com' };

const scratch = scratchDatabase('agent_autopilot');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(
  reachable ? { DATABASE_URL: scratch.url, SEARXNG_URL: SEARCH_SERVICE, ...SITE_ENV } : {},
  () => import('../db/pool.js'),
);
const { createApp } = await import('../api/server.js');
const { migrate } = await import('../db/migrate.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { loadPlatform } = await import('../platform/registry.js');
const { AUTO_ARTICLES_PER_DAY_SETTING } = await import('./dailyArticles.js');
const { MAX_REVISION_ROUNDS_SETTING } = await import('./revisionRounds.js');
const { ENGINE_AGENTS, runStage, STAGE_AGENT } = await import('./runner.js');
const { scheduleArticle } = await import('./scheduler.js');
const { claimNext } = await import('./worker.js');

import type { ModelStub } from '../llm/modelStub.js';
import type { DailyPlan } from './dailyArticles.js';
import type { ArticleRow } from './types.js';

const SITE = 'sleekdrops';
/** A model that needs no credential, so the stub answers wherever the suite runs. */
const MODEL = 'gemini-2.5-flash';

const CHOICE = 'https://www.choice.com.au/stick-vacuums';
const SHARK = 'https://www.sharkninja.com.au/detect-pro';
const DYSON = 'https://www.dyson.com.au/v15-detect';
/** What the search finds, and what each page says. */
const PAGES: Readonly<Record<string, string>> = {
  [CHOICE]: 'We timed both in eco mode. The Shark Detect Pro ran 61 minutes and the Dyson V15 Detect ran 54.',
  [SHARK]: 'Shark Detect Pro. Weight 3.4 kg. Bin 0.7 litres.',
  [DYSON]: 'Dyson V15 Detect. Weight 3.1 kg. Bin 0.76 litres.',
};

const fact = (text: string, sourceUrl: string, tier: string, publisher: string) => ({ fact: text, sourceUrl, tier, publisher, date: '2026-05' });
const product = (name: string, brand: string, goSlug: string) => ({ name, brand, goSlug, approxPrice: '', amazonUrl: null, notes: '' });

const DOSSIER = {
  summary: 'Battery life, not suction, splits the two stick vacuums.',
  facts: [
    fact('Choice measured 61 minutes of run time on the Shark Detect Pro in eco mode.', CHOICE, 'expert', 'Choice'),
    fact('Choice measured 54 minutes of run time on the Dyson V15 Detect in eco mode.', CHOICE, 'expert', 'Choice'),
    fact('The Shark Detect Pro weighs 3.4 kg.', SHARK, 'primary', 'Shark'),
    fact('The Shark Detect Pro has a 0.7 litre bin.', SHARK, 'primary', 'Shark'),
    fact('The Dyson V15 Detect weighs 3.1 kg.', DYSON, 'primary', 'Dyson'),
    fact('The Dyson V15 Detect has a 0.76 litre bin.', DYSON, 'primary', 'Dyson'),
  ],
  products: [product('Shark Detect Pro', 'Shark', 'shark-detect-pro'), product('Dyson V15 Detect', 'Dyson', 'dyson-v15-detect')],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  keywords: { primary: 'stick vacuum battery life', secondary: ['shark detect pro battery life'] },
  competitorNotes: 'The pages that rank compare suction and price, and none of them gives a measured run time.',
  faqIdeas: [],
};

const BRIEF = {
  seoTitle: 'Stick vacuum battery life: Shark against Dyson',
  dek: 'Which stick vacuum runs longer on one charge, from the run times Choice measured in eco mode, and who each one suits in a flat with hard floors.',
  slug: 'autopilot-stick-vacuum-battery',
  kind: 'Comparison',
  searchIntent: 'Informational',
  primaryKeyword: 'stick vacuum battery life',
  secondaryKeywords: [],
  tags: ['vacuums', 'battery', 'home', 'cleaning'],
  wordCountTarget: 700,
  sections: [{ heading: 'Who should buy the Shark', kind: '', extractable: true, points: ['Run time'] }],
  faq: [],
  graphics: [],
};

const UNSUPPORTED = 'It is also the quietest of the two.';
const DRAFT = `Stick vacuum battery life decides which of these two lasts the week. Choice timed both in eco mode.[1]

## Stick vacuum battery life: who should buy the Shark

The Shark Detect Pro ran 61 minutes on one charge and the Dyson V15 Detect ran 54.[1] ${UNSUPPORTED}

## Who should skip both

Anyone with deep carpet through the whole house should look past both of these, because eco mode is the
setting that gives these run times and deep carpet needs the strong one. A corded vacuum costs less, never
runs flat, and cleans a big carpeted house in one go. Pick a stick for hard floors and quick jobs.`;

const REVIEW = {
  dimensions: { evidence: 90, position: 90, structure: 90, citability: 90, links: 90 },
  score: 90,
  pass: true,
  issues: [],
  position: { takesStance: true, stance: 'Buy the Shark for a flat.', recommendsEverythingEqually: false, picks: [], notes: '' },
  summary: 'Ready.',
};

/** Picks the topic with a test behind it, by the number the picker was shown for it. */
function pick(prompt: string) {
  const [, number] = /^\[(\d+)\] Stick vacuum battery life$/m.exec(prompt) ?? [];
  return { choice: Number(number), reason: 'Choice has timed both.' };
}

/** Cuts the claim nobody can support, and settles its issue once the page no longer says it, also when asked twice. */
function approve(prompt: string) {
  const [asked, page] = prompt.split('\nTHE PAGE\n');
  const printed = page.includes(UNSUPPORTED);
  const lines = [...asked.matchAll(/^(\d+)\. (.*)$/gm)].map(([, number, line]) => ({ number: Number(number), line }));
  if (/^You are the Approver .* Your last answer called\s/.test(asked)) {
    return { checks: lines.map(({ number, line }) => ({ number, ok: line.includes(UNSUPPORTED) && !printed, why: '' })) };
  }
  return {
    issues: lines.map(({ number, line }) => ({
      number,
      verdict: line.includes(UNSUPPORTED) ? (printed ? 'open' : 'removed') : 'cosmetic',
      why: 'No reader is misled.',
    })),
    problems: [],
    edits: printed ? [{ field: 'body', original: ` ${UNSUPPORTED}`, replacement: '' }] : [],
    canGoOut: !printed,
    summary: 'Both run times are in the research.',
  };
}

/** Each agent's answer, by how its prompt opens. */
const ANSWERS: ReadonlyArray<[opening: string, answer: (prompt: string) => object | string]> = [
  ['Choose the ONE topic', pick],
  ['Plan web research', () => ({ expert: ['stick vacuum run time test'] })],
  ['Synthesize a research dossier', () => DOSSIER],
  ['Propose the search queries', () => ({ candidates: ['stick vacuum battery life'] })],
  ['You are a senior SEO strategist', () => ({ primaryKeyword: 'stick vacuum battery life', intent: 'Informational', wordCountTarget: 700 })],
  ['You are the commissioning editor', () => ({ thesis: 'Battery life decides which stick vacuum to buy.', shape: 'question-led' })],
  ['Create the SEO content brief', () => BRIEF],
  ['Write the complete article', () => DRAFT],
  ['Audit every specific', () => ({ claims: [{ claim: UNSUPPORTED, kind: 'spec', supported: false, support: 'No noise figure.' }], notes: '' })],
  ['Grade one thing', () => ({ additions: ['The run times'], missing: [], verdict: 'ahead' })],
  ['You are a demanding editor', () => REVIEW],
  ['You are the Approver', approve],
];

const agents: ModelStub = async ({ prompt }) => {
  const [, answer] = ANSWERS.find(([opening]) => prompt.startsWith(opening)) ?? [];
  assert.ok(answer, `nobody expected this to be asked: ${prompt.slice(0, 200)}`);
  const reply = answer(prompt);
  return typeof reply === 'string' ? reply : JSON.stringify(reply);
};

/** The network for one test: the search service, the pages it finds, and GitHub, whose rebuild requests it counts. */
function fakeNetwork(t: TestContext): { rebuilds: number } {
  const previous = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previous;
  });
  const asked = { rebuilds: 0 };
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.origin === SEARCH_SERVICE) {
      return Response.json({ results: Object.entries(PAGES).map(([page, content]) => ({ url: page, title: page, content })) });
    }
    if (url.host === 'api.github.com') {
      asked.rebuilds += 1;
      return new Response(null, { status: 204 });
    }
    assert.ok(url.href in PAGES, `nothing should ask for ${url.href}`);
    return new Response(`<p>${PAGES[url.href]}</p>`, { headers: { 'Content-Type': 'text/html' } });
  }) as typeof fetch;
  return asked;
}

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('set to one article a day, a site goes from waiting topics to a live page on its own', { skip }, async (t) => {
  await migrate();
  await seedPlatforms();
  await setSetting(SITE, 'publish_mode', 'auto');
  await setSetting(SITE, AUTO_ARTICLES_PER_DAY_SETTING, 1);
  await setSetting(SITE, 'models', Object.fromEntries([...ENGINE_AGENTS].map((agent) => [agent, MODEL])));
  // Its one review fails, as most do, so the approver settles what that left open.
  await setSetting(SITE, MAX_REVISION_ROUNDS_SETTING, 0);
  await q(
    `WITH search AS (
       INSERT INTO scout_runs (platform_id, edition_id, status) VALUES ($1, 'au', 'done') RETURNING id
     )
     INSERT INTO topics (platform_id, edition_id, scout_run_id, title, norm_title, category, post_type, hero_image_url, hero_alt)
     SELECT $1, 'au', search.id, title, title, 'Home', 'article', 'https://images.sleekdrops.com/vacuum.jpg', 'A stick vacuum.'
       FROM search, unnest($2::text[]) title`,
    [SITE, ['A vacuum nobody has tested', 'Stick vacuum battery life']],
  );

  const network = fakeNetwork(t);
  const site = await loadPlatform(SITE);
  const id = await withModelStub(agents, () => scheduleArticle(site));
  assert.ok(id, 'an article is started');
  const article = async () => (await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]))[0];
  assert.equal((await article()).title, 'Stick vacuum battery life', "the picker's choice");

  const ran: string[] = [];
  for (let claimed = await claimNext([SITE]); claimed; claimed = await claimNext([SITE])) {
    const running = claimed;
    ran.push(running.stage);
    await withModelStub(agents, () => withEnv(SITE_ENV, () => runStage(running)));
    const { status, error } = await article();
    assert.ok(status === 'queued' || status === 'done', `${running.stage}: ${status} ${error ?? ''}`);
  }
  assert.deepEqual(ran, Object.keys(STAGE_AGENT).filter((stage) => stage !== 'edit'));

  const posts = await q<{ title: string; status: string; body_md: string }>(
    'SELECT title, status, body_md FROM posts WHERE platform_id = $1',
    [SITE],
  );
  assert.deepEqual(posts.map(({ title, status }) => [title, status]), [[BRIEF.seoTitle, 'published']]);
  assert.ok(posts[0].body_md.includes('ran 61 minutes') && !posts[0].body_md.includes(UNSUPPORTED), posts[0].body_md);
  assert.equal(network.rebuilds, 1, 'the site is told to rebuild');

  assert.equal(await scheduleArticle(site), null, "and that was today's");
  const { body } = await call<{ daily_plan: DailyPlan }>(createApp({ operatorAuth: TEST_OPERATOR_AUTH }), SITE, '/api/articles');
  assert.deepEqual([body.daily_plan.state, body.daily_plan.published, body.daily_plan.held], ['done', 1, 0]);
});
