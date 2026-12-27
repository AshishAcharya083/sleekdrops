// Whether a page goes out without a person, from the approver's answers alone:
// what settles an issue the review raised, what an edit does to the page, and
// that anything the answer leaves unsaid holds the article.
import '../lib/testOffline.js';
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AssemblyValidationError, runAssembler } from '../agents/assembler.js';
import type { ApproverInput, ApproverReply, ClosingInput, ClosingReply } from '../agents/approver.js';
import { promptContextFromSeed } from '../agents/context.js';
import { ISSUE_PREFIX, MAX_CLAIM_ISSUES } from '../agents/seoReviewer.js';
import { EDIT_REFUSED } from '../content/cuts.js';
import { FoundFactLedger, sourceKey, withFoundFacts } from '../content/foundFacts.js';
import { graphicBlockMarkdown, graphicBlocks } from '../content/graphics.js';
import { COPIED_PASSAGE_RULES } from '../content/slop.js';
import { ClaudeUsageHoldError } from '../llm/claudeUsage.js';
import { UnusableJsonError, UsageTracker } from '../llm/index.js';
import { withModelStub } from '../llm/modelStub.js';
import { recordingLogger } from '../lib/recordingLogger.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import {
  approvalEditCounts,
  CHANGE_NAMED_MESSAGE,
  CUT_NAMED_MESSAGE,
  decideApproval,
  describeApproval,
  EDIT_REFUSED_MESSAGE,
  EDITS_BREAK_PAGE_MESSAGE,
} from './approval.js';
import { issuesToCarry } from './approvalIssues.js';
import type { ArticleRow, ContentBrief, ProductOffer, ResearchDossier, SeoReview, TopicRow } from './types.js';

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
const BODY = `The PGA Tour schedule for 2027 moves three events.

## What changes

The season opens in Hawaii on 7 January. ${PRIZE} It closes on 29 August.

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

/** A review that failed with nothing left of its own but what an earlier one raised. */
const leftEarlier = (...issues: string[]): SeoReview => failed([], { earlierIssues: failed(issues).issues });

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
    published_at: null,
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

/** An answer that says the page can go out, unless it lists something that keeps it from going out. */
const reply = ({ issues = [], problems = [], edits = [], ...fields }: Partial<ApproverReply> = {}): ApproverReply => {
  const canGoOut = problems.length + edits.length === 0 && issues.every(({ verdict }) => verdict !== 'open');
  return { issues, problems, edits, canGoOut, summary: canGoOut ? 'Every fact on the page is in the research.' : '', ...fields };
};
const verdict = (fields: Partial<Verdict> = {}): Verdict => ({ number: 1, verdict: 'removed', quotes: [], why: '', ...fields });
const cutPrize = { field: 'body' as const, original: PRIZE, replacement: '' };

/**
 * Decide with an approver that gives these answers in turn, the last one again
 * when it is asked for more, and a closing check that answers like this.
 */
async function decideThen(
  row: ArticleRow,
  answers: Array<ApproverReply | Error>,
  closing: (input: ClosingInput) => ClosingReply,
) {
  const readings: ApproverInput[] = [];
  const closings: ClosingInput[] = [];
  const { log, lines } = recordingLogger();
  const result = await decideApproval(ctx, row, null, [], 'approver-model', new UsageTracker(), {
    log,
    read: async (_ctx, input) => {
      readings.push(input);
      const answer = answers[Math.min(readings.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    close: async (_ctx, input) => {
      closings.push(input);
      return closing(input);
    },
  });
  return { ...result, readings, closings, lines };
}

/** The same, where the page is settled without a closing check. */
const decide = (row: ArticleRow, ...answers: Array<ApproverReply | Error>) =>
  decideThen(row, answers, () => assert.fail('no closing check was due'));

/** A closing check that clears every line it is given, but for these. */
const clears =
  (...not: Array<{ number: number; why: string }>) =>
  ({ points, changes }: ClosingInput): ClosingReply => ({
    checks: [...points, ...changes].map((_, index) => {
      const refused = not.find(({ number }) => number === index + 1);
      return { number: index + 1, ok: !refused, why: refused?.why ?? '' };
    }),
  });

/** A page with one more paragraph, and a review that passed it with these issues left. */
const pageWith = (paragraph: string, issues: string[] = []): Promise<ArticleRow> =>
  article({ draft_md: `${BODY}\n\n${paragraph}`, seo_review: { ...failed(issues), pass: true } });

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
  const supported = verdict({ verdict: 'supported', quotes: ['The Tour Championship finishes on 29 August 2027.', ' '] });
  // The number in a citation marker is not a figure the research has to have.
  for (const said of ['It closes on 29 August', 'It closes on 29 August.[1]']) {
    const row = await article({ seo_review: failed([claim(said, 'date')]) });
    const { approval, closings } = await decideThen(row, [reply({ issues: [supported] })], clears());
    assert.equal(approval.decision, 'approved', said);
    assert.deepEqual(closings.map(({ points, changes }) => [points, changes]), [[[claim(said, 'date')], []]]);
  }

  // Copied from the research as it is shown, with the names of its fields.
  const shown = verdict({ verdict: 'supported', quotes: ['"fact": "The Tour Championship finishes on 29 August 2027.",\n "sourceUrl"'] });
  const row = await article({ seo_review: failed([claim('It closes on 29 August', 'date')]) });
  assert.equal((await decideThen(row, [reply({ issues: [shown] })], clears())).approval.decision, 'approved');
});

test('a fact the writer found and added to the research settles a claim like any fact research gathered', async () => {
  const PURSES_URL = 'https://www.pgatour.com/news/2027-purses';
  const found = 'Prize money rises to $450 million across the 2027 season.';
  const settled = reply({ issues: [verdict({ verdict: 'supported', quotes: [found] })] });
  const notYet = await decideThen(await article(), [settled], clears());
  assert.notEqual(notYet.approval.decision, 'approved', 'not before the writer recorded it');

  const ledger = new FoundFactLedger(research, ctx.platform, 'write');
  const pagesRead = new Set([sourceKey(PURSES_URL) ?? '']);
  ledger.record({ fact: found, sourceUrl: PURSES_URL, publisher: 'PGA Tour', date: '2026-12', tier: 'primary' }, pagesRead);
  const row = await article({ research: withFoundFacts(research, ledger.outcome().facts) });

  const { approval } = await decideThen(row, [settled], clears());
  assert.equal(approval.decision, 'approved');
});

test('words of the research that can be about something else do not settle a claim on their own', async () => {
  const said = 'The Panthers are $1.85 to win.';
  const facts = ['The Broncos are $1.85 to win.', 'The Panthers are $2.05 to win.'].map((fact) => ({ ...research.facts[0], fact }));
  const row = { ...(await pageWith(said, [claim(said, 'price')])), research: { ...research, facts } };
  const why = "That price is the Broncos'.";
  for (const settled of [
    verdict({ verdict: 'supported', quotes: [facts[0].fact] }),
    verdict({ verdict: 'supported', quotes: facts.map(({ fact }) => fact) }),
    verdict({ verdict: 'derived', quotes: [facts[1].fact], why: 'It follows.' }),
  ]) {
    const { approval, readings } = await decideThen(row, [reply({ issues: [settled] })], clears({ number: 1, why }));
    assert.deepEqual([approval.decision, approval.reasons], ['held', [`Not in the research: "${said}" - ${why}`]]);
    assert.match(readings[1].notes.join(), /^Called settled, and a second look at the page said it was not: /);
  }
});

test('what the page works out stands on the words it comes from, and an assumption on the words that call it one', async () => {
  const counted = verdict({ verdict: 'derived', quotes: ['Three PGA Tour events move in 2027.'], why: 'The research counts them.' });
  const sum = await article({ seo_review: failed([claim('three events')]) });
  assert.equal((await decideThen(sum, [reply({ issues: [counted] })], clears())).approval.decision, 'approved');

  const supposed = await pageWith('Suppose the favourite wins 40% of these events. That is an example, not a forecast.', [
    claim('the favourite wins 40% of these events'),
  ]);
  const assumed = verdict({ verdict: 'derived', quotes: ['That is an example, not a forecast.'], why: 'The page says so itself.' });
  assert.equal((await decideThen(supposed, [reply({ issues: [assumed] })], clears())).approval.decision, 'approved');
});

test('an unsupported sentence is cut with its marker, and the page is read again before it goes out', async () => {
  const row = await article();
  const { approval, edited, readings } = await decideThen(
    row,
    [
      reply({ issues: [verdict({ verdict: 'open', why: 'No prize money in the research.' })], edits: [cutPrize] }),
      reply({ issues: [verdict()] }),
    ],
    clears(),
  );
  assert.equal(approval.decision, 'approved');
  assert.deepEqual(approval.edits, [{ field: 'body', before: PRIZE, after: '' }]);
  assert.equal(readings.length, 2);
  assert.ok(!readings[1].page.body.includes('450'), 'the second reading is of the page without it');
  assert.equal(edited?.article.draft_md, row.draft_md?.replace(` ${PRIZE}`, ''), 'and nothing else moved');
  assert.equal(edited?.assembled.body, edited?.article.draft_md);
  assert.match(describeApproval(approval), /^approved after 1 edit: /);
});

test('a claim in the title or the dek is taken out there, and the page is assembled with the new one', async () => {
  const dek = 'Three events move and prize money hits $450 million, and the futures markets move with them.';
  const row = await article({ outline: { ...brief, dek } });
  const { approval, edited } = await decideThen(
    row,
    [
      reply({
        issues: [verdict({ verdict: 'open', why: 'Not in the research.' })],
        edits: [cutPrize, { field: 'dek', original: ' and prize money hits $450 million', replacement: '' }],
      }),
      reply({ issues: [verdict()] }),
    ],
    clears(),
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
  const supported = (...quotes: string[]) => verdict({ verdict: 'supported', quotes });
  const derived = (why: string, ...quotes: string[]) => verdict({ verdict: 'derived', quotes, why });
  const wrong: Array<[string, Verdict[], RegExp]> = [
    ['no verdict at all', [], /the approver gave no verdict on it/],
    ['removed, and still printed', [verdict()], /the page still says it/],
    ['supported, with no quote', [supported()], /no words from the research/],
    ['supported by words of its own', [supported('The purse is $450 million.')], /words the research does not have/],
    ['supported by words without the figure', [supported('Three PGA Tour events move in 2027.')], /the words quoted do not have 450/],
    ['supported by half a word', [supported('hree PGA Tour events move')], /words the research does not have/],
    ['supported by next to nothing', [supported('in Hawaii')], /words too few to show it/],
    ['worked out from nothing', [derived('Added up.')], /nothing it is worked out from/],
    ['worked out from words that are not there', [derived('Added up.', '$150 million a month')], /words that are not there/],
    ['worked out from the claim itself', [derived('It says so.', PRIZE, 'the')], /without the working or what it starts from/],
    ['worked out without the working', [derived(' ', 'Three PGA Tour events move in 2027.')], /without the working or what it starts from/],
    ['cosmetic, on a fact', [verdict({ verdict: 'cosmetic', why: 'Nobody minds.' })], /it is about a fact/],
    ['two verdicts, one of them wrong', [supported('Three PGA Tour events move in 2027.'), verdict()], /do not have 450/],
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

test('an issue called open stays open, whatever else the answer says about it', async () => {
  const row = await article({ seo_review: failed([claim('It closes on 29 August', 'date')]) });
  const supported = verdict({ verdict: 'supported', quotes: ['The Tour Championship finishes on 29 August 2027.'] });
  const open = verdict({ verdict: 'open', why: 'The season runs on.' });
  for (const issues of [[open, supported], [supported, open]]) {
    assert.equal((await decide(row, reply({ issues }))).approval.decision, 'held');
  }
});

test('every verdict given on an issue has to hold up', async () => {
  const row = await article({ seo_review: failed([claim('It closes on 29 August', 'date')]) });
  const supported = verdict({ verdict: 'supported', quotes: ['The Tour Championship finishes on 29 August 2027.'] });
  const { approval } = await decide(row, reply({ issues: [supported, verdict()] }));
  assert.equal(approval.decision, 'held');
  assert.match(approval.reasons[0], /the page still says it/);

  const unsure = verdict({ verdict: 'open', why: 'The research has two dates.' });
  assert.match((await decide(row, reply({ issues: [supported, unsure] }))).approval.reasons[0], /two dates/);
});

test('a page goes out only on an answer that says it can, whatever else the answer lists', async () => {
  const row = await article({ seo_review: { ...failed([]), pass: true } });
  const summary = 'The match this page previews has been played.';
  const { approval, readings } = await decide(row, reply({ canGoOut: false, summary }));
  assert.deepEqual([approval.decision, approval.summary], ['held', summary]);
  assert.match(readings[1].notes[0], /it says the page cannot go out, and lists nothing/);
  assert.equal((await decide(row, reply({ canGoOut: false, summary }), reply())).approval.decision, 'approved');
});

test('an answer that is out of step with the issues it was given is not relied on', async () => {
  const row = await article({ seo_review: { ...failed([]), pass: true } });
  const { approval, readings } = await decide(row, reply({ issues: [verdict({ verdict: 'cosmetic', why: 'Style.' })] }));
  assert.equal(approval.decision, 'held');
  assert.match(approval.reasons[0], /it answers issue 1, and there is none/);
  assert.match(readings[1].notes[0], /it answers issue 1, and there is none/);
});

test('what the reviewer found itself is never settled by the research, which may be older than what it saw', async () => {
  const LIVE = 'The schedule page now says the season closes on 5 September.';
  const row = await article({ seo_review: failed([LIVE]) });
  const [saw] = row.seo_review!.issues;
  saw.fix = 'Change the closing date to 5 September.';
  const quotes = ['The Tour Championship finishes on 29 August 2027.'];
  for (const settled of [
    verdict({ verdict: 'supported', quotes }),
    verdict({ verdict: 'derived', quotes, why: 'The research has it.' }),
    verdict({ verdict: 'cosmetic' }),
  ]) {
    const { approval, readings } = await decide(row, reply({ issues: [settled] }));
    assert.equal(approval.decision, 'held', settled.verdict);
    assert.deepEqual(readings[0].issues, [`[serious] ${LIVE} Suggested fix: ${saw.fix}`]);
  }
  // What it called less than serious, it did not check: the research can answer that.
  saw.severity = 'medium';
  assert.equal((await decide(row, reply({ issues: [verdict({ verdict: 'supported', quotes })] }))).approval.decision, 'approved');
  saw.severity = 'high';
});

test('what the reviewer called serious is not settled while the page still has the words it quotes', async () => {
  const quoted = 'It closes on 29 August';
  const decision = async (issue: string, ...answers: ApproverReply[]) =>
    (await decide(await article({ seo_review: failed([issue]) }), ...answers)).approval;
  const wrong = { removed: verdict(), cosmetic: verdict({ verdict: 'cosmetic', why: 'It is a small thing.' }) };
  const cutElsewhere = reply({ issues: [verdict({ verdict: 'open', why: 'Out of date.' })], edits: [cutPrize] });
  for (const issue of [
    `The page says "${quoted}", and the live schedule has 5 September.`,
    `The page says “${quoted}.”, and the live schedule has 5 September.`,
    `The page says '${quoted}', and the tour's own schedule has 5 September.`,
  ]) {
    for (const [name, settled] of Object.entries(wrong)) {
      const { reasons } = await decision(issue, cutElsewhere, reply({ issues: [settled] }));
      assert.match(reasons.join(), new RegExp(`called ${name}, but .*the page still says "${quoted}`), issue);
    }
    const cutThere = { field: 'body' as const, original: ` ${quoted}.`, replacement: '' };
    const { approval, closings } = await decideThen(
      await article({ seo_review: failed([issue]) }),
      [{ ...cutElsewhere, edits: [cutThere] }, reply({ issues: [wrong.removed] })],
      clears(),
    );
    assert.equal(approval.decision, 'approved');
    assert.deepEqual(closings.map(({ points }) => points), [[issue]], 'cut there, it can stand elsewhere in other words');
  }

  const cosmetic = reply({ issues: [wrong.cosmetic] });
  for (const short of ['29 August', '$450 million']) {
    const { reasons } = await decision(`The page has "${short}", and the live schedule does not.`, cosmetic);
    assert.match(reasons.join(), /called cosmetic, but .*the page still says "/, short);
  }
  // Nothing to look for here: a date the page does not have, words any page could have, and none in quote marks.
  for (const said of [
    'The page has "31 August", and the live schedule does not.',
    'The words "in Hawaii" read as an afterthought.',
    'The page gives 29 August as the day the season closes, and the live schedule has 5 September.',
  ]) {
    const row = await article({ seo_review: failed([said]) });
    const { approval, closings } = await decideThen(row, [cosmetic], clears());
    assert.equal(approval.decision, 'approved', said);
    assert.deepEqual(closings.map(({ points }) => points), [[said]], 'so the closing check looks');
  }
  for (const [said, original, replacement, left] of [['The season opens in Hawaii on 7 January', ' on 7 January', '', 'the season opens in']]) {
    const trimmed = { ...cutElsewhere, edits: [{ field: 'body' as const, original, replacement }] };
    const { reasons } = await decision(`It says "${said}", and it opens in Florida.`, trimmed, cosmetic);
    assert.match(reasons.join(), new RegExp(`called cosmetic, but .*the page still says "${left}`));
  }
  // The words that are left here could be from any sentence.
  const most = { ...cutElsewhere, edits: [{ field: 'body' as const, original: ' in Hawaii on 7', replacement: '' }] };
  const row = await article({ seo_review: failed(['It says "The season opens in Hawaii on 7 January", and it opens in Florida.']) });
  assert.equal((await decideThen(row, [most, cosmetic], clears())).approval.decision, 'approved');
});

test('a serious point whose words cannot be looked up is put to the closing check, in full', async () => {
  const LIVE = `The closing date is out of date. ${'The live schedule page has another one. '.repeat(8)}`.trim();
  const row = await article({ seo_review: failed([LIVE]) });
  const answers = [
    reply({
      issues: [verdict({ verdict: 'open', why: 'The live page has another date.' })],
      edits: [{ field: 'body', original: ' It closes on 29 August.', replacement: '' }],
    }),
    reply({ issues: [verdict()] }),
  ];
  const cleared = await decideThen(row, answers, clears());
  assert.equal(cleared.approval.decision, 'approved');
  assert.equal(cleared.approval.summary, 'Every fact on the page is in the research.');
  assert.deepEqual(cleared.closings.map(({ points, changes }) => [points, changes]), [[[LIVE], []]]);

  const refused = await decideThen(row, answers, clears({ number: 1, why: 'The takeaways still have the date.' }));
  assert.equal(refused.approval.decision, 'held');
  assert.match(refused.readings[2].notes.join(), /a second look at the page said it was not: .*The takeaways still have the date\.$/);
  assert.match(refused.approval.reasons.join(), /^The closing date is out of date\..*… - The takeaways still have the date\.$/);

  const unusable = await decideThen(row, answers, () => {
    throw new UnusableJsonError('shape', 2, new Error('no "checks"'));
  });
  assert.equal(unusable.approval.decision, 'held');
  assert.equal(unusable.approval.summary, 'The approver gave no answer that could be used.');
});

test('what the closing check refuses stays refused until the page changes', async () => {
  const settled = reply({ issues: [verdict({ verdict: 'supported', quotes: ['The Tour Championship finishes on 29 August 2027.'] })] });
  const said = 'It closes on 29 August';
  // It would clear the same page the next time it is asked.
  const once = (asked = 0) => (input: ClosingInput): ClosingReply =>
    asked++ === 0 ? clears({ number: 1, why: 'The tour does, not the season.' })(input) : clears()(input);
  const row = await article({ seo_review: failed([claim(said, 'date')]) });

  const insists = await decideThen(row, [settled], once());
  assert.deepEqual([insists.readings.length, insists.closings.length], [2, 1]);
  assert.equal(insists.approval.decision, 'held');
  assert.deepEqual(insists.approval.reasons, [`Not in the research: "${said}" - The tour does, not the season.`]);
  const agrees = reply({ issues: [verdict({ verdict: 'open', why: 'It is the tour.' })] });
  const gives = await decideThen(row, [settled, agrees], once());
  assert.deepEqual([gives.approval.decision, gives.readings.length], ['held', 2], 'with no edit there is nothing more to read');
  const last = await decideThen(row, [reply(), reply(), settled], once());
  assert.deepEqual([last.approval.decision, last.readings.length], ['held', 3], 'and there is no fourth reading to ask');
  const same = { field: 'body' as const, original: said, replacement: said };
  const idle = await decideThen(row, [settled, reply({ issues: settled.issues, edits: [same] }), settled], once());
  assert.deepEqual([idle.approval.decision, idle.closings.length, idle.approval.edits], ['held', 1, []], 'an edit that changes nothing');
  assert.match(idle.readings[2].notes.join('\n'), /was refused: it changes nothing\.\nCalled settled, and a second look/);

  const cut = reply({ edits: [cutPrize] });
  const later = await decideThen(row, [{ ...cut, issues: settled.issues }, settled], once());
  assert.deepEqual([later.approval.decision, later.closings.length], ['held', 1], 'a page changed before it was asked is the page it refused');

  const shorter = { field: 'body' as const, original: `${said}.`, replacement: 'It closes in August.' };
  const open = reply({ issues: [verdict({ verdict: 'open', why: 'The tour does.' })], edits: [shorter] });
  const cuts = await decideThen(row, [settled, open, reply({ issues: [verdict()] })], once());
  assert.deepEqual([cuts.approval.decision, cuts.closings.length], ['approved', 2]);
});

test('once the page has changed, the closing check is asked again about all it refused', async () => {
  const notes = [`"${PRIZE}" gives no source.`, 'The page gives a pick, and the piece says "It closes on 29 August" with nothing against it.'];
  const row = await article({
    seo_review: { ...failed([]), pass: true, earlierIssues: notes.map((issue) => ({ severity: 'medium' as const, issue, fix: '' })) },
  });
  const both = (second: Partial<Verdict> = {}) => [verdict(), verdict({ number: 2, ...second })];
  const why = 'The pick still stands alone.';
  const small = { verdict: 'cosmetic' as const, why: 'Nobody is misled.' };
  const answers = [reply({ issues: both() }), reply({ issues: both(small), edits: [cutPrize] }), reply({ issues: both(small) })];
  const { approval, readings, closings } = await decideThen(row, answers, clears({ number: 2, why }));

  assert.deepEqual(closings.map(({ points }) => points.length), [2, 1]);
  assert.deepEqual(closings[1].points, [notes[1]]);
  assert.match(readings[2].notes.join('\n'), /^Not settled before your last edits, .*The pick still stands alone\.$/);
  assert.equal(approval.decision, 'approved');
});

/** Whether a claim that is called removed is still found on a page with these fields. An earlier review raised it, so nothing has to be cut for it to go. */
async function stillPrinted(said: string, fields: Partial<ArticleRow>): Promise<boolean> {
  const row = await article({ frontmatter: {}, ...fields, seo_review: leftEarlier(claim(said)) });
  const { approval } = await decideThen(row, [reply({ issues: [verdict()] })], clears());
  if (approval.decision === 'held') assert.match(approval.reasons.join(), /called removed, but the page still says /);
  return approval.decision === 'held';
}

test('words still printed are found through the markup around them, and never inside other words', async () => {
  for (const [paragraph, said] of [
    ['The purse is **$9 million**[1] this year.', 'The purse is $9 million this year'],
    ['The purse is **$9 million**, the most yet.', 'The purse is $9 million, the most yet'],
    ['The [first event](https://www.pgatour.com/first) pays *$9 million*.', 'The first event pays $9 million'],
    ['The purse is $9 million, and the season is long.', 'The purse is $9 million ... the season is long'],
    ['The purse is $9 million.[1] It grows.', 'The purse is $9 million.[1]'],
    ['The tour’s purse – the biggest yet – grows.', "The tour's purse - the biggest yet - grows"],
    ['The course covers 60 km² of dunes.', 'The course covers 60 km2 of dunes'],
    ['| Day pass \\| at the gate | $9 |', 'Day pass at the gate $9'],
    ['As it starts in July, book early.', 'It starts in July.'],
    ['It starts on 17 July, not on 7 July.', '7 July'],
  ]) {
    assert.equal(await stillPrinted(said, { draft_md: paragraph }), true, said);
  }
  for (const [paragraph, said] of [
    ['It starts on 17 July.', '7 July'],
    ['A ticket is $24.95.', '$24'],
    ['The purse is $9 million, and the season is long.', 'The purse is $9 million ... the season is short'],
    // What is left of it says nothing.
    ['A day pass is $9 at the gate.', 'A day pass is $12 / at the gate'],
  ]) {
    assert.equal(await stillPrinted(said, { draft_md: paragraph }), false, said);
  }
});

test('words are looked for in everything the page prints', async () => {
  const said = 'Four events move to September';
  const fact = { subject: '2027 schedule', metric: 'Events that move', tier: 'manufacturer', value: said, attribution: 'PGA Tour' };
  const places: Record<string, Partial<ArticleRow>> = {
    title: { outline: { ...brief, seoTitle: said } },
    dek: { outline: { ...brief, dek: said } },
    tags: { outline: { ...brief, tags: ['golf', said] } },
    'the picture': { hero_image_url: 'https://images.example/a.jpg', hero_alt: said },
    'the facts beside the body': { frontmatter: { claims: [fact] } },
  };
  for (const [place, fields] of Object.entries(places)) {
    assert.equal(await stillPrinted(said, fields), true, place);
  }
  assert.equal(await stillPrinted(said, {}), false);
});

test('a claim is found on the page behind what the audit wrote around it', async () => {
  const row = async (said: string) =>
    pageWith(`A ticket costs $9 at the gate. Prices move.\n\n| Ticket | Price |\n| --- | --- |\n| Day pass | $9 at the gate |`, [
      claim(said),
    ]);
  const answers = [
    reply({ issues: [verdict({ verdict: 'open' })], edits: [{ field: 'body', original: ' Prices move.', replacement: '' }] }),
    reply({ issues: [verdict()] }),
  ];
  for (const [said, found] of [
    ['A ticket costs $9 at the gate (FAQ)', 'A ticket costs $9 at the gate'],
    ["'A ticket costs $9 at the gate'", 'A ticket costs $9 at the gate'],
    ['Table row: Day pass $9 at the gate', 'Day pass $9 at the gate'],
    ['A ticket costs $9 at the gate / A day pass is $9', 'A ticket costs $9 at the gate'],
    ["the gate price, given as 'A ticket costs $9 at the gate'", 'A ticket costs $9 at the gate'],
  ]) {
    const { approval, closings } = await decideThen(await row(said), answers, clears());
    assert.match(approval.reasons.join(), /called removed, but the page still says "/, said);
    assert.ok(approval.reasons.join().includes(found), said);
    assert.equal(closings.length, 0, said);
  }
});

test('a fact or a serious fault that is called removed is put to the closing check, also when its words are gone', async () => {
  const checked = async (row: ArticleRow, edits: ApproverReply['edits']) => {
    const open = reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits });
    const { approval, closings } = await decideThen(row, [open, reply({ issues: [verdict()] })], clears());
    assert.equal(approval.decision, 'approved');
    return closings.flatMap(({ points }) => points);
  };
  const about = async (said: string, dek = brief.dek) =>
    article({ outline: { ...brief, dek }, seo_review: failed([claim(said)]) });

  for (const said of [PRIZE, 'The purse is worth more than ever']) {
    assert.deepEqual(await checked(await about(said), [cutPrize]), [claim(said)]);
  }
  const dek = 'Three events move in 3 weeks, and the money reaches $450 million.';
  for (const said of [PRIZE, `${PRIZE}[3]`]) {
    assert.deepEqual(await checked(await about(said, dek), [cutPrize]), [
      `${claim(said)} (The page still has 450, and the research does not.)`,
    ]);
  }
  // Which of the figures a serious fault names is the wrong one, only its words say.
  const richer = `The page says "${PRIZE}", and the live one has $500 million.`;
  const live = await article({ outline: { ...brief, dek }, seo_review: failed([richer]) });
  assert.deepEqual(await checked(live, [cutPrize]), [richer]);

  // One of the two places it quotes is still there, and only one may have been wrong.
  const twice = `${PRIZE} / It closes on 29 August.`;
  assert.deepEqual(await checked(await about(twice), [cutPrize]), [claim(twice)]);

  // Too short to be looked for, what it quotes from the dek is still there.
  const short = `The body says "${PRIZE}" and the dek has a "record purse"; the live page has neither.`;
  const serious = await article({ outline: { ...brief, dek: 'Three events move for a record purse.' }, seo_review: failed([short]) });
  assert.deepEqual(await checked(serious, [cutPrize]), [short]);

  // Cut inside the words, it may be the wrong part that is left.
  const longer = 'The tour drops the Friday cut for every event this season.';
  const inside = { field: 'body' as const, original: ' for every event this season', replacement: '' };
  assert.deepEqual(await checked(await pageWith(longer, [claim(longer)]), [inside]), [claim(longer)]);

  // What the review did not call serious needs no second look, unless all the words it quotes still stand.
  const noted = async (issue: string) =>
    article({ seo_review: { ...failed([]), pass: true, issues: [{ severity: 'medium' as const, issue, fix: '' }] } });
  assert.deepEqual(await checked(await noted('The opening runs long.'), [cutPrize]), []);
  assert.deepEqual(await checked(await noted(`"${PRIZE}" reads as an aside.`), [cutPrize]), []);
  const dated = 'The page says "It closes on 29 August", and the live schedule has 5 September.';
  assert.deepEqual(await checked(await noted(dated), [cutPrize]), [dated]);
  assert.deepEqual(await checked(await noted(`"${PRIZE}" and "It closes on 29 August" say little.`), [cutPrize]), []);
  const small = reply({ issues: [verdict({ verdict: 'cosmetic', why: 'Nobody is misled.' })] });
  assert.equal((await decide(await noted(dated), small)).approval.decision, 'approved');
});

test('a claim that went when the page was assembled is put to the closing check, with nothing cut here', async () => {
  const drawn = claim('Arsenal have 99 league goals in 17 matches');
  const removed = reply({ issues: [verdict()] });
  const { approval, closings } = await decideThen(await article({ seo_review: failed([drawn]) }), [removed], clears());
  assert.equal(approval.decision, 'approved');
  assert.deepEqual(closings.map(({ points }) => points), [[drawn]]);

  // What quotes nothing gives nobody anything to look for.
  const { approval: held } = await decide(await article({ seo_review: failed([DEK_ISSUE]) }), removed);
  assert.match(held.reasons.join(), /called removed, but nothing has been cut since it was raised/);
});

test('a fault put right on the next answer is no longer held against the page', async () => {
  const row = await article({ seo_review: failed([claim('It closes on 29 August', 'date')]) });
  const { approval } = await decideThen(
    row,
    [
      reply({ issues: [verdict({ verdict: 'supported', quotes: ['The season ends on 29 August.'] })] }),
      reply({ issues: [verdict({ verdict: 'supported', quotes: ['finishes on 29 August 2027'] })] }),
    ],
    clears(),
  );
  assert.equal(approval.decision, 'approved');
});

test('a problem it found itself has to be settled too, not left unmentioned', async () => {
  const passed = { ...failed([]), pass: true };
  const problem = { quote: 'It closes on 29 August', why: 'The research has the Tour Championship finishing then.' };
  // Refused, so the page has not changed when it is read again.
  const refused = { field: 'body' as const, original: 'It closes on 29 August.', replacement: 'It closes on 30 August.' };
  const next = async (found: typeof problem, issues: Verdict[]) =>
    decideThen(await article({ seo_review: passed }), [reply({ problems: [found], edits: [refused] }), reply({ issues })], clears());

  const unmentioned = await next(problem, []);
  assert.deepEqual(unmentioned.readings[1].issues, [`Found on an earlier reading - "${problem.quote}" - ${problem.why}`]);
  assert.deepEqual(unmentioned.approval.reasons, [`"${problem.quote}" - the approver gave no verdict on it`]);

  const wrong: Array<[typeof problem, Verdict, RegExp]> = [
    [problem, verdict(), /the page still says it/],
    [{ ...problem, quote: 'closes in August' }, verdict(), /nothing has been cut since it was raised/],
    [problem, verdict({ verdict: 'cosmetic', why: 'Nobody minds.' }), /it is about a fact/],
  ];
  for (const [found, settled, reason] of wrong) {
    const { approval } = await next(found, [settled]);
    assert.equal(approval.decision, 'held');
    assert.match(approval.reasons.join('\n'), reason);
  }

  const supported = verdict({ verdict: 'supported', quotes: ['The Tour Championship finishes on 29 August 2027.'] });
  assert.equal((await next(problem, [supported])).approval.decision, 'approved');
});

test('a cut made before a problem was found is not what took it out', async () => {
  // Its words were never on the page, so nothing but a later cut can have.
  const problem = { quote: 'closes in August', why: 'The research has the Tour Championship finishing then.' };
  const refused = { field: 'body' as const, original: 'It closes on 29 August.', replacement: 'It closes on 30 August.' };
  const { approval } = await decide(
    await article({ seo_review: { ...failed([]), pass: true } }),
    reply({ edits: [cutPrize] }),
    reply({ problems: [problem], edits: [refused] }),
    reply({ issues: [verdict()] }),
  );
  assert.equal(approval.decision, 'held');
  assert.match(approval.reasons.join(), /nothing has been cut since it was raised/);
});

test('a problem it finds in words an issue is already about is not asked about twice', async () => {
  const again = { quote: PRIZE.toUpperCase(), why: 'Not in the research.' };
  const { readings } = await decide(await article(), reply({ problems: [again] }));
  assert.deepEqual(readings.map(({ issues }) => issues.length), [1, 1, 1]);
});

test('a problem in words an issue is about is another one when the same answer settles that issue', async () => {
  const quote = 'It closes on 29 August';
  const settled = [verdict({ verdict: 'supported', quotes: ['The Tour Championship finishes on 29 August 2027.'] })];
  const { approval, readings } = await decide(
    await article({ seo_review: failed([claim(quote, 'date')]) }),
    reply({ issues: settled, problems: [{ quote, why: 'Source 1 does not give the date.' }], edits: [cutPrize] }),
    reply({ issues: settled }),
  );
  assert.equal(readings[1].issues.length, 2);
  assert.deepEqual(approval.reasons, [`"${quote}" - the approver gave no verdict on it`]);
});

test('a problem it found and cut is settled once the closing check finds it gone', async () => {
  const { approval, closings } = await decideThen(
    await article({ seo_review: { ...failed([]), pass: true } }),
    [
      reply({ problems: [{ quote: PRIZE, why: 'Not in the research.' }], edits: [cutPrize] }),
      reply({ issues: [verdict()] }),
    ],
    clears(),
  );
  assert.equal(approval.decision, 'approved');
  assert.equal(approval.edits.length, 1);
  assert.deepEqual(closings.map(({ points }) => points), [[`Found on an earlier reading - "${PRIZE}" - Not in the research.`]]);
});

test('a wrong citation marker can be cut and the words stay, once the closing check has seen that it is gone', async () => {
  for (const sentence of ['Both sources say the finals move earlier.', 'The finals move earlier.', 'Finals move earlier.']) {
    const row = await pageWith(sentence);
    const quote = `${sentence}[2]`;
    const marked = { quote, why: 'Source 2 says nothing about the finals.' };
    const { approval, edited, closings } = await decideThen(
      { ...row, draft_md: row.draft_md!.replace(sentence, quote) },
      [
        reply({ problems: [marked], edits: [{ field: 'body', original: '[2]', replacement: '' }] }),
        reply({ issues: [verdict()] }),
      ],
      clears(),
    );
    assert.equal(approval.decision, 'approved');
    assert.equal(closings.length, 1, sentence);
    assert.match(edited?.article.draft_md ?? '', /finals move earlier\.(?!\[)/i);
  }
});

test('an edit asked for with nothing open is made, and the page read again before it goes out', async () => {
  const passed = await article({ seo_review: { ...failed([]), pass: true } });
  const { approval, readings } = await decide(passed, reply({ edits: [cutPrize] }), reply());
  assert.equal(approval.decision, 'approved');
  assert.deepEqual(approval.edits.map(({ before }) => before), [cutPrize.original]);
  assert.ok(!readings[1].page.body.includes('450'));

  // One that is refused is still something it wants changed.
  const swap = { ...cutPrize, replacement: 'Prize money rises to $400 million.' };
  const refused = await decide(await article({ seo_review: { ...failed([]), pass: true } }), reply({ edits: [swap] }));
  assert.equal(refused.approval.decision, 'held');
  assert.match(refused.approval.reasons.join(), /was refused: it adds a figure/);
});

test('a cut settles what it took out for good, also when a later edit is refused', async () => {
  const refused = { field: 'body' as const, original: 'It closes on 29 August.', replacement: 'It closes on 30 August.' };
  const { approval, readings } = await decideThen(
    await article(),
    [
      reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] }),
      reply({ issues: [verdict()], edits: [refused] }),
      reply({ issues: [verdict()] }),
    ],
    clears(),
  );
  assert.equal(readings.length, 3);
  assert.equal(approval.decision, 'approved');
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
  const more = { field: 'body' as const, original: 'The season opens in Hawaii on 7 January. It closes on 29 August.', replacement: '' };
  const open = [verdict({ verdict: 'open', why: 'Not in the research.' })];
  const { approval, readings } = await decide(
    await article(),
    reply({ issues: open, edits: [cutPrize] }),
    reply({ issues: open, edits: [more] }),
  );
  assert.equal(approval.decision, 'held');
  assert.deepEqual(approval.edits.map(({ before }) => before), [cutPrize.original], 'either cut alone is small enough');
  assert.match(readings[2].notes.join('\n'), /The season opens in Hawaii.*was refused: /);
});

test('the approver is asked three times at most', async () => {
  const { approval, readings } = await decide(await article(), reply());
  assert.equal(readings.length, 3);
  assert.equal(approval.decision, 'held');
});

const lastCut = reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] });

test('what the last reading asks to cut is cut, and the page goes out once it has been checked without it', async () => {
  const { approval, edited, readings, closings } = await decideThen(await article(), [reply(), reply(), lastCut], clears());
  assert.equal(readings.length, 3);
  assert.equal(approval.decision, 'approved');
  assert.deepEqual(approval.reasons, []);
  assert.deepEqual(approval.edits.map(({ before }) => before), [cutPrize.original]);
  assert.doesNotMatch(edited?.article.draft_md ?? PRIZE, /450 million/);
  assert.match(describeApproval(approval), /^approved after 1 edit: The last cuts took out what was left/);

  const [{ page, points, changes }] = closings;
  assert.ok(!page.body.includes('450'), 'it reads the page as it would go out');
  assert.deepEqual(points, [`Not in the research: "${PRIZE}" - Not in the research.`]);
  assert.deepEqual(changes, [{ field: 'body', before: cutPrize.original, after: '' }]);
});

test('on the last reading the closing check is asked once about each thing it has to look for', async () => {
  const lastPoints = async (issues: string[], ...answers: ApproverReply[]) =>
    (await decideThen(await article({ seo_review: failed(issues) }), answers, clears())).closings.map(({ points }) => points);

  const nowhere = claim('The purse is worth more than ever');
  const elsewhere = reply({
    issues: [verdict({ verdict: 'open', why: 'Not in the research.' })],
    edits: [{ field: 'body', original: ' It closes on 29 August.', replacement: '' }],
  });
  const last = reply({ issues: [verdict(), verdict({ number: 2, verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] });
  assert.deepEqual(await lastPoints([nowhere, PRIZE_ISSUE], elsewhere, reply(), last), [
    [`Not in the research: "${PRIZE}" - Not in the research.`, nowhere],
  ]);

  // It calls the claim removed in the answer that removes it.
  const atOnce = reply({ issues: [verdict()], edits: [cutPrize] });
  assert.deepEqual(await lastPoints([PRIZE_ISSUE], reply(), reply(), atOnce), [[PRIZE_ISSUE]]);
});

test('what the last answer says of the page as a whole is put to the closing check with its cuts', async () => {
  const summary = 'The page cannot go out: the tour has withdrawn this schedule.';
  const why = 'The page still sets out the withdrawn schedule.';
  const refusesIt = (input: ClosingInput) =>
    clears({ number: input.points.indexOf(`Said of the page as a whole: ${summary}`) + 1, why })(input);
  for (const last of [reply({ edits: [cutPrize], summary }), { ...lastCut, summary }]) {
    const issues = last.issues.length > 0 ? [PRIZE_ISSUE] : [];
    const row = await article({ seo_review: { ...failed(issues), pass: issues.length === 0 } });
    const { approval, closings } = await decideThen(row, [reply({ canGoOut: false }), reply({ canGoOut: false }), last], refusesIt);
    assert.deepEqual([approval.decision, approval.reasons], ['held', [`${summary} - ${why}`]]);
    assert.equal(closings.length, 1);
  }

  // What it says of a page it would let out is no fault.
  const { closings } = await decideThen(await article(), [reply(), reply(), { ...lastCut, canGoOut: true, summary }], clears());
  assert.deepEqual(closings.map(({ points }) => points.length), [1]);
});

test('a short claim cut on the last reading is for the closing check, when its words also stand elsewhere', async () => {
  const short = claim('29 August', 'date');
  const row = await article({ outline: { ...brief, dek: 'Three events move before 29 August.' }, seo_review: failed([short]) });
  const date = { field: 'body' as const, original: ' It closes on 29 August.', replacement: '' };
  const last = reply({ issues: [verdict({ verdict: 'open', why: 'The tour does, not the season.' })], edits: [date] });
  const { approval, closings } = await decideThen(row, [reply(), reply(), last], clears());
  assert.equal(approval.decision, 'approved');
  assert.deepEqual(closings.map(({ points }) => points), [['Not in the research: "29 August" - The tour does, not the season.']]);
});

test('the closing check is told when a figure cut in one place still stands in another', async () => {
  const row = await article({ outline: { ...brief, dek: 'Three events move, and the money reaches $450 million.' } });
  const pointsAfter = async (...edits: ApproverReply['edits']) =>
    (await decideThen(row, [reply(), reply(), { ...lastCut, edits }], clears())).closings[0].points;

  const point = `Not in the research: "${PRIZE}" - Not in the research.`;
  assert.deepEqual(await pointsAfter(cutPrize), [`${point} (The page still has 450, and the research does not.)`]);
  const dek = { field: 'dek' as const, original: ', and the money reaches $450 million', replacement: '' };
  assert.deepEqual(await pointsAfter(cutPrize, dek), [point]);

  // A figure the research has may stay wherever else it stands.
  const date = { field: 'body' as const, original: ' It closes on 29 August.', replacement: '' };
  const dated = await article({ outline: { ...brief, dek: 'Three events move before 29 August.' }, seo_review: { ...failed([]), pass: true } });
  const last = reply({ problems: [{ quote: 'It closes on 29 August.', why: 'The tour does, not the season.' }], edits: [date] });
  const { closings } = await decideThen(dated, [reply({ issues: [verdict()] }), reply({ issues: [verdict()] }), last], clears());
  assert.deepEqual(closings[0].points, ['"It closes on 29 August." - The tour does, not the season.']);
});

test('the closing check holds the page unless it clears every line it was given', async () => {
  const closed = async (closing: (input: ClosingInput) => ClosingReply) =>
    (await decideThen(await article(), [reply(), reply(), lastCut], closing)).approval;
  const all = (...checks: ClosingReply['checks']) => () => ({ checks });
  const cleared = (number: number) => ({ number, ok: true, why: '' });

  const inTheChart = await closed(clears({ number: 1, why: 'The chart still has $450 million.' }));
  assert.equal(inTheChart.decision, 'held');
  assert.match(inTheChart.reasons.join(), /450 million\." - Not in the research\. - The chart still has \$450 million\.$/);
  assert.match(inTheChart.summary, /^1 point left after the last reading\. /);
  assert.equal(inTheChart.edits.length, 1, 'the cut it could make is made');

  const leans = await closed(clears({ number: 2, why: 'The next sentence says "that rise".' }));
  assert.deepEqual(leans.reasons, [`${CUT_NAMED_MESSAGE} "${cutPrize.original}" - The next sentence says "that rise".`]);

  for (const [name, closing] of Object.entries({
    'a line it left out': all(cleared(1)),
    'no answer at all': all(),
    'yes and no to one line': all(cleared(1), { number: 1, ok: false, why: '' }, cleared(2)),
  })) {
    assert.equal((await closed(closing)).decision, 'held', name);
  }
  const unusable = await closed(() => {
    throw new UnusableJsonError('shape', 2, new Error('no "checks"'));
  });
  assert.equal(unusable.summary, 'The approver gave no answer that could be used.');
  await assert.rejects(
    closed(() => {
      throw new ClaudeUsageHoldError(new Date(), null);
    }),
    { name: 'ClaudeUsageHoldError' },
  );
});

test('what the last cuts leave standing holds the page without a closing check, and is all a person is told about', async () => {
  const lastReading = async (problems: ApproverReply['problems'], dek: Verdict['verdict'], closing = clears()) => {
    const last = reply({
      issues: [verdict({ verdict: 'open', why: 'Not in the research.' }), verdict({ number: 2, verdict: dek, why: 'It still does.' })],
      problems,
      edits: [cutPrize],
    });
    const row = await article({ seo_review: failed([PRIZE_ISSUE, DEK_ISSUE]) });
    const { approval, closings } = await decideThen(row, [reply(), reply(), last], closing);
    assert.deepEqual(approval.edits.map(({ before }) => before), [cutPrize.original], 'the cut it could make is made');
    return { ...approval, closings };
  };

  // Nothing left but the cut claim, for comparison.
  assert.equal((await lastReading([], 'cosmetic')).decision, 'approved');

  const uncut = await lastReading([{ quote: 'It closes on 29 August.', why: 'The season runs on to November.' }], 'cosmetic');
  assert.equal(uncut.decision, 'held');
  assert.deepEqual(uncut.reasons, ['"It closes on 29 August." - The season runs on to November.']);
  assert.equal(uncut.closings.length, 0);

  // Nobody can say when an issue that quotes nothing is gone. Of one that quotes words nobody can find, the closing check can.
  assert.deepEqual((await lastReading([], 'open')).reasons, [`${DEK_ISSUE} - It still does.`]);
  const paraphrased = [{ quote: 'The money goes up a lot.', why: 'Not in the research.' }];
  const asked = await lastReading(paraphrased, 'cosmetic');
  assert.equal(asked.decision, 'approved');
  assert.equal(asked.closings[0].points[1], '"The money goes up a lot." - Not in the research.');
  const stays = await lastReading(paraphrased, 'cosmetic', clears({ number: 2, why: 'The body still says so.' }));
  assert.deepEqual(stays.reasons, ['"The money goes up a lot." - Not in the research. - The body still says so.']);
});

test('an answer out of step with its issues is not relied on for the last cuts either', async () => {
  const stray = { ...lastCut, issues: [...lastCut.issues, verdict({ number: 2, verdict: 'cosmetic', why: 'Style.' })] };
  const { approval } = await decide(await article(), reply(), reply(), stray);
  assert.equal(approval.decision, 'held');
  assert.deepEqual(approval.reasons, ["The approver's answer cannot be relied on: it answers issue 2, and there is none."]);
});

test('a last cut that is refused holds the page, even when another one changed the same words', async () => {
  const place = { field: 'body' as const, original: 'opens in Hawaii', replacement: 'opens' };
  const day = { field: 'body' as const, original: 'on 7 January', replacement: 'on 6 January' };
  const lastReading = async (edits: ApproverReply['edits']) => {
    const last = reply({
      issues: [verdict({ verdict: 'cosmetic', why: 'It is about tone.' })],
      problems: [
        { quote: 'The season opens in Hawaii on 7 January.', why: 'It opens a day earlier.' },
        { quote: 'in Hawaii', why: 'The research does not say where.' },
      ],
      edits,
    });
    return (await decideThen(await article({ seo_review: failed([DEK_ISSUE]) }), [reply(), reply(), last], clears())).approval;
  };

  const refused = await lastReading([place, day]);
  assert.equal(refused.decision, 'held');
  assert.deepEqual(refused.edits.map(({ before }) => before), [place.original]);
  const swapped = `${CHANGE_NAMED_MESSAGE} "${day.original}" to "${day.replacement}" ${EDIT_REFUSED_MESSAGE} ${EDIT_REFUSED.figure}.`;
  assert.ok(refused.reasons.includes(swapped), refused.reasons.join('\n'));
  assert.equal(refused.summary, `1 point left after the last reading. ${swapped}`);
  // With the day taken out instead of swapped, nothing is left to hold it for.
  assert.equal((await lastReading([place, { ...day, replacement: '' }])).decision, 'approved');
});

test('a last graphic edit that is refused holds the page, even when another one changed the graphic', async () => {
  const callout = {
    type: 'callout',
    title: 'The first event',
    alt: 'Who the first event suits.',
    sources: [{ label: 'PGA Tour', url: SCHEDULE_URL }],
    assumptions: [],
    data: { tone: 'note', text: 'Hawaii favours long hitters in the wind.' },
  };
  const wind = { field: 'graphic' as const, original: ' in the wind', replacement: '' };
  const hitters = { ...wind, original: 'favours long hitters in the wind' };
  const last = reply({ problems: [{ quote: hitters.original, why: 'The research does not say so.' }], edits: [wind, hitters] });
  const { approval } = await decideThen(await pageWith(graphicBlockMarkdown(callout), [DEK_ISSUE]), [reply(), reply(), last], clears());
  assert.equal(approval.decision, 'held');
  assert.deepEqual(approval.edits.map(({ before }) => before), [wind.original]);
  const notThere = `${CUT_NAMED_MESSAGE} "${hitters.original}" ${EDIT_REFUSED_MESSAGE} ${EDIT_REFUSED.notInGraphic}.`;
  assert.ok(approval.reasons.includes(notThere), approval.reasons.join('\n'));
});

test('edits that keep breaking the assembled page hold it, with what broke', async () => {
  const row = await article();
  const notes: string[][] = [];
  const { approval, edited } = await decideApproval(ctx, row, null, [], 'approver-model', new UsageTracker(), {
    read: async (_ctx, input) => {
      notes.push([...input.notes]);
      return reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] });
    },
    assemble: async () => {
      throw new AssemblyValidationError(
        [{ message: 'the title is too long', rule: 'contract', field: 'title', repairable: false, hits: [] }],
        '',
      );
    },
  });
  const why = `${EDITS_BREAK_PAGE_MESSAGE} the title is too long.`;
  assert.deepEqual(notes, [[], [why], [why]]);
  assert.equal(approval.decision, 'held');
  assert.deepEqual(approval.reasons, [`Not in the research: "${PRIZE}" - Not in the research.`, why]);
  assert.deepEqual([approval.edits, edited], [[], null], 'the page stays as it was');
});

test('a cut that leaves words the site may not print is not made, and nothing is reworded to get past that', async () => {
  const row = await pageWith('It is a sure but small thing that he wins.');
  const edits = [{ field: 'body' as const, original: 'a sure but small thing', replacement: 'a sure thing' }];
  const { approval, edited } = await decide(row, reply({ edits }));
  const [broke] = approval.reasons;
  assert.ok(broke.startsWith(`${EDITS_BREAK_PAGE_MESSAGE} `), broke);
  assert.match(broke, /sure thing/i);
  assert.deepEqual([approval.decision, edited], ['held', null]);
});

test('a price cut from a graphic has to go from its text version too, and the approver is told when it did not', async () => {
  const seenAt = '2026-12-24T19:30:00+11:00';
  const url = 'https://odds.example.com/golf/winner';
  const [first, second, third] = [
    { label: 'Player A', decimalOdds: 4.5 },
    { label: 'Player B', decimalOdds: 9.5 },
    { label: 'Player C', decimalOdds: 11.5 },
  ];
  const odds = {
    type: 'implied-chance-bar',
    title: 'The shortest prices',
    alt: 'Player A 4.50, Player B 9.50, Player C 11.50.',
    sources: [{ label: 'Odds Example', url }],
    assumptions: [],
    data: { seenAt, timeZone: 'Australia/Sydney', selections: [first, second, third] },
  };
  const priceObservations = [first, second, third].map(({ label, decimalOdds }) => (
    { product: label, value: decimalOdds, currency: 'unknown', retailer: 'Odds Example', dateChecked: '2026-12-24', sourceUrl: url, observedAt: seenAt }
  ));
  const row = { ...(await pageWith(graphicBlockMarkdown(odds), [claim('Player B 9.50', 'price')])), research: { ...research, priceObservations } };
  const cut = (original: string) => ({ field: 'graphic' as const, original, replacement: '' });
  const labels = [cut('Player B'), cut('Player C')];
  const all = [...labels, cut(', Player B 9.50, Player C 11.50')];
  const open = verdict({ verdict: 'open', why: 'Those prices are for another event.' });

  const { approval, edited, readings } = await decideThen(
    row,
    [reply({ issues: [open], edits: labels }), reply({ issues: [open], edits: all }), reply({ issues: [verdict()] })],
    clears(),
  );
  assert.equal(readings[1].page.body, readings[0].page.body, 'the first cuts were not kept');
  const [broke] = readings[1].notes;
  assert.ok(broke.startsWith(`${EDITS_BREAK_PAGE_MESSAGE} `), broke);
  assert.match(
    broke.slice(EDITS_BREAK_PAGE_MESSAGE.length),
    /^ graphic 1 \(line \d+\): alt quotes 9\.5, .*; graphic 1 \(line \d+\): alt quotes 11\.5, /,
  );
  assert.equal(approval.decision, 'approved');
  assert.deepEqual(approval.edits, all.map(({ field, original }) => ({ field, before: original, after: '' })));
  const [block] = graphicBlocks(edited?.article.draft_md ?? '');
  assert.deepEqual(JSON.parse(block.json ?? ''), { ...odds, alt: 'Player A 4.50.', data: { ...odds.data, selections: [first] } });
});

test('a picture described by the headline is described by the new one once a cut changes it', async () => {
  const cutTitle = { field: 'title' as const, original: ': a betting guide', replacement: '' };
  const short = brief.seoTitle.replace(': a betting guide', '');
  const heroAlt = `Illustrative image: ${brief.seoTitle}`;
  const passed = { ...failed([]), pass: true };
  const decided = async (fields: Partial<ArticleRow>) =>
    (await decide(await article({ ...fields, seo_review: passed }), reply({ edits: [cutTitle] }), reply())).edited!;

  const found = await article({ seo_review: passed });
  const picture = { heroImage: 'https://images.example/a.jpg', heroAlt };
  const own = await decided({ frontmatter: { ...found.frontmatter, ...picture }, draft_md: found.draft_md });
  assert.equal(own.assembled.frontmatter.title, short);
  assert.equal(own.assembled.frontmatter.heroAlt, `Illustrative image: ${short}`);

  // Beside a picture a person dropped, it is in a column of its own.
  const dropped = await decided({ hero_image_url: picture.heroImage, hero_alt: heroAlt });
  assert.equal(dropped.article.hero_alt, `Illustrative image: ${short}`);
  const described = await decided({ hero_image_url: picture.heroImage, hero_alt: 'A golfer on the first tee' });
  assert.equal(described.article.hero_alt, 'A golfer on the first tee');
});

test('an answer that cannot be used holds the page; a usage limit and an engine fault are for the runner', async () => {
  const unusable = await decide(await article(), new UnusableJsonError('shape', 2, new Error('no "issues"')));
  assert.equal(unusable.approval.decision, 'held');
  assert.equal(unusable.approval.summary, 'The approver gave no answer that could be used.');

  const row = await article();
  await assert.rejects(decide(row, new ClaudeUsageHoldError(new Date(), null)), { name: 'ClaudeUsageHoldError' });
  await assert.rejects(decide(row, new Error('socket hang up')), /socket hang up/);
  const assembling = decideApproval(ctx, row, null, [], 'approver-model', new UsageTracker(), {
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
  // As many as the review lists one by one can be cut one by one.
  const listed = failed([], { claimAudit: { checked: 40, unsupported: MAX_CLAIM_ISSUES } });
  assert.equal((await decide(await article({ seo_review: listed }), reply())).approval.decision, 'approved');
});

test('a page that repeats another article of the site waits, also when its review passed', async () => {
  for (const rule of Object.values(COPIED_PASSAGE_RULES)) {
    const issues = [`${ISSUE_PREFIX.scan}${rule} x31: "the finals move earlier"`];
    for (const pass of [false, true]) {
      const { approval, readings } = await decide(await article({ seo_review: { ...failed(issues), pass } }), reply());
      assert.equal(approval.decision, 'held', rule);
      assert.match(approval.summary, /^Held without a reading: .*repeats another article of the site/);
      assert.equal(readings.length, 0);
    }
  }
});

test('a live page, and words a person has read or asked for, are read and never changed', async () => {
  const held = { decision: 'held' as const, summary: '', reasons: ['A person has this.'], edits: [], decidedAt: '2026-12-20T00:00:00Z' };
  const taken = [{ pub_date: new Date() }, { published_at: new Date() }, { approval: held }, { feedback_applied_at: new Date() }];
  for (const fields of taken as unknown as Array<Partial<ArticleRow>>) {
    const { approval, edited, readings } = await decide(
      await article(fields),
      reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] }),
    );
    assert.equal(readings[0].mayEdit, false);
    assert.match(readings[1].notes.join(), /it asks for an edit, and nothing on this page may change/);
    assert.equal(approval.decision, 'held');
    assert.deepEqual([approval.edits, edited], [[], null]);

    // Asking for the edit is reason enough, with nothing else wrong.
    const clean = await article({ ...fields, seo_review: { ...failed([]), pass: true } });
    assert.equal((await decide(clean, reply({ edits: [cutPrize] }))).approval.decision, 'held');
    assert.equal((await decide(clean, reply())).approval.decision, 'approved');
  }
});

test('a decision made again keeps the edits of the one before it', async () => {
  const made = [{ field: 'body' as const, before: 'Prices never move.', after: '' }];
  const before = { decision: 'approved' as const, summary: '', reasons: [], edits: made, decidedAt: '2026-12-20T00:00:00Z' };
  const row = await article({ approval: before });
  // Its own cuts may be why an issue of the review is gone, and nothing here can see whether they are.
  const { approval, closings } = await decideThen(
    { ...row, seo_review: failed([claim('Prices never move.')]) },
    [reply({ issues: [verdict()] })],
    clears(),
  );
  assert.equal(approval.decision, 'approved');
  assert.deepEqual(approval.edits, made);
  assert.equal(closings.length, 1);
});

test('the decision carries the moment it was made', async () => {
  const at = new Date('2026-12-26T09:30:00Z');
  const { approval } = await decideApproval(ctx, await article({ seo_review: failed([]) }), null, [], 'approver-model', new UsageTracker(), {
    read: async () => reply(),
    now: () => at,
  });
  assert.equal(approval.decidedAt, at.toISOString());
});

// ── What it is asked ────────────────────────────────────────────────────────

test('what a person briefed the article with counts as research', async () => {
  const instructions = PRIZE.replace(' rises', '\nrises');
  const brief = { source: 'manual', instructions, research_notes: [{ name: 'notes', content: 'The finals are in August.' }] };
  const supported = (quote: string) => reply({ issues: [verdict({ verdict: 'supported', quotes: [quote] })] });
  const decisionFor = async (topic: Partial<TopicRow>, quote: string) => {
    const { approval } = await decideApproval(ctx, await article(), topic as TopicRow, [], 'approver-model', new UsageTracker(), {
      read: async (_ctx, { evidence }) => {
        assert.equal(JSON.stringify(evidence).includes('The finals are in August.'), topic.source === 'manual');
        return supported(quote);
      },
      close: async (_ctx, input) => clears()(input),
    });
    return approval.decision;
  };
  assert.equal(await decisionFor(brief, PRIZE), 'approved');
  assert.equal(await decisionFor({ ...brief, source: 'scout' }, PRIZE), 'held');
});

test('an offer a person attached is research for the price the page prints from it', async () => {
  const offer = {
    go_slug: 'season-ticket',
    product_name: 'Season ticket',
    price: '1299.00',
    currency: 'AUD',
    price_observed_on: '2026-12-20',
    preorder: false,
    release_date: null,
    merchant: 'The tour shop',
    source: 'editor',
  } as ProductOffer;
  const row = await pageWith('A season ticket was A$1,299 on 20 December.', [claim('A season ticket was A$1,299', 'price')]);
  const supported = reply({ issues: [verdict({ verdict: 'supported', quotes: ['Season ticket', 'A$1,299', 'The tour shop'] })] });
  const decisionWith = async (offers: ProductOffer[]) => {
    const { approval } = await decideApproval(ctx, row, null, offers, 'approver-model', new UsageTracker(), {
      read: async (_ctx, { evidence }) => {
        assert.deepEqual(evidence?.attachedOffers?.map(({ price, priceSeenOn, enteredBy }) => [price, priceSeenOn, enteredBy]), offers.length > 0 ? [['A$1,299', '2026-12-20', "the site's own editor"]] : undefined);
        return supported;
      },
      close: async (_ctx, input) => clears()(input),
    });
    return approval.decision;
  };
  assert.equal(await decisionWith([offer]), 'approved');
  assert.equal(await decisionWith([]), 'held');
});

test('it settles what this review and earlier ones left, and is not asked about style', async () => {
  const { scan, keyword, readability, assembly, position, claim: counted } = ISSUE_PREFIX;
  const style = [scan, keyword, readability, assembly].map((prefix) => `${prefix}as the check words it.`);
  const picks = `${position}it calls every market a good bet.`;
  const review = failed([PRIZE_ISSUE, PRIZE_ISSUE, picks, ...style], {
    // The last one names no claim, and this review has counted again.
    earlierIssues: failed([DEK_ISSUE, PRIZE_ISSUE, `${counted}3 further specific(s) the dossier does not carry.`]).issues,
  });
  // How to put it right is only told of what the reviewer wrote itself.
  for (const issue of review.issues) issue.fix = 'Put it right.';
  const { readings } = await decide(await article({ seo_review: review }), reply());
  assert.deepEqual(readings[0].issues, [PRIZE_ISSUE, picks, `[serious] ${DEK_ISSUE}`]);
});

test('what an earlier review raised can be gone without a cut here: the editor has had the page since', async () => {
  const settled = async (review: SeoReview, closing = clears()) =>
    decideThen(await article({ seo_review: review }), [reply({ issues: [verdict()] })], closing);

  // The editor can also have put it right around the words it quotes, so only the closing check can say.
  for (const issue of [DEK_ISSUE, 'The heading "What it means for betting" promises tips the body does not give.']) {
    const { approval, closings } = await settled(leftEarlier(issue));
    assert.equal(approval.decision, 'approved', issue);
    assert.deepEqual(closings.map(({ points }) => points), [[issue]]);
    assert.equal((await settled(leftEarlier(issue), clears({ number: 1, why: 'It still does.' }))).approval.decision, 'held');
    assert.equal((await settled(failed([issue]))).approval.decision, 'held', 'this review read the page as it stands');
  }
  // A fact is there or it is gone.
  assert.match((await settled(leftEarlier(PRIZE_ISSUE))).approval.reasons.join(), /called removed, but the page still says it/);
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
      return JSON.stringify({ issues: [{ number: 1, verdict: 'open' }], problems: [], edits: [], canGoOut: false, summary: 'Held.' });
    },
    () => decideApproval(ctx, row, null, [], 'gemini-2.5-flash', new UsageTracker()),
  );
  assert.ok(prompt.includes(`1. ${PRIZE_ISSUE}`));
  assert.ok(prompt.includes(`Title: ${brief.seoTitle}\nDek: ${brief.dek}\n`));
  assert.ok(prompt.includes(`- PGA Tour, 2026-12-01: ${SCHEDULE_URL}`), 'the sources the page lists under the article');
  assert.ok(prompt.includes(PRIZE));
  assert.ok(prompt.includes('The Tour Championship finishes on 29 August 2027.'));
  const footer = ctx.edition.complianceFooter.trim();
  assert.ok(row.draft_md?.includes(footer) && !prompt.includes(footer), "the site's fixed footer is not its to judge");
});

// ── What is reported of the edits ───────────────────────────────────────────

/** A graphic the approver can cut words from, and two cuts of it: the second asks for words the first took out. */
const windCallout = {
  type: 'callout',
  title: 'The first event',
  alt: 'Who the first event suits.',
  sources: [{ label: 'PGA Tour', url: SCHEDULE_URL }],
  assumptions: [],
  data: { tone: 'note', text: 'Hawaii favours long hitters in the wind.' },
};
const cutWind = { field: 'graphic' as const, original: ' in the wind', replacement: '' };
const cutHitters = { ...cutWind, original: 'favours long hitters in the wind' };
const swapDay = { field: 'body' as const, original: 'on 7 January', replacement: 'on 6 January' };
const brokenTitle = 'the title is too long';
const breakingAssembly = async (): Promise<never> => {
  throw new AssemblyValidationError([{ message: brokenTitle, rule: 'contract', field: 'title', repairable: false, hits: [] }], '');
};

test('each reading with a refused edit is one warn line of counts, and the decision counts them over every reading', async () => {
  const row = await pageWith(graphicBlockMarkdown(windCallout));
  const result = await decideThen(
    row,
    [reply({ edits: [cutWind, swapDay] }), reply({ edits: [cutHitters] }), reply()],
    clears(),
  );
  assert.deepEqual(result.approval.edits, [{ field: 'graphic', before: cutWind.original, after: '' }]);
  assert.deepEqual(result.refusedEdits, [
    { reading: 1, refused: 1, graphic: 0, brokePage: false },
    { reading: 2, refused: 1, graphic: 1, brokePage: false },
  ]);
  assert.deepEqual(approvalEditCounts(result), { graphic_edits: 1, edits_refused: 2, graphic_edits_refused: 1 });

  const { lines } = result;
  assert.deepEqual(lines, [
    {
      level: 'warn',
      message: 'approval edits refused',
      fields: {
        operation: 'approval_edits',
        outcome: 'refused',
        article_id: row.id,
        platform_id: 'peakodds',
        reading: 1,
        edits_refused: 1,
        graphic_edits_refused: 0,
        broke_page: false,
      },
    },
    {
      level: 'warn',
      message: 'approval edits refused',
      fields: {
        operation: 'approval_edits',
        outcome: 'refused',
        article_id: row.id,
        platform_id: 'peakodds',
        reading: 2,
        edits_refused: 1,
        graphic_edits_refused: 1,
        broke_page: false,
      },
    },
  ]);
  const printed = JSON.stringify(lines);
  for (const words of [swapDay.original, swapDay.replacement, cutHitters.original, EDIT_REFUSED.figure, EDIT_REFUSED.notInGraphic]) {
    assert.ok(!printed.includes(words), `the line never carries "${words}"`);
  }
});

test('edits that break the assembled page together are each counted as refused, with the reading that asked for them', async () => {
  const row = await pageWith(graphicBlockMarkdown(windCallout));
  const { log, lines } = recordingLogger();
  const result = await decideApproval(ctx, row, null, [], 'approver-model', new UsageTracker(), {
    log,
    read: async () => reply({ issues: [], edits: [cutPrize, cutWind] }),
    close: async (_ctx, input) => clears()(input),
    assemble: breakingAssembly,
  });
  assert.deepEqual(result.approval.edits, []);
  assert.deepEqual(
    result.refusedEdits,
    [1, 2, 3].map((reading) => ({ reading, refused: 2, graphic: 1, brokePage: true })),
  );
  assert.deepEqual(approvalEditCounts(result), { graphic_edits: 0, edits_refused: 6, graphic_edits_refused: 3 });

  assert.deepEqual(
    lines.map(({ level, fields }) => [level, fields.reading, fields.edits_refused, fields.graphic_edits_refused, fields.broke_page]),
    [
      ['warn', 1, 2, 1, true],
      ['warn', 2, 2, 1, true],
      ['warn', 3, 2, 1, true],
    ],
  );
  const printed = JSON.stringify(lines);
  for (const words of [brokenTitle, PRIZE, cutWind.original.trim(), EDITS_BREAK_PAGE_MESSAGE]) {
    assert.ok(!printed.includes(words), `the line never carries "${words}"`);
  }
});

test('a refused edit is reported even when a later reading fails the stage', async () => {
  const row = await pageWith(graphicBlockMarkdown(windCallout));
  const { log, lines } = recordingLogger();
  const answers = [reply({ edits: [cutWind, swapDay] }), new ClaudeUsageHoldError(new Date(), null)];
  let readings = 0;
  await assert.rejects(
    decideApproval(ctx, row, null, [], 'approver-model', new UsageTracker(), {
      log,
      read: async () => {
        const answer = answers[readings++];
        if (answer instanceof Error) throw answer;
        return answer;
      },
      close: async (_ctx, input) => clears()(input),
    }),
    { name: 'ClaudeUsageHoldError' },
  );
  assert.deepEqual(
    lines.map(({ level, message, fields }) => [level, message, fields.reading, fields.edits_refused]),
    [['warn', 'approval edits refused', 1, 1]],
  );
});

test('a decision with nothing refused reports no line and counts nothing refused', async () => {
  const row = await article();
  const result = await decideThen(
    row,
    [reply({ issues: [verdict({ verdict: 'open', why: 'Not in the research.' })], edits: [cutPrize] }), reply({ issues: [verdict()] })],
    clears(),
  );
  assert.equal(result.approval.decision, 'approved');
  assert.deepEqual(result.refusedEdits, []);
  assert.deepEqual(result.lines, []);
  assert.deepEqual(approvalEditCounts(result), { graphic_edits: 0, edits_refused: 0, graphic_edits_refused: 0 });
});
