// Whether a page goes out without a person, from the approver's answers alone:
// what settles an issue the review raised, what an edit does to the page, and
// that anything the answer leaves unsaid holds the article.
import '../lib/testOffline.js';
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AssemblyValidationError, runAssembler } from '../agents/assembler.js';
import type { ApproverInput, ApproverReply } from '../agents/approver.js';
import { promptContextFromSeed } from '../agents/context.js';
import { ISSUE_PREFIX, MAX_CLAIM_ISSUES } from '../agents/seoReviewer.js';
import { ClaudeUsageHoldError } from '../llm/claudeUsage.js';
import { UnusableJsonError, UsageTracker } from '../llm/index.js';
import { withModelStub } from '../llm/modelStub.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { decideApproval, describeApproval, issuesToCarry } from './approval.js';
import type { ArticleRow, ContentBrief, ResearchDossier, SeoReview } from './types.js';

const ctx = promptContextFromSeed(peakoddsSeed, 'au');
const SCHEDULE_URL = 'https://www.pgatour.com/schedule';

const research = {
  summary: 'Three PGA Tour events move in 2027.',
  facts: [
    { fact: 'The 2027 season opens in Hawaii on 7 January.', sourceUrl: SCHEDULE_URL, tier: 'primary', date: '2026-12-01', publisher: 'PGA Tour' },
    { fact: 'The Tour Championship finishes on 29 August 2027.', sourceUrl: SCHEDULE_URL, tier: 'primary', date: '2026-12-01', publisher: 'PGA Tour' },
  ],
  products: [],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  keywords: { primary: 'pga tour schedule 2027', secondary: [] },
  competitorNotes: '',
  faqIdeas: [],
} as unknown as ResearchDossier;

const PRIZE = 'Prize money rises to $450 million.';
const BODY = `The PGA Tour schedule for 2027 moves three events.[1]

## What changes

The season opens in Hawaii on 7 January.[1] ${PRIZE}[1] It closes on 29 August.[1]

## What it means for betting

Earlier finals shift when futures markets open, so prices can move before the first event. A punter who waits
for the opening week has missed the longest prices, and the markets that matter most are the ones that settle in August.
Take the outright markets first, because a change of venue moves those before it moves any single round.`;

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

const claim = (text: string, kind = 'number') => `${ISSUE_PREFIX.claim}[${kind}] "${text}" - The dossier has no such figure.`;
const PRIZE_ISSUE = claim(PRIZE, 'price');
/** Names no words of the page, so nothing but a verdict settles it. */
const DEK_ISSUE = 'The dek promises a betting guide the body does not give.';

/** A review that still failed when the rounds ran out, with these issues left. */
const failed = (issues: string[], fields: Partial<SeoReview> = {}): SeoReview => ({
  score: 61,
  pass: false,
  forcedThrough: true,
  summary: '',
  issues: issues.map((issue) => ({ severity: 'high', issue, fix: '' })),
  claimAudit: { checked: 9, unsupported: issues.length },
  ...fields,
});

async function article(fields: Partial<ArticleRow> = {}): Promise<ArticleRow> {
  const row = {
    id: '0d1c7e52-6d0c-4f0f-9d8f-0b6a5f1f7a11',
    platform_id: 'peakodds',
    edition_id: 'au',
    title: brief.seoTitle,
    slug: brief.slug,
    category: 'Golf',
    post_type: 'article',
    stage: 'approve',
    status: 'running',
    research,
    outline: brief,
    draft_md: BODY,
    seo_review: failed([PRIZE_ISSUE]),
    approval: null,
    pub_date: null,
    frontmatter: null,
    hero_image_url: null,
    hero_alt: null,
    ...fields,
  } as ArticleRow;
  if (fields.frontmatter === undefined) {
    const assembled = await runAssembler(ctx, row, []);
    Object.assign(row, { draft_md: assembled.body, frontmatter: assembled.frontmatter });
  }
  return row;
}

type Verdict = ApproverReply['issues'][number];

const reply = (fields: Partial<ApproverReply> = {}): ApproverReply => ({
  issues: [],
  problems: [],
  edits: [],
  summary: 'Every fact on the page is in the research.',
  ...fields,
});
const verdict = (fields: Partial<Verdict> = {}): Verdict => ({ number: 1, verdict: 'removed', quotes: [], why: '', ...fields });
const cutPrize = { field: 'body' as const, original: `${PRIZE}[1]`, replacement: '' };

/** Decide with an approver that gives these answers in turn, the last one again when it is asked for more. */
async function decide(row: ArticleRow, ...answers: Array<ApproverReply | Error>) {
  const readings: ApproverInput[] = [];
  const result = await decideApproval(ctx, row, [], 'approver-model', new UsageTracker(), {
    read: async (_ctx, input) => {
      readings.push(input);
      const answer = answers[Math.min(readings.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  return { ...result, readings };
}

// ── What goes out ───────────────────────────────────────────────────────────

test('a page with nothing left to settle goes out as it stands, after one reading', async () => {
  const row = await article({ seo_review: { ...failed([]), pass: true, forcedThrough: undefined } });
  const { approval, edited, readings } = await decide(row, reply());
  assert.equal(approval.decision, 'approved');
  assert.deepEqual([approval.reasons, approval.edits, edited], [[], [], null]);
  assert.equal(readings.length, 1);
  assert.equal(describeApproval(approval), 'approved: Every fact on the page is in the research.');
});

test('a claim the research carries stands, in the words that carry it', async () => {
  const row = await article({ seo_review: failed([claim('It closes on 29 August', 'date')]) });
  const supported = verdict({ verdict: 'supported', quotes: ['The Tour Championship finishes on 29 August 2027.'] });
  assert.equal((await decide(row, reply({ issues: [supported] }))).approval.decision, 'approved');
});

test('a sum worked out on the page stands, on the words it comes from', async () => {
  const row = await article({ seo_review: failed([claim('three events', 'number')]) });
  const derived = verdict({ verdict: 'derived', quotes: ['The PGA Tour schedule for 2027 moves three events.'], why: 'Counted.' });
  assert.equal((await decide(row, reply({ issues: [derived] }))).approval.decision, 'approved');
});

test('an unsupported sentence is cut with its marker, and the page is read again before it goes out', async () => {
  const row = await article();
  const { approval, edited, readings } = await decide(
    row,
    reply({ issues: [verdict({ verdict: 'open', why: 'No prize money in the research.' })], edits: [cutPrize] }),
    reply({ issues: [verdict()] }),
  );
  assert.equal(approval.decision, 'approved');
  assert.deepEqual(approval.edits, [{ field: 'body', before: `${PRIZE}[1]`, after: '' }]);
  assert.equal(readings.length, 2);
  assert.ok(!readings[1].page.body.includes('450'), 'the second reading is of the page without it');
  assert.equal(edited?.article.draft_md, row.draft_md?.replace(` ${PRIZE}[1]`, ''), 'and nothing else moved');
  assert.equal(edited?.assembled.body, edited?.article.draft_md);
  assert.match(describeApproval(approval), /^approved after 1 edit: /);
});

test('a claim in the title or the dek is taken out there, and the page is assembled with the new one', async () => {
  const dek = 'Three events move and prize money hits $450 million, and the futures markets move with them.';
  const row = await article({ outline: { ...brief, dek } });
  const { approval, edited } = await decide(
    row,
    reply({
      issues: [verdict({ verdict: 'open', why: 'Not in the research.' })],
      edits: [cutPrize, { field: 'dek', original: ' and prize money hits $450 million', replacement: '' }],
    }),
    reply({ issues: [verdict()] }),
  );
  assert.equal(approval.decision, 'approved');
  assert.equal(edited?.article.outline?.dek, brief.dek);
  assert.equal(edited?.assembled.frontmatter.dek, brief.dek);
});

// ── What waits for a person ─────────────────────────────────────────────────

test('an issue left open, and a problem of its own finding, each hold the page and say why', async () => {
  const row = await article();
  const { approval, edited, readings } = await decide(
    row,
    reply({
      issues: [verdict({ verdict: 'open', why: 'No prize money in the research.' })],
      problems: [{ quote: 'closes on 29 August', why: 'The research has the Tour Championship finishing then, not the season.' }],
      summary: 'Two facts need a person.',
    }),
  );
  assert.deepEqual(approval.reasons, [
    `Not in the research: "${PRIZE}" - No prize money in the research.`,
    '"closes on 29 August" - The research has the Tour Championship finishing then, not the season.',
  ]);
  assert.equal(approval.decision, 'held');
  assert.equal(edited, null);
  assert.equal(readings.length, 1, 'the same page would get the same answer');
  assert.equal(describeApproval(approval), 'held for a person: Two facts need a person.');
});

test('a verdict that does not hold up is sent back once with what is wrong with it, and holds the page if it stays', async () => {
  const wrong: Array<[string, Verdict[], RegExp]> = [
    ['no verdict at all', [], /the approver gave no verdict on it/],
    ['removed, and still printed', [verdict()], /the page still says it/],
    ['supported, with no quote', [verdict({ verdict: 'supported' })], /no words from the research/],
    ['supported by words of its own', [verdict({ verdict: 'supported', quotes: ['The purse is $450 million.'] })], /words the research does not have/],
    [
      'supported by words without the figure',
      [verdict({ verdict: 'supported', quotes: ['Three PGA Tour events move in 2027.'] })],
      /the words quoted do not have 450/,
    ],
    ['worked out from nothing', [verdict({ verdict: 'derived' })], /nothing it is worked out from/],
    ['worked out from words that are not there', [verdict({ verdict: 'derived', quotes: ['$150 million a month'] })], /words that are not there/],
    ['cosmetic, on a fact', [verdict({ verdict: 'cosmetic' })], /it is about a fact/],
  ];
  for (const [name, issues, fault] of wrong) {
    const { approval, readings } = await decide(await article(), reply({ issues }));
    assert.equal(approval.decision, 'held', name);
    assert.match(approval.reasons.join('\n'), fault, name);
    assert.match(readings[1].notes.join('\n'), fault, name);
    // Its own summary says the page is fine, which is not why it waits.
    assert.equal(approval.summary, 'The approver found nothing wrong, but could not back that up on 1 point.', name);
  }
});

test('a fault put right on the next answer is no longer held against the page', async () => {
  const row = await article({ seo_review: failed([claim('It closes on 29 August', 'date')]) });
  const { approval } = await decide(
    row,
    reply({ issues: [verdict({ verdict: 'supported', quotes: ['The season ends on 29 August.'] })] }),
    reply({ issues: [verdict({ verdict: 'supported', quotes: ['finishes on 29 August 2027'] })] }),
  );
  assert.equal(approval.decision, 'approved');
});

test('a problem it found itself has to be settled too, not left unmentioned', async () => {
  const passed = { ...failed([]), pass: true };
  const problem = { quote: 'It closes on 29 August', why: 'The research has the Tour Championship finishing then.' };
  // Refused, so the page has not changed when it is read again.
  const refused = { field: 'body' as const, original: 'It closes on 29 August.', replacement: 'It closes on 30 August.' };
  const next = async (found: typeof problem, issues: Verdict[]) =>
    decide(await article({ seo_review: passed }), reply({ problems: [found], edits: [refused] }), reply({ issues }));

  const unmentioned = await next(problem, []);
  assert.deepEqual(unmentioned.readings[1].issues, [`Found on an earlier reading - "${problem.quote}" - ${problem.why}`]);
  assert.deepEqual(unmentioned.approval.reasons, [`"${problem.quote}" - the approver gave no verdict on it`]);

  const wrong: Array<[typeof problem, Verdict, RegExp]> = [
    [problem, verdict(), /the page still says it/],
    [{ ...problem, quote: 'closes in August' }, verdict(), /nothing has been cut since/],
    [problem, verdict({ verdict: 'cosmetic' }), /it is about a fact/],
  ];
  for (const [found, settled, reason] of wrong) {
    const { approval } = await next(found, [settled]);
    assert.equal(approval.decision, 'held');
    assert.match(approval.reasons.join('\n'), reason);
  }

  const supported = verdict({ verdict: 'supported', quotes: ['The Tour Championship finishes on 29 August 2027.'] });
  assert.equal((await next(problem, [supported])).approval.decision, 'approved');
});

test('a problem it found and cut is settled once the words are gone', async () => {
  const { approval } = await decide(
    await article({ seo_review: { ...failed([]), pass: true } }),
    reply({ problems: [{ quote: PRIZE, why: 'Not in the research.' }], edits: [cutPrize] }),
    reply({ issues: [verdict()] }),
  );
  assert.equal(approval.decision, 'approved');
  assert.equal(approval.edits.length, 1);
});

test('an edit that would swap one figure for another is refused, and the claim holds the page', async () => {
  const { approval, readings } = await decide(
    await article(),
    reply({
      issues: [verdict({ verdict: 'open', why: 'Not in the research.' })],
      edits: [{ field: 'body', original: PRIZE, replacement: 'Prize money rises to $400 million.' }],
    }),
  );
  assert.equal(approval.decision, 'held');
  assert.deepEqual(approval.edits, []);
  assert.match(readings[1].notes.join('\n'), /was refused: it adds a figure the original does not have/);
});

test('what it may cut is counted over every reading, against the page it was first given', async () => {
  const more = { field: 'body' as const, original: 'It closes on 29 August.[1]', replacement: '' };
  const open = [verdict({ verdict: 'open', why: 'Not in the research.' })];
  const { approval, readings } = await decide(
    await article(),
    reply({ issues: open, edits: [cutPrize] }),
    reply({ issues: open, edits: [more] }),
  );
  assert.equal(approval.decision, 'held');
  assert.deepEqual(approval.edits.map(({ before }) => before), [cutPrize.original], 'either cut alone is small enough');
  assert.match(readings[2].notes.join('\n'), /It closes on 29 August.*was refused: /);
});

test('the approver is asked three times at most', async () => {
  const { approval, readings } = await decide(await article(), reply());
  assert.equal(readings.length, 3);
  assert.equal(approval.decision, 'held');
});

test('what the last reading asks to cut is cut, and the page goes out when that was all it found', async () => {
  const { approval, edited, readings } = await decide(
    await article(),
    reply(),
    reply(),
    reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] }),
  );
  assert.equal(readings.length, 3);
  assert.equal(approval.decision, 'approved');
  assert.deepEqual(approval.reasons, []);
  assert.deepEqual(approval.edits.map(({ before }) => before), [cutPrize.original]);
  assert.doesNotMatch(edited?.article.draft_md ?? PRIZE, /450 million/);
  assert.equal(describeApproval(approval), 'approved after 1 edit: The last reading found 1 more thing to take out, and all of it was cut.');
});

test('what the last cuts leave standing holds the page, and is all a person is told about', async () => {
  const lastReading = async (problems: ApproverReply['problems'], dek: Verdict['verdict']) => {
    const last = reply({
      issues: [verdict({ verdict: 'open', why: 'Not in the research.' }), verdict({ number: 2, verdict: dek, why: 'It still does.' })],
      problems,
      edits: [cutPrize],
    });
    const { approval } = await decide(await article({ seo_review: failed([PRIZE_ISSUE, DEK_ISSUE]) }), reply(), reply(), last);
    assert.deepEqual(approval.edits.map(({ before }) => before), [cutPrize.original], 'the cut it could make is made');
    return approval;
  };

  // Nothing left but the cut claim, for comparison.
  assert.equal((await lastReading([], 'cosmetic')).decision, 'approved');

  const uncut = await lastReading([{ quote: 'It closes on 29 August.', why: 'The season runs on to November.' }], 'cosmetic');
  assert.equal(uncut.decision, 'held');
  assert.deepEqual(uncut.reasons, ['"It closes on 29 August." - The season runs on to November.']);

  // An issue that names no words cannot be seen to be gone, nor can words that were never there.
  assert.deepEqual((await lastReading([], 'open')).reasons, [`${DEK_ISSUE} - It still does.`]);
  assert.equal((await lastReading([{ quote: 'A line nobody wrote.', why: 'Not in the research.' }], 'cosmetic')).decision, 'held');
});

test('a last cut that is refused holds the page, even when another one changed the same words', async () => {
  const place = { field: 'body' as const, original: 'opens in Hawaii', replacement: 'opens' };
  const day = { field: 'body' as const, original: 'on 7 January', replacement: 'on 6 January' };
  const lastReading = async (edits: ApproverReply['edits']) => {
    const last = reply({
      issues: [verdict({ verdict: 'cosmetic' })],
      problems: [
        { quote: 'The season opens in Hawaii on 7 January.', why: 'It opens a day earlier.' },
        { quote: 'in Hawaii', why: 'The research does not say where.' },
      ],
      edits,
    });
    return (await decide(await article({ seo_review: failed([DEK_ISSUE]) }), reply(), reply(), last)).approval;
  };

  const refused = await lastReading([place, day]);
  assert.equal(refused.decision, 'held');
  assert.deepEqual(refused.edits.map(({ before }) => before), [place.original]);
  assert.match(refused.reasons.join('\n'), /^The edit of "on 7 January" was refused: it adds a figure/);
  assert.match(refused.summary, /^1 point left after the last cuts\. The edit of /);
  // With the day taken out instead of swapped, nothing is left to hold it for.
  assert.equal((await lastReading([place, { ...day, replacement: '' }])).decision, 'approved');
});

test('an edit that breaks the assembled page holds it, with what broke', async () => {
  const row = await article();
  const { approval, edited } = await decideApproval(ctx, row, [], 'approver-model', new UsageTracker(), {
    read: async () => reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] }),
    assemble: async () => {
      throw new AssemblyValidationError(
        [{ message: 'the title is too long', rule: 'contract', field: 'title', repairable: false, hits: [] }],
        '',
      );
    },
  });
  assert.equal(approval.decision, 'held');
  assert.match(approval.summary, / Cutting it breaks the page: the title is too long\.$/);
  assert.equal(approval.reasons.length, 1);
  assert.deepEqual([approval.edits, edited], [[], null], 'the page stays as it was');
});

test('an answer that cannot be used holds the page; a usage limit and an engine fault are for the runner', async () => {
  const unusable = await decide(await article(), new UnusableJsonError('shape', 2, new Error('no "issues"')));
  assert.equal(unusable.approval.decision, 'held');
  assert.equal(unusable.approval.summary, 'The approver gave no answer that could be used.');

  const row = await article();
  await assert.rejects(decide(row, new ClaudeUsageHoldError(new Date(), null)), { name: 'ClaudeUsageHoldError' });
  await assert.rejects(decide(row, new Error('socket hang up')), /socket hang up/);
  const assembling = decideApproval(ctx, row, [], 'approver-model', new UsageTracker(), {
    read: async () => reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] }),
    assemble: async () => {
      throw new Error('connection terminated');
    },
  });
  await assert.rejects(assembling, /connection terminated/, 'not a fault in the page');
});

test('a review that no cutting could answer holds the page without a reading', async () => {
  const beyond: Array<[Partial<SeoReview>, RegExp]> = [
    [
      { competitorDelta: { comparedWith: [], additions: ['a table'], duplicated: [], verdict: 'adds-nothing', notes: '' } },
      /do not already say/,
    ],
    [
      { competitorDelta: { comparedWith: [], additions: [], duplicated: [], verdict: 'adds-marginally', notes: '' } },
      /do not already say/,
    ],
    [
      { positionCheck: { takesStance: false, stance: '', recommendsEverythingEqually: false, picks: [], notes: '' } },
      /takes no position/,
    ],
    [{ claimAudit: { checked: 0, unsupported: 0 } }, /no fact in it that could be checked/],
    [{ claimAudit: { checked: 40, unsupported: MAX_CLAIM_ISSUES + 1 } }, /13 facts the research does not support/],
  ];
  for (const [fields, reason] of beyond) {
    const { approval, readings } = await decide(await article({ seo_review: failed([], fields) }), reply());
    assert.equal(approval.decision, 'held');
    assert.match(approval.summary, reason);
    assert.equal(readings.length, 0);
    // The same finding on a review that passed is not a reason to hold.
    const passed = await decide(await article({ seo_review: { ...failed([], fields), pass: true } }), reply());
    assert.equal(passed.approval.decision, 'approved');
  }
});

test('a live page, and one that has been held before, are read and never changed', async () => {
  const held = { decision: 'held' as const, summary: '', reasons: ['A person has this.'], edits: [], decidedAt: '2026-12-20T00:00:00Z' };
  for (const fields of [{ pub_date: new Date() }, { approval: held }] as unknown as Array<Partial<ArticleRow>>) {
    const { approval, edited, readings } = await decide(
      await article(fields),
      reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] }),
    );
    assert.equal(readings[0].mayEdit, false);
    assert.equal(approval.decision, 'held');
    assert.deepEqual([approval.edits, edited], [[], null]);
  }
});

// ── What it is asked ────────────────────────────────────────────────────────

test('it settles what this review and earlier ones left, and is not asked about style', async () => {
  const row = await article({
    seo_review: failed([PRIZE_ISSUE, `${ISSUE_PREFIX.scan}three dashes`, `${ISSUE_PREFIX.keyword}not in the first line`], {
      earlierIssues: [
        { severity: 'high', issue: 'The dek promises a price the body never gives.', fix: '' },
        { severity: 'high', issue: PRIZE_ISSUE, fix: '' },
      ],
    }),
  });
  const { readings } = await decide(row, reply());
  assert.deepEqual(readings[0].issues, [PRIZE_ISSUE, 'The dek promises a price the body never gives.']);
});

test('a review leaves its high issues, and the ones it was left, for the next', () => {
  const review = failed([PRIZE_ISSUE, `${ISSUE_PREFIX.scan}three dashes`], {
    earlierIssues: [{ severity: 'high', issue: 'The dek promises a price the body never gives.', fix: '' }],
  });
  review.issues.push({ severity: 'medium', issue: 'The opening runs long.', fix: '' });
  assert.deepEqual(
    issuesToCarry(review).map(({ issue }) => issue),
    [PRIZE_ISSUE, 'The dek promises a price the body never gives.'],
  );
  assert.deepEqual(issuesToCarry(null), []);
});

test('the model is shown the page as it would be printed, beside the research', async () => {
  const row = await article();
  let prompt = '';
  await withModelStub(
    async (call) => {
      prompt = call.prompt;
      return JSON.stringify({ issues: [{ number: 1, verdict: 'open' }], problems: [], edits: [], summary: 'Held.' });
    },
    () => decideApproval(ctx, row, [], 'gemini-2.5-flash', new UsageTracker()),
  );
  assert.ok(prompt.includes(`1. ${PRIZE_ISSUE}`));
  assert.ok(prompt.includes(`Title: ${brief.seoTitle}\nDek: ${brief.dek}\n`));
  assert.ok(prompt.includes(`[1] PGA Tour, 2026-12-01: ${SCHEDULE_URL}`), 'the sources its markers number');
  assert.ok(prompt.includes(PRIZE));
  assert.ok(prompt.includes('The Tour Championship finishes on 29 August 2027.'));
  const footer = ctx.edition.complianceFooter.trim();
  assert.ok(row.draft_md?.includes(footer) && !prompt.includes(footer), "the site's fixed footer is not its to judge");
});
