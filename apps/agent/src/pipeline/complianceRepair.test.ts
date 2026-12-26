// The compliance repair at assembly: wording that breaks a rule is reworded
// and re-checked, everything else fails the way it always has.
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASSEMBLY_VALIDATION_FAILED_MESSAGE, AssemblyValidationError } from '../agents/assembler.js';
import type { ComplianceRewrite } from '../agents/complianceFixer.js';
import { promptContextFromSeed } from '../agents/context.js';
import { recordingLogger } from '../lib/recordingLogger.js';
import { UsageTracker } from '../llm/index.js';
import { withModelStub } from '../llm/modelStub.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { sleekdropsSeed } from '../platform/sleekdrops/index.js';
import {
  assembleWithRepair,
  COMPLIANCE_REPAIR_ROUNDS,
  ComplianceRepairExhaustedError,
  NOT_A_FLAGGED_SENTENCE_MESSAGE,
} from './complianceRepair.js';
import { classifyFailure } from './failures.js';
import type { ArticleRow, ContentBrief } from './types.js';

const ctx = promptContextFromSeed(peakoddsSeed, 'au');

// The sentence that held the stuck PGA Tour schedule article at assemble:
// "certainty" about the calendar, not about a result.
const FLAGGED = 'The 2027 changes bring more schedule certainty for players and punters alike.';
const REWORDED = 'The 2027 changes give players and punters a clearer schedule.';

const DRAFT = `The PGA Tour has moved three events for 2027.

## What changes

${FLAGGED} The season now opens in Hawaii and closes in late August.

## What it means for betting

Earlier finals shift when futures markets open, so prices can move before the first event.`;

const CLEAN_DRAFT = DRAFT.replace(FLAGGED, REWORDED);

const brief: ContentBrief = {
  seoTitle: '2027 PGA Tour schedule changes: a betting guide',
  dek: 'Three events move, and the futures markets move with them.',
  slug: '2027-pga-tour-schedule-changes-betting',
  author: 'desk',
  kind: 'explainer',
  searchIntent: 'informational',
  primaryKeyword: 'pga tour schedule 2027',
  secondaryKeywords: [],
  tags: ['golf', 'pga tour'],
  wordCountTarget: 900,
  sections: [],
  faq: [],
};

function article(overrides: Partial<ArticleRow> = {}): ArticleRow {
  return {
    id: 'bdb9c73e-2979-4b25-a399-b561f32d280d',
    platform_id: 'peakodds',
    edition_id: 'au',
    title: brief.seoTitle,
    slug: brief.slug,
    category: 'Golf',
    post_type: 'article',
    stage: 'assemble',
    status: 'running',
    revision_round: 2,
    assembly_rewrite_round: 0,
    research: null,
    outline: brief,
    draft_md: DRAFT,
    frontmatter: null,
    hero_image_url: null,
    hero_alt: null,
    ...overrides,
  } as ArticleRow;
}

/** A fixer that answers each round from a list, and counts the rounds it was asked for. */
function scriptedFixer(...rounds: ComplianceRewrite[][]) {
  const calls: number[] = [];
  return {
    calls,
    fix: async () => {
      calls.push(calls.length + 1);
      return rounds[Math.min(calls.length - 1, rounds.length - 1)];
    },
  };
}

const noModelExpected = async (): Promise<string> => {
  throw new Error('no repair model should be needed');
};

test('a certainty word in the body is reworded and the article assembles', async () => {
  const fixer = scriptedFixer([{ field: 'body', original: FLAGGED, replacement: REWORDED }]);
  const { log, lines } = recordingLogger();
  const result = await assembleWithRepair(ctx, article(), [], new UsageTracker(), async () => 'repair-model', {
    fix: fixer.fix,
    log,
  });

  assert.equal(result.rounds, 1);
  assert.ok(result.assembled.body.startsWith(CLEAN_DRAFT), 'only the flagged sentence changed');
  assert.equal(result.article.draft_md, CLEAN_DRAFT);
  assert.deepEqual(lines, [
    {
      level: 'info',
      message: 'compliance repair round',
      fields: {
        article_id: 'bdb9c73e-2979-4b25-a399-b561f32d280d',
        round: 1,
        problems_before: 1,
        problems_after: 0,
        rewrites_applied: 1,
        rewrites_refused: 0,
      },
    },
  ]);
});

test('the repair asks the model once and its usage lands on the stage tracker', async () => {
  const tracker = new UsageTracker();
  const prompts: string[] = [];
  const result = await withModelStub(
    async (call) => {
      prompts.push(call.prompt);
      return JSON.stringify({ replacements: [{ field: 'body', original: FLAGGED, replacement: REWORDED }] });
    },
    () => assembleWithRepair(ctx, article(), [], tracker, async () => 'repair-model', { log: recordingLogger().log }),
  );
  assert.equal(result.rounds, 1);
  assert.equal(tracker.llmCalls, 1);
  assert.deepEqual([...tracker.models], ['repair-model']);
  assert.ok(prompts[0].includes(`"${FLAGGED}"`), 'the prompt quotes the flagged sentence');
});

test('a certainty word in the SEO title is reworded and the frontmatter carries the new title', async () => {
  const title = '2027 PGA Tour schedule: more certainty for punters';
  const fixer = scriptedFixer([{ field: 'title', original: title, replacement: 'What the 2027 PGA Tour schedule means for punters' }]);
  const result = await assembleWithRepair(
    ctx,
    article({ outline: { ...brief, seoTitle: title }, draft_md: CLEAN_DRAFT }),
    [],
    new UsageTracker(),
    async () => 'repair-model',
    { fix: fixer.fix, log: recordingLogger().log },
  );
  assert.equal(result.assembled.frontmatter.title, 'What the 2027 PGA Tour schedule means for punters');
  assert.equal(result.article.outline?.seoTitle, 'What the 2027 PGA Tour schedule means for punters');
  assert.equal(result.article.draft_md, CLEAN_DRAFT, 'the body is untouched');
});

test('a flagged tag and hero alt text are reworded where the assembler reads them from', async () => {
  const alt = 'Golfer on the first tee, a certainty for the 2027 opener';
  const fixer = scriptedFixer([
    { field: 'tags', original: 'schedule certainty', replacement: 'schedule' },
    { field: 'heroAlt', original: alt, replacement: 'Golfer on the first tee at the 2027 opener' },
  ]);
  const result = await assembleWithRepair(
    ctx,
    article({
      draft_md: CLEAN_DRAFT,
      outline: { ...brief, tags: ['golf', 'schedule certainty', 'pga tour'] },
      hero_image_url: 'https://images.example.com/tee.jpg',
      hero_alt: alt,
    }),
    [],
    new UsageTracker(),
    async () => 'repair-model',
    { fix: fixer.fix, log: recordingLogger().log },
  );
  assert.deepEqual(result.assembled.frontmatter.tags, ['golf', 'schedule', 'pga tour']);
  assert.equal(result.assembled.frontmatter.heroAlt, 'Golfer on the first tee at the 2027 opener');
  assert.equal(result.article.hero_alt, 'Golfer on the first tee at the 2027 opener');
});

test('a problem rewording cannot fix fails at once, with no model asked', async () => {
  const fixer = scriptedFixer([]);
  // A preview with no picks table: the table is not wording.
  await assert.rejects(
    assembleWithRepair(ctx, article({ post_type: 'preview' }), [], new UsageTracker(), noModelExpected, {
      fix: fixer.fix,
      log: recordingLogger().log,
    }),
    (err: unknown) => err instanceof AssemblyValidationError && !err.repairable && /picks table/.test(err.message),
  );
  assert.deepEqual(fixer.calls, []);
});

test('a commercial piece with nothing to click fails at once, even beside wording a rewrite could fix', async () => {
  // A blocked domain in the copy is repairable wording; no rewording adds the affiliate link the piece lacks.
  const sleekdrops = promptContextFromSeed(sleekdropsSeed, 'au');
  const withBlockedDomain = { ...sleekdrops, platform: { ...sleekdrops.platform, blockedLinkDomains: ['dealsite.example'] } };
  const fixer = scriptedFixer([]);
  await assert.rejects(
    assembleWithRepair(
      withBlockedDomain,
      article({
        platform_id: 'sleekdrops',
        category: 'Home',
        post_type: 'article',
        outline: { ...brief, slug: 'best-budget-air-fryers' },
        keyword_plan: { intent: 'Commercial Investigation', primaryKeyword: 'air fryer', wordCountTarget: 1500 },
        draft_md: '## Our pick\n\nThe Ninja is the one to buy, and dealsite.example lists it.',
      } as Partial<ArticleRow>),
      [],
      new UsageTracker(),
      noModelExpected,
      { fix: fixer.fix, log: recordingLogger().log },
    ),
    (err: unknown) =>
      err instanceof AssemblyValidationError && !err.repairable && /no affiliate links for a Commercial Investigation piece/.test(err.message),
  );
  assert.deepEqual(fixer.calls, []);
});

test('wording still there after the last round fails on its content, saying how many rounds ran and what was refused', async () => {
  const fixer = scriptedFixer([
    { field: 'body', original: 'A sentence the draft never had.', replacement: 'Anything.' },
    { field: 'body', original: FLAGGED.replace('players', 'golfers'), replacement: REWORDED },
  ]);
  const err = await assembleWithRepair(ctx, article(), [], new UsageTracker(), async () => 'repair-model', {
    fix: fixer.fix,
    log: recordingLogger().log,
  }).then(
    () => assert.fail('expected the repair to run out of rounds'),
    (error: unknown) => error,
  );

  assert.ok(err instanceof ComplianceRepairExhaustedError);
  assert.equal(fixer.calls.length, COMPLIANCE_REPAIR_ROUNDS);
  assert.equal(err.rounds, COMPLIANCE_REPAIR_ROUNDS);
  assert.ok(err.message.startsWith(`${COMPLIANCE_REPAIR_ROUNDS} compliance repair rounds ran and ${ASSEMBLY_VALIDATION_FAILED_MESSAGE}:`));
  assert.ok(err.message.includes(`certainty language: "certainty" (certainty) in "${FLAGGED}"`));
  assert.ok(err.message.includes(NOT_A_FLAGGED_SENTENCE_MESSAGE));
  assert.deepEqual(classifyFailure(err), { failureClass: 'content', signal: null });
});

test('a second rewrite of a sentence the first already replaced is refused, and the first still lands', async () => {
  const fixer = scriptedFixer([
    { field: 'body', original: FLAGGED, replacement: REWORDED },
    { field: 'body', original: FLAGGED, replacement: 'A second rewrite of the same sentence.' },
  ]);
  const { log, lines } = recordingLogger();
  const result = await assembleWithRepair(ctx, article(), [], new UsageTracker(), async () => 'repair-model', {
    fix: fixer.fix,
    log,
  });
  assert.equal(result.article.draft_md, CLEAN_DRAFT);
  assert.equal(result.rounds, 1);
  assert.equal(lines[0].fields.rewrites_refused, 1);
});

test('an article that passes needs no model and no round', async () => {
  const result = await assembleWithRepair(
    ctx,
    article({ draft_md: CLEAN_DRAFT }),
    [],
    new UsageTracker(),
    noModelExpected,
  );
  assert.equal(result.rounds, 0);
});

test('an assembly failure quoting words the transient signatures know is still a verdict on the content', () => {
  const err = new AssemblyValidationError(
    [{ message: 'certainty language: "a lock" (lock) in "The match was aborted, so it is a lock."', rule: 'certainty language', field: 'body', repairable: true, hits: [] }],
    '',
  );
  assert.deepEqual(classifyFailure(err), { failureClass: 'content', signal: null });
});
