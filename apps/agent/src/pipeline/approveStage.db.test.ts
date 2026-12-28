// The approve stage on a site that publishes on its own, run the way the
// worker runs it: claimed, then runStage with the real executor, every model
// call answered by a stub. From the image stage an article goes to the
// approver, and from there to the site or to a person. A database of this
// file's own, because the suite flips the site's publish_mode, which every
// suite on the shared database reads.
import '../lib/testOffline.js';
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { call, TEST_OPERATOR_AUTH } from '../api/testClient.js';
import { fakeGitHub } from '../tools/githubFake.js';

/** Stand-ins for the site: config reads them at import, and the publish target each time it publishes. */
const SITE_ENV = { GITHUB_TOKEN: 'test-token', GITHUB_REPO: 'example/sleekdrops', SITE_URL: 'https://sleekdrops.com' };

const scratch = scratchDatabase('agent_approve_stage');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(
  reachable ? { DATABASE_URL: scratch.url, ...SITE_ENV } : {},
  () => import('../db/pool.js'),
);
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { saveOffer } = await import('../db/offers.js');
const { deleteInsertedArticles, insertArticle, insertPost } = await import('../db/testFixtures.js');
const { getEdition } = await import('../platform/registry.js');
const { appendComplianceFooter } = await import('../content/compliance.js');
const { COPIED_PASSAGE_RULES } = await import('../content/slop.js');
const { createApp } = await import('../api/server.js');
const { APPROVER_AGENT } = await import('../agents/approver.js');
const { ISSUE_PREFIX } = await import('../agents/seoReviewer.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { ClaudeUsageHoldError } = await import('../llm/claudeUsage.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { issuesToSettle, lookup } = await import('./approvalIssues.js');
const { retryFromStage } = await import('./retry.js');
const { runStage } = await import('./runner.js');
const { claimNext } = await import('./worker.js');

import type { AgentEvent } from '../lib/productEvents.js';
import type { ModelStub } from '../llm/modelStub.js';
import type { PublishMode } from './publishMode.js';
import type { ArticleRow, SeoReview } from './types.js';

const SITE = 'sleekdrops';
const PUNTERGANG = 'peakodds';
/** A model that needs no credential, so the stub answers wherever the suite runs. */
const MODEL = 'gemini-2.5-flash';
const CHOICE_URL = 'https://www.choice.com.au/stick-vacuums';
const HERO = 'https://images.sleekdrops.com/stick-vacuum.jpg';

const UNSUPPORTED = 'It also won an award in 2024.';
const BODY = `Stick vacuum battery life decides which of these two lasts the week. Choice timed both in eco mode.[1]

## Stick vacuum battery life: who should buy the Shark

The Shark Detect Pro ran 61 minutes on one charge and the Dyson V15 Detect ran 54.[1] ${UNSUPPORTED}[1]

## Who should skip both

Anyone with deep carpet through the whole house should look past both of these, because eco mode is the
setting that gives these run times and deep carpet needs the strong one. A corded vacuum costs less, never
runs flat, and cleans a big carpeted house in one go. Pick a stick for hard floors and quick jobs.`;

const research = {
  summary: 'Battery life, not suction, splits the two stick vacuums.',
  facts: [
    { fact: 'Choice measured 61 minutes of run time on the Shark Detect Pro in eco mode.', sourceUrl: CHOICE_URL, tier: 'independent-test', date: '2026-05', publisher: 'Choice' },
    { fact: 'Choice measured 54 minutes of run time on the Dyson V15 Detect in eco mode.', sourceUrl: CHOICE_URL, tier: 'independent-test', date: '2026-05', publisher: 'Choice' },
  ],
  products: [],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  keywords: { primary: 'stick vacuum battery life', secondary: [] },
  competitorNotes: '',
  faqIdeas: [],
};

const outline = {
  seoTitle: 'Stick vacuum battery life: Shark against Dyson',
  dek: 'Which stick vacuum runs longer on one charge, from the run times Choice measured in eco mode, and who each one suits in a flat with hard floors.',
  slug: 'approve-stage-stick-vacuum-battery',
  kind: 'Comparison',
  searchIntent: 'Informational',
  primaryKeyword: 'stick vacuum battery life',
  secondaryKeywords: [],
  tags: ['vacuums', 'battery', 'home', 'cleaning'],
  wordCountTarget: 600,
  sections: [],
  faq: [],
};

const FORCED_REVIEW: SeoReview = {
  score: 61,
  pass: false,
  forcedThrough: true,
  summary: 'One award the dossier does not carry.',
  issues: [{ severity: 'high', issue: `${ISSUE_PREFIX.claim}[date] "${UNSUPPORTED}" - No award in the dossier.`, fix: 'Cut it.' }],
  claimAudit: { checked: 9, unsupported: 1 },
};

const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH });

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  for (const site of [SITE, PUNTERGANG]) {
    await setSetting(site, 'models', { [APPROVER_AGENT]: MODEL, editor: MODEL, seo_reviewer: MODEL });
  }
});

afterEach(async () => {
  if (!reachable) return;
  await q('DELETE FROM posts');
  await deleteInsertedArticles();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** A SleekDrops article that has been assembled, queued for `stage` on a site in this publish mode. */
async function queued(
  stage: 'seo_review' | 'edit' | 'assemble' | 'image' | 'approve',
  publishMode: PublishMode = 'auto',
  fields: Partial<Record<keyof ArticleRow, unknown>> = {},
): Promise<string> {
  await setSetting(SITE, 'publish_mode', publishMode);
  const { id } = await insertArticle({
    platform_id: SITE,
    title: outline.seoTitle,
    slug: outline.slug,
    category: 'Home',
    post_type: 'article',
    stage,
    status: 'queued',
    lease_expires_at: null,
    revision_round: 2,
    research: JSON.stringify(research),
    outline: JSON.stringify(outline),
    draft_md: BODY,
    seo_review: JSON.stringify(FORCED_REVIEW),
    frontmatter: JSON.stringify({ title: outline.seoTitle }),
    hero_image_url: HERO,
    hero_alt: 'A stick vacuum on a timber floor.',
    ...fields,
  });
  return id;
}

type StoredArticle = ArticleRow & { stage_attempts: number };

const article = async (id: string): Promise<StoredArticle> =>
  (await q<StoredArticle>('SELECT * FROM articles WHERE id = $1', [id]))[0];

const notAsked: ModelStub = async ({ prompt }) => {
  throw new assert.AssertionError({ message: `no model should be asked here: ${prompt.slice(0, 200)}` });
};

/** The approver giving these answers in turn, and clearing what it is asked to look at a second time. */
function approver(...answers: object[]): ModelStub {
  let asked = 0;
  return async ({ prompt }) => {
    if (/^You are the Approver for SleekDrops\. Your last answer called\s/.test(prompt)) {
      const points = [...prompt.matchAll(/^(\d+)\. Point: /gm)];
      return JSON.stringify({ checks: points.map(([, number]) => ({ number: Number(number), ok: true })) });
    }
    assert.match(prompt, /^You are the Approver for SleekDrops\. Decide whether this page can go out\./);
    return JSON.stringify({ issues: [], problems: [], edits: [], canGoOut: true, summary: '', ...answers[Math.min(asked++, answers.length - 1)] });
  };
}

/** Claim the queued article the way the worker does and run its stage. */
async function runNext(model: ModelStub = notAsked, site = SITE) {
  const claimed = await claimNext([site]);
  assert.ok(claimed, 'the worker claims the article');
  const events: AgentEvent[] = [];
  await withModelStub(model, () => runStage(claimed, undefined, { trackEvent: (event) => events.push(event) }));
  const [session] = await q<{ agent: string; status: string; summary: string }>(
    'SELECT agent, status, summary FROM agent_sessions WHERE article_id = $1 ORDER BY started_at DESC LIMIT 1',
    [claimed.id],
  );
  return { row: await article(claimed.id), session, events };
}

const OPEN = { number: 1, verdict: 'open', why: 'The research has no award.' };
const CUT_AND_CLEAR = [
  { issues: [OPEN], edits: [{ field: 'body', original: `${UNSUPPORTED}[1]`, replacement: '' }] },
  { issues: [{ number: 1, verdict: 'removed' }], summary: 'Both run times are in the research.' },
];

test('from the image stage, only a site that publishes on its own goes to the approver', { skip }, async () => {
  const next: Array<[PublishMode, string, string]> = [
    ['auto', 'approve', 'queued'],
    ['approval', 'publish', 'waiting_approval'],
    ['draft', 'publish', 'queued'],
  ];
  for (const [mode, stage, status] of next) {
    await queued('image', mode);
    const { row } = await runNext();
    assert.deepEqual([row.stage, row.status, row.approval], [stage, status, null], mode);
    await deleteInsertedArticles();
  }
});

test('an approved article is queued to publish, with what was cut kept beside it', { skip }, async () => {
  const id = await queued('approve', 'auto', { daily_auto: true });
  const { row, session, events } = await runNext(approver(...CUT_AND_CLEAR));

  assert.deepEqual([row.stage, row.status], ['publish', 'queued']);
  assert.equal(row.draft_md, BODY.replace(` ${UNSUPPORTED}[1]`, ''));
  assert.equal(row.approval?.decision, 'approved');
  assert.deepEqual(row.approval?.edits, [{ field: 'body', before: `${UNSUPPORTED}[1]`, after: '' }]);
  assert.deepEqual(session, {
    agent: APPROVER_AGENT,
    status: 'done',
    summary: 'approved after 1 edit: Both run times are in the research.',
  });
  assert.deepEqual(events, [
    {
      name: AGENT_EVENTS.articleApprovalDecided,
      distinctId: id,
      properties: {
        article_id: id,
        platform_id: SITE,
        decision: 'approved',
        review_passed: false,
        edits: 1,
        graphic_edits: 0,
        edits_refused: 0,
        graphic_edits_refused: 0,
        reasons: 0,
        daily_auto: true,
      },
    },
  ]);
});

test('the approver has what a person gave the article, and a cut keeps the offers they attached', { skip }, async () => {
  const [topic] = await q<{ id: string }>(
    `INSERT INTO topics (platform_id, edition_id, title, norm_title, category, source, status, instructions)
     VALUES ($1, 'au', $2, 'approve-stage-brief', 'Home', 'manual', 'approved', 'Say who should skip both.') RETURNING id`,
    [SITE, outline.seoTitle],
  );
  const shop = 'https://www.jbhifi.com.au/products/shark-detect-pro';
  const id = await queued('approve', 'auto', {
    topic_id: topic.id,
    draft_md: BODY.replace('The Shark Detect Pro ran', 'The [Shark Detect Pro](/go/shark-detect-pro) ran'),
  });
  await saveOffer(id, {
    goSlug: 'shark-detect-pro',
    productName: 'Shark Detect Pro',
    url: shop,
    price: '799.00',
    currency: 'AUD',
    priceObservedOn: '2026-12-20',
    preorder: false,
    releaseDate: null,
    merchant: 'JB Hi-Fi',
    source: 'editor',
    enteredBy: 'operator',
  });
  const prompts: string[] = [];
  const answers = approver(...CUT_AND_CLEAR);
  const { row } = await runNext(async (call) => {
    prompts.push(call.prompt);
    return answers(call);
  });
  assert.match(prompts[0], /"instructions": "Say who should skip both\."/);
  assert.match(prompts[0], /"merchant": "JB Hi-Fi",\s+"price": "A\$799"/);
  assert.equal(row.approval?.edits.length, 1, row.approval?.summary);
  assert.deepEqual(row.affiliate_links?.map(({ default_url }) => default_url), [shop]);
});

test('a held article waits for a person, who sees why on its card', { skip }, async () => {
  const id = await queued('approve');
  const { row, session, events } = await runNext(approver({ issues: [OPEN], summary: 'One claim is not in the research.' }));

  assert.deepEqual([row.stage, row.status, row.error], ['publish', 'waiting_approval', null]);
  assert.equal(row.draft_md, BODY, 'untouched');
  assert.deepEqual(row.approval?.reasons, [`Not in the research: "${UNSUPPORTED}" - The research has no award.`]);
  assert.equal(session.summary, 'held for a person: One claim is not in the research.');
  assert.equal((events[0].properties as { decision: string }).decision, 'held');

  const { body } = await call<{ articles: Array<{ id: string; approval_reason: string | null }> }>(app, SITE, '/api/articles');
  assert.equal(body.articles.find((card) => card.id === id)?.approval_reason, 'One claim is not in the research.');
});

test('a site taken off auto while its article was read keeps the article for a person', { skip }, async () => {
  await queued('approve');
  const clear = approver(...CUT_AND_CLEAR);
  const { row } = await runNext(async (call) => {
    await setSetting(SITE, 'publish_mode', 'approval');
    return clear(call);
  });
  assert.equal(row.approval?.decision, 'approved');
  assert.equal(row.status, 'waiting_approval');
  const { body } = await call<{ articles: Array<{ id: string; approval_reason: string | null }> }>(app, SITE, '/api/articles');
  assert.equal(body.articles.find((card) => card.id === row.id)?.approval_reason, null, 'nothing is held against it');
});

test('a usage limit puts the article back in the queue, with no decision and no attempt spent', { skip }, async () => {
  await queued('approve');
  const { row } = await runNext(async () => {
    throw new ClaudeUsageHoldError(new Date(Date.now() + 3_600_000), null);
  });
  assert.deepEqual([row.stage, row.status, row.approval, row.stage_attempts], ['approve', 'queued', null, 0]);
});

test('from its last failed review to the live site, nobody is asked', { skip }, async (t) => {
  const github = fakeGitHub(t);
  // An earlier round's issue the editor never answered. The last review does not repeat it.
  const earlier = { severity: 'high' as const, issue: 'The dek promises a price the body never gives.', fix: '' };
  const id = await queued('seo_review', 'auto', {
    daily_auto: true,
    seo_review: JSON.stringify({ ...FORCED_REVIEW, issues: [...FORCED_REVIEW.issues, earlier] }),
  });
  const failing: ModelStub = async ({ prompt }) => {
    if (prompt.startsWith('Audit every specific')) {
      return JSON.stringify({ claims: [{ claim: UNSUPPORTED, kind: 'date', supported: false, support: 'No award in the dossier.' }], notes: '' });
    }
    if (prompt.startsWith('Grade one thing')) return '{"additions": ["The eco-mode run times"], "missing": [], "verdict": "ahead"}';
    return JSON.stringify({
      dimensions: { evidence: 70, position: 80, structure: 80, citability: 80, links: 80 },
      score: 78,
      pass: false,
      issues: [],
      position: { takesStance: true, stance: 'Buy the Shark for a flat.', recommendsEverythingEqually: false, picks: [], notes: '' },
      summary: 'One award the dossier does not carry.',
    });
  };

  assert.equal((await runNext(failing)).row.stage, 'assemble');
  assert.equal((await runNext()).row.stage, 'image');
  assert.equal((await runNext()).row.stage, 'approve');
  const { seo_review: review, draft_md: draft } = await article(id);
  const toSettle = issuesToSettle(review, lookup(draft ?? ''));
  assert.ok(toSettle.some(({ claim }) => claim === UNSUPPORTED), 'the award');
  assert.ok(toSettle.some(({ text }) => text === earlier.issue), 'and what an earlier round left');
  const verdicts = (removed: boolean) =>
    toSettle.map(({ claim }, index) => ({
      number: index + 1,
      verdict: claim === UNSUPPORTED ? (removed ? 'removed' : 'open') : 'cosmetic',
      why: 'The dek promises no price.',
    }));
  const approved = await runNext(
    approver({ ...CUT_AND_CLEAR[0], issues: verdicts(false) }, { ...CUT_AND_CLEAR[1], issues: verdicts(true) }),
  );
  assert.deepEqual([approved.row.stage, approved.row.status], ['publish', 'queued'], approved.session.summary);

  const { row, events } = await withEnv(SITE_ENV, () => runNext());
  assert.deepEqual([row.stage, row.status], ['done', 'done'], row.error ?? '');
  assert.deepEqual(events.map((event) => event.name), [AGENT_EVENTS.dailyArticlePublished]);
  const [post] = await q<{ status: string; body_md: string }>('SELECT status, body_md FROM posts WHERE slug = $1', [outline.slug]);
  assert.equal(post.status, 'published');
  assert.ok(!post.body_md.includes(UNSUPPORTED) && post.body_md.includes('ran 61 minutes'));
  assert.equal(github.calls.length, 1, 'and the site is rebuilt');
});

test('what a person asked for in feedback is read and never cut', { skip }, async () => {
  const id = await queued('edit', 'auto', { feedback: 'Say that it won an award.' });
  await runNext(async () => BODY);
  assert.ok((await article(id)).feedback_applied_at, 'the editor worked it in');

  await q("UPDATE articles SET stage = 'approve' WHERE id = $1", [id]);
  const { row } = await runNext(approver(CUT_AND_CLEAR[0]));
  assert.deepEqual([row.stage, row.status, row.approval?.edits], ['publish', 'waiting_approval', []]);
  assert.equal(row.draft_md, BODY, 'untouched');
});

test('the footer on every PunterGang page is not a copied passage when a person sends one back', { skip }, async () => {
  const edition = await getEdition(PUNTERGANG, 'au');
  const page = (body: string) => appendComplianceFooter(body, edition);
  await insertPost(q, { platform_id: PUNTERGANG, edition_id: 'au', slug: 'another-preview', body_md: page('Collingwood start as favourites on Saturday.') });
  const revised = 'Carlton beat Collingwood by nine points in August.';
  await insertArticle({
    platform_id: PUNTERGANG,
    category: 'AFL',
    title: 'Carlton against Collingwood',
    slug: 'sent-back-preview',
    stage: 'edit',
    status: 'queued',
    lease_expires_at: null,
    feedback: 'Say who won.',
    draft_md: page('Carlton have won four of their last five at the ground.'),
    keyword_plan: JSON.stringify({
      primaryKeyword: 'carlton v collingwood',
      secondaryKeywords: [],
      serpFeatures: [],
      paaQuestions: [],
      entities: [],
      contentGaps: [],
      snippetTarget: { question: '', format: 'paragraph', answer: '' },
      competitors: [{ url: 'https://example.com/preview' }],
    }),
  });
  const prompts: string[] = [];
  const passing: ModelStub = async ({ prompt }) => {
    prompts.push(prompt);
    if (prompt.startsWith('Revise this draft')) return revised;
    if (prompt.startsWith('Audit every specific')) return '{"claims": [], "notes": ""}';
    if (prompt.startsWith('Grade one thing')) return '{"additions": [], "verdict": "adds-substantially"}';
    return '{"dimensions": {}, "score": 92, "pass": true, "issues": [], "position": {"takesStance": true}, "summary": ""}';
  };
  await runNext(passing, PUNTERGANG);
  const { row } = await runNext(passing, PUNTERGANG);

  const copied = (text: string) => Object.values(COPIED_PASSAGE_RULES).some((rule) => text.includes(rule));
  assert.ok(row.seo_review, 'it was reviewed again');
  assert.deepEqual(row.seo_review.issues.filter(({ issue }) => copied(issue)), []);
  assert.ok(!copied(prompts[0]), 'nor is the editor told to rewrite it');
  assert.deepEqual(prompts.map((prompt) => prompt.includes(edition.complianceFooter)), [false, false, false, false], 'no model is shown it');
  assert.equal(row.draft_md, page(revised), 'and the draft keeps it, word for word');
});

test('a new draft owes the old one nothing: not its decision, nor the feedback worked into it', { skip }, async () => {
  const id = await queued('approve', 'auto', { feedback_applied_at: new Date() });
  await runNext(approver({ issues: [OPEN] }));
  assert.equal((await article(id)).approval?.decision, 'held');
  assert.equal((await retryFromStage(id, 'write')).ok, true);
  const { approval, feedback_applied_at } = await article(id);
  assert.deepEqual([approval, feedback_applied_at], [null, null]);
});
