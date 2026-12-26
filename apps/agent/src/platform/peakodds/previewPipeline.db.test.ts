// One Australian and one Global PeakOdds preview through the real runner's
// assemble stage, against Postgres seeded the way boot seeds it: the edition's
// footer lands on the stored draft, the stalest "As at" lands on
// articles.odds_as_at, a bookmaker named in the copy and a certainty word in
// the headline are reworded and stored, and wording the repair cannot clear
// fails with the reason on the card. A database of its own, where the editor
// that rewords runs on a Gemini model: that needs no credential, so the stub
// answers the repair call wherever the suite runs.
import '../../lib/testOffline.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { reachable, scratchDatabase, skip } from '../../db/scratchDatabase.js';
import { DAY_MS, HOUR_MS } from '../../lib/timeUnits.js';

const scratch = scratchDatabase('agent_peakodds_preview');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q, setSetting } = await import('../../db/pool.js');
const { migrate } = await import('../../db/migrate.js');
const { seedPlatforms } = await import('../profiles.js');
const { runStage } = await import('../../pipeline/runner.js');
const { AU_FOOTER, GLOBAL_FOOTER } = await import('./footers.js');
const { withModelStub } = await import('../../llm/modelStub.js');
const { COMPLIANCE_REPAIR_ROUNDS } = await import('../../pipeline/complianceRepair.js');
const { insertArticle } = await import('../../db/testFixtures.js');
const { ISSUE_PREFIX } = await import('../../agents/seoReviewer.js');

import type { ArticleRow, ContentBrief } from '../../pipeline/types.js';

if (reachable) {
  await migrate();
  await seedPlatforms();
  await setSetting('peakodds', 'models', { editor: 'gemini-2.5-flash' });
}

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** "YYYY-MM-DD HH:MM UTC", the way a picks table states when a price was seen. */
function asAtUtc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

const olderPrice = new Date(Date.now() - 3 * HOUR_MS);
const newerPrice = new Date(Date.now() - HOUR_MS);
olderPrice.setUTCSeconds(0, 0);
newerPrice.setUTCSeconds(0, 0);
const kickOff = new Date(Date.now() + 3 * DAY_MS);

function draft(extra = ''): string {
  return `- Swans v Lions at the SCG, ${kickOff.toISOString().slice(0, 16).replace('T', ' ')} UTC.
- The Lions have lost their first-choice ruck.
- The lean: Swans at the line.

## The picks

| Market | Selection | Indicative odds (decimal) | As at |
| --- | --- | --- | --- |
| Line | Swans -6.5 | 1.90 | ${asAtUtc(newerPrice)} |
| Head to head | Swans | 1.65 | ${asAtUtc(olderPrice)} |

## Why the Swans at the line

Their midfield won the contested ball by 18 in the last meeting.${extra}

## Verdict

A lean, not a certainty: the Swans' pressure game suits a ruck-less Lions side, and the prices are subject to change.`;
}

const PREVIEW_BRIEF: Omit<ContentBrief, 'slug'> = {
  seoTitle: 'Swans v Lions tips and preview',
  dek: 'A ruck-less Lions side, and why the line is the lean rather than the head to head.',
  author: 'desk',
  kind: 'Match preview',
  searchIntent: 'Informational',
  primaryKeyword: 'swans v lions tips',
  secondaryKeywords: [],
  tags: ['afl'],
  wordCountTarget: 900,
  sections: [],
  faq: [],
};

async function insertPreview(
  editionId: 'au' | 'global',
  body: string,
  fields: Partial<Record<keyof ArticleRow, unknown>> = {},
  seoTitle = PREVIEW_BRIEF.seoTitle,
): Promise<ArticleRow> {
  const brief: ContentBrief = { ...PREVIEW_BRIEF, seoTitle, slug: `swans-v-lions-preview-${randomUUID().slice(0, 8)}` };
  return insertArticle({
    platform_id: 'peakodds',
    edition_id: editionId,
    title: seoTitle,
    category: 'AFL',
    post_type: 'preview',
    stage: 'assemble',
    status: 'running',
    claimed_by: 'test-worker',
    claimed_at: new Date(),
    event_starts_at: kickOff.toISOString(),
    outline: JSON.stringify(brief),
    draft_md: body,
    ...fields,
  });
}

async function reload(id: string): Promise<ArticleRow> {
  return (await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]))[0];
}

for (const [editionId, footer, otherFooter] of [
  ['au', AU_FOOTER, GLOBAL_FOOTER],
  ['global', GLOBAL_FOOTER, AU_FOOTER],
] as const) {
  test(`${editionId} edition: a preview assembles with its footer and its odds_as_at`, { skip }, async () => {
    const article = await insertPreview(editionId, draft());
    await runStage(await reload(article.id));

    const assembled = await reload(article.id);
    assert.equal(assembled.status, 'queued', assembled.error ?? '');
    assert.equal(assembled.stage, 'image');
    assert.ok(assembled.draft_md?.startsWith(draft()), 'the draft itself is untouched');
    assert.ok(assembled.draft_md?.includes(footer), 'the edition footer is appended');
    assert.ok(!assembled.draft_md?.includes(otherFooter));
    assert.equal(assembled.odds_as_at?.toISOString(), olderPrice.toISOString(), 'the stalest price');
    assert.equal(assembled.frontmatter?.postType, 'preview');
  });
}

const BOOKMAKER_LINK = '[Compare prices](https://www.sportsbet.com.au/betting/afl)';

/** A repair model that answers every round with the same rewrite of the bookmaker link. */
function rewordingLink(replacement: string): (call: { prompt: string }) => Promise<string> {
  return async () => JSON.stringify({ replacements: [{ field: 'body', original: BOOKMAKER_LINK, replacement }] });
}

test('a bookmaker link in the copy is reworded, stored, and the preview moves on', { skip }, async () => {
  const article = await insertPreview('au', draft(` ${BOOKMAKER_LINK}`));
  await withModelStub(rewordingLink('Prices are subject to change.'), async () => runStage(await reload(article.id)));

  const assembled = await reload(article.id);
  assert.equal(assembled.status, 'queued', assembled.error ?? '');
  assert.equal(assembled.stage, 'image');
  assert.ok(assembled.draft_md?.startsWith(draft(' Prices are subject to change.')), 'the reworded draft is stored');
  const [session] = await q<{ summary: string; llm_calls: number }>(
    "SELECT summary, llm_calls FROM agent_sessions WHERE article_id = $1 AND agent = 'assembler'",
    [article.id],
  );
  assert.match(session.summary, /after 1 compliance repair round/);
  assert.equal(session.llm_calls, 1, 'the repair call is billed to the assemble session');
});

test('wording the repair cannot clear goes back to the writer while rewrite rounds are left', { skip }, async () => {
  const article = await insertPreview('au', draft(` ${BOOKMAKER_LINK}`));
  await withModelStub(rewordingLink(BOOKMAKER_LINK.replace('Compare prices', 'Compare')), async () =>
    runStage(await reload(article.id)),
  );

  const sentBack = await reload(article.id);
  assert.equal(sentBack.stage, 'edit');
  assert.equal(sentBack.status, 'queued', sentBack.error ?? '');
  assert.equal(sentBack.error, null);
  assert.equal(sentBack.failure_class, null);
  assert.equal(sentBack.assembly_rewrite_round, 1);
  const assemblyIssues = (sentBack.seo_review?.issues ?? []).filter((issue) => issue.issue.startsWith(ISSUE_PREFIX.assembly));
  assert.equal(assemblyIssues.length, 1);
  assert.match(assemblyIssues[0].issue, /^Assembly - links or names a blocked domain on PunterGang: sportsbet\.com\.au/);
  assert.equal(assemblyIssues[0].severity, 'high');
  assert.ok(!sentBack.draft_md?.includes(AU_FOOTER), 'nothing from the failed pass is stored');
  const [session] = await q<{ summary: string }>(
    "SELECT summary FROM agent_sessions WHERE article_id = $1 AND agent = 'assembler'",
    [article.id],
  );
  assert.equal(
    session.summary,
    `assembly failed -> sent back to writer (round 1 of 2): ${assemblyIssues[0].issue.slice(ISSUE_PREFIX.assembly.length)}`,
  );
});

test('wording the repair cannot clear fails assembly with the rounds and the sentence on the card', { skip }, async () => {
  // Its rewrite rounds with the writer already spent, so the failure stops for a person.
  const article = await insertPreview('au', draft(` ${BOOKMAKER_LINK}`), { assembly_rewrite_round: 2 });
  await withModelStub(rewordingLink(BOOKMAKER_LINK.replace('Compare prices', 'Compare')), async () =>
    runStage(await reload(article.id)),
  );

  const failed = await reload(article.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.stage, 'assemble');
  assert.equal(failed.failure_class, 'content');
  assert.ok(failed.error?.startsWith(`${COMPLIANCE_REPAIR_ROUNDS} compliance repair rounds ran`), failed.error ?? '');
  assert.match(failed.error ?? '', /blocked domain[\s\S]*sportsbet\.com\.au/);
  assert.match(failed.error ?? '', /\n2 rewrite rounds with the writer did not fix it\.$/);
  assert.equal(failed.odds_as_at, null);
  assert.ok(!failed.draft_md?.includes(AU_FOOTER), 'nothing from the failed pass is stored');
});

test('a certainty word in the headline and hero alt is reworded into the stored brief, title and frontmatter', { skip }, async () => {
  const title = 'Swans v Lions tips: the Swans are a certainty';
  const alt = 'Swans ruck at the SCG, a certainty to start';
  const rewordedTitle = 'Swans v Lions tips: why the Swans are the lean';
  const rewordedAlt = 'Swans ruck at the SCG';
  const article = await insertPreview(
    'au',
    draft(),
    { hero_image_url: 'https://images.example.com/swans-ruck.jpg', hero_alt: alt },
    title,
  );
  await withModelStub(
    async () =>
      JSON.stringify({
        replacements: [
          { field: 'title', original: title, replacement: rewordedTitle },
          { field: 'heroAlt', original: alt, replacement: rewordedAlt },
        ],
      }),
    async () => runStage(await reload(article.id)),
  );

  const assembled = await reload(article.id);
  assert.equal(assembled.status, 'queued', assembled.error ?? '');
  assert.equal(assembled.outline?.seoTitle, rewordedTitle, 'a re-assembly builds the title from the reworded brief');
  assert.equal(assembled.title, rewordedTitle, 'the admin list shows the reworded title');
  assert.equal(assembled.frontmatter?.title, rewordedTitle);
  assert.equal(assembled.hero_alt, rewordedAlt);
  assert.equal(assembled.frontmatter?.heroAlt, rewordedAlt);
  assert.deepEqual(assembled.outline?.tags, PREVIEW_BRIEF.tags, 'the rest of the brief is untouched');
});
