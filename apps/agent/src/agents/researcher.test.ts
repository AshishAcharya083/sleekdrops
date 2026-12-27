// The dossier contract. Products are the affiliate table — a guide that
// reaches the assembler without them publishes with nothing to click, which
// is the one failure mode that costs revenue rather than quality.
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dossierCheck,
  groupEvidence,
  mergeDossier,
  planStrata,
  researchSweep,
  resweepPlan,
  runProductDiscovery,
  runResearcher,
  sweepUntilSufficient,
} from './researcher.js';
import { resolvesPublicly } from '../tools/publicAddressFake.js';
import type { SerpRead } from '../tools/webSearch.js';
import { EvidenceGateError } from '../content/evidence.js';
import { captureConsole } from '../lib/captureConsole.js';
import { MissingConfigError } from '../lib/missingConfigError.js';
import { UsageTracker } from '../llm/index.js';
import { withModelStub } from '../llm/modelStub.js';
import { editionMarket, promptContextFromSeed } from './context.js';
import { sleekdropsSeed } from '../platform/sleekdrops/index.js';
import type { ArticleRow, ResearchDossier, TopicRow } from '../pipeline/types.js';

const AU = editionMarket({ ...sleekdropsSeed.editions[0], platformId: sleekdropsSeed.platform.id });
const READ_AT = '2026-12-26T00:05:00.000Z';

const complete: ResearchDossier = {
  summary: 'The 2026 Galaxy Z line, and which of the three to buy.',
  facts: [
    { fact: 'Announced 22 July 2026', sourceUrl: 'https://news.samsung.com/au/x',
      tier: 'primary', date: '2026-07-22', publisher: 'Samsung' },
  ],
  products: [
    { name: 'Galaxy Z Fold 8', brand: 'Samsung', approxPrice: 'A$2,699',
      amazonUrl: null, goSlug: 'galaxy-z-fold-8', notes: '' },
  ],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  keywords: { primary: 'galaxy z fold 8 vs z flip 8', secondary: [] },
  competitorNotes: '',
  faqIdeas: [],
};

test('a complete dossier passes', () => {
  assert.equal(dossierCheck('guide')(complete), null);
});

test('the bare facts array that shipped to production is rejected', () => {
  const asShipped = [
    { fact: 'Announced 22 July 2026', sourceUrl: 'https://news.samsung.com/au/x' },
    { fact: 'Three models in the lineup', sourceUrl: 'https://samsung.com/au/y' },
  ];
  assert.match(String(dossierCheck('guide')(asShipped)), /you returned one field instead of the object/);
});

test('a dossier that simply omits the owner-experience strata is rejected', () => {
  // Omitted and "we looked and found none" are indistinguishable downstream,
  // and only the second is honest - so the model has to say which it is.
  const { ownerComplaints, failureModes, ...thin } = complete;
  const complaint = String(dossierCheck('guide')(thin));
  assert.match(complaint, /"failureModes"/);
  assert.match(complaint, /"ownerComplaints"/);
  assert.doesNotMatch(complaint, /"priceObservations"/);
});

test('a guide with no products is asked for them once, and the list itself every time', () => {
  const { products: _products, ...leftOut } = complete;
  for (const postType of ['guide', 'roundup']) {
    const check = dossierCheck(postType);
    assert.match(String(check({ ...complete, products: [] })), /"products" must list 3-6 contenders/);
    assert.match(String(check(leftOut)), /"products" must list 3-6 contenders/);
    assert.equal(check({ ...complete, products: [] }), null, 'nothing to sell is an answer');
  }
});

test('a plain article may legitimately have no products', () => {
  assert.equal(dossierCheck('article')({ ...complete, products: [] }), null);
  // Nor does anything on a betting site, where a guide explains a market.
  assert.equal(dossierCheck('guide', false, true)({ ...complete, products: [] }), null);
});

test('empty facts, a missing summary and a missing keyword are all named at once', () => {
  const complaint = String(
    dossierCheck('article')({ ...complete, facts: [], summary: '', keywords: { primary: '', secondary: [] } }),
  );
  assert.match(complaint, /facts/);
  assert.match(complaint, /summary/);
  assert.match(complaint, /keywords\.primary/);
});

// ── Stratified planning ─────────────────────────────────────────────────────
// The evidence gate can only find owner complaints the search stage went
// looking for, so a stratum that quietly plans no queries is the failure that
// makes every downstream count zero.

test('every stratum gets queries, even the ones the planner skipped', () => {
  const planned = planStrata(
    { primary: ['dyson v15 specifications'], owner: [] },
    'Best cordless stick vacuums',
    AU,
  );

  assert.deepEqual(
    planned.map((s) => s.key),
    ['primary', 'expert', 'owner', 'price', 'competing'],
  );
  assert.deepEqual(planned[0].queries, ['dyson v15 specifications']);
  assert.deepEqual(planned[1].queries, ['Best cordless stick vacuums independent review tested measured']);
  assert.match(planned[2].queries[0], /productreview\.com\.au/);
  assert.match(planned[3].queries[0], /price australia/);
  assert.ok(planned.every((s) => s.queries.length > 0));
});

test('the Australia edition re-sweeps its own retailers and owner corpus', () => {
  const planned = resweepPlan(
    ['primary', 'owner', 'price', 'competing'].map((stratum) => ({ stratum, label: '', have: 0, need: 1, fix: '' })),
    'iPhone 18 Pro',
    AU,
  );
  assert.deepEqual(planned.map((p) => p.queries), [
    ['iPhone 18 Pro official specifications press release', 'iPhone 18 Pro RRP australia official announcement'],
    ['iPhone 18 Pro problems reddit owners', 'iPhone 18 Pro productreview.com.au reviews complaints'],
    ['iPhone 18 Pro price australia jb hi-fi officeworks', 'iPhone 18 Pro australia launch price rrp'],
    ['best iPhone 18 Pro australia', 'iPhone 18 Pro review comparison which to buy'],
  ]);
  assert.match(planned[2].brief, /^named Australian retailer listings/);
});

test('an edition for readers anywhere is not sent to Australian sources', () => {
  const planned = planStrata({}, 'Best cordless stick vacuums', null);
  const owner = planned.find((s) => s.key === 'owner');
  assert.doesNotMatch(owner?.brief ?? '', /productreview|Choice|Bunnings|OzBargain/i);
  assert.doesNotMatch(JSON.stringify(planned.map((s) => s.queries)), /australia|productreview/i);
  assert.equal(planned[3].brief.startsWith('named retailer listings'), true);
  assert.equal(planned[3].queries[0], 'Best cordless stick vacuums price');
  const resweep = resweepPlan(
    ['primary', 'owner', 'price', 'competing'].map((stratum) => ({ stratum, label: '', have: 0, need: 1, fix: '' })),
    'iPhone 18 Pro',
    null,
  );
  assert.doesNotMatch(JSON.stringify(resweep), /australia|productreview|jb hi-fi|officeworks/i);
});

test('a planner reply wrapped in the old "queries" key is still read', () => {
  const planned = planStrata(
    { queries: { owner: ['v15 clutch failure reddit', 'v15 battery 6 months'] } },
    'Best cordless stick vacuums',
    AU,
  );
  assert.deepEqual(planned[2].queries, ['v15 clutch failure reddit', 'v15 battery 6 months']);
});

test('a planner reply of the wrong shape falls back rather than searching nothing', () => {
  for (const reply of [null, ['a', 'b'], { queries: ['a', 'b'] }, 'nope']) {
    const planned = planStrata(reply, 'Beef tallow skincare', AU);
    assert.ok(planned.every((s) => s.queries.length > 0), `${JSON.stringify(reply)} left a stratum blank`);
  }
});

test('a stratum takes at most two queries, and blank ones do not count', () => {
  const planned = planStrata({ expert: ['  ', 'a', 'b', 'c', 42] }, 'x', AU);
  assert.deepEqual(planned[1].queries, ['a', 'b']);
});

test('evidence reaches the synthesis prompt under its own stratum heading', () => {
  const planned = planStrata({ owner: ['v15 clutch failure reddit'] }, 'x', AU);
  const grouped = groupEvidence(planned, [
    {
      query: 'v15 clutch failure reddit',
      results: [{ title: 'Clutch gone at 8 months', url: 'https://reddit.com/x', content: 'mine too' }],
    },
  ]);

  const ownerBlock = grouped.slice(grouped.indexOf('## OWNER REVIEWS'));
  assert.match(ownerBlock, /Clutch gone at 8 months/);
  // The primary block ran no search here, and says so rather than borrowing
  // the owner results.
  const primaryBlock = grouped.slice(grouped.indexOf('## PRIMARY'), grouped.indexOf('## INDEPENDENT'));
  assert.match(primaryBlock, /\(no results\)/);
  assert.doesNotMatch(primaryBlock, /Clutch gone/);
});

// ── The targeted re-sweep ────────────────────────────────────────────────────
// Research used to be one shot: plan, synthesise, count, die. One thin stratum
// - the iPhone 18 piece failed on expert facts 1 of 2, for a product with
// hundreds of published articles behind it - was a terminal card. A shortfall
// now buys exactly one more sweep, scoped to the strata that were short.

/** A guide dossier that clears every stratum, used as the baseline to break. */
function sufficient(): ResearchDossier {
  const fact = (n: number, tier: 'primary' | 'expert' | 'owner') => ({
    fact: `${tier} fact ${n}`,
    sourceUrl: `https://example.com/${tier}/${n}`,
    tier,
    date: '2026-04-01',
    publisher: 'Choice',
  });
  return {
    summary: 'Which cordless stick vacuum to buy in Australia.',
    facts: [
      fact(1, 'primary'), fact(2, 'primary'), fact(3, 'primary'), fact(4, 'primary'),
      fact(1, 'expert'), fact(2, 'expert'), fact(3, 'expert'),
      fact(1, 'owner'), fact(2, 'owner'), fact(3, 'owner'),
    ],
    products: [{ name: 'Dyson V15 Detect', brand: 'Dyson', approxPrice: 'A$1,549',
      amazonUrl: null, goSlug: 'dyson-v15-detect', notes: '' }],
    failureModes: [1, 2, 3].map((n) => ({ product: 'Dyson V15 Detect', failure: `clutch slips ${n}`,
      timeframe: 'after 6-12 months', sourceUrl: `https://productreview.com.au/f/${n}`, tier: 'owner' as const })),
    whoShouldNotBuy: [{ audience: 'anyone vacuuming a three-storey townhouse',
      reason: 'the run time does not cover a three-bedroom house', sourceUrl: 'https://productreview.com.au/w/1' }],
    ownerComplaints: [1, 2, 3, 4].map((n) => ({ product: 'Dyson V15 Detect',
      complaint: `battery drops to nine minutes ${n}`, volume: 'recurring' as const, recency: '2026-03',
      denominator: `${n}7 of 412 reviews`, kind: 'quoted' as const, sourceUrl: `https://reddit.com/r/v/${n}` })),
    priceObservations: [1, 2, 3].map((n) => ({ product: 'Dyson V15 Detect', value: 1199 + n,
      currency: 'AUD', retailer: 'JB Hi-Fi', dateChecked: '2026-04-02', sourceUrl: `https://jbhifi.com.au/${n}` })),
    testedClaims: [1, 2].map((n) => ({ claim: `210AW on high ${n}`, source: 'Choice', year: 2026,
      sourceUrl: `https://choice.com.au/t/${n}` })),
    keywords: { primary: 'cordless stick vacuum', secondary: [] },
    competitorNotes: 'The ranking pages restate the spec sheet and never open a warranty claim.',
    faqIdeas: [],
  };
}

const guideArticle = { title: 'Best cordless stick vacuums', post_type: 'guide', category: 'Home' } as ArticleRow;

test('when no search finds anything, research stops unless a person supplied the material', async () => {
  const prompts: string[] = [];
  const research = (topic: TopicRow | null) =>
    withModelStub(
      async ({ prompt }) => {
        prompts.push(prompt);
        return '{}';
      },
      () =>
        runResearcher(promptContextFromSeed(sleekdropsSeed, 'au'), guideArticle, topic, 'm', new UsageTracker(), {
          search: async (queries) => queries.map((query) => ({ query, results: [] })),
        }),
    );

  await assert.rejects(research(null), { name: 'SearchOutageError' });
  assert.equal(prompts.length, 1, 'the searches were planned, and no dossier was asked for');

  await assert.rejects(research({ source: 'manual', instructions: 'Use the attached test results.' } as TopicRow), {
    name: 'UnusableJsonError',
  });
  assert.ok(prompts.some((prompt) => prompt.startsWith('Synthesize a research dossier')));
});

/** A guide's research on a stubbed model, which files `first` and then, when asked again, `second`. */
function researchGuide(
  first: Partial<ResearchDossier>,
  second: Partial<ResearchDossier>,
  { search, topic = null }: { search: (sweep: number, query: number) => Omit<SerpRead, 'query'>; topic?: TopicRow | null },
) {
  let sweeps = 0;
  return withModelStub(
    async ({ prompt }) =>
      prompt.startsWith('Plan web research') ? '{}' : JSON.stringify(prompt.startsWith('Synthesize') ? first : second),
    () =>
      runResearcher(promptContextFromSeed(sleekdropsSeed, 'au'), guideArticle, topic, 'm', new UsageTracker(), {
        search: async (queries) => {
          sweeps += 1;
          return queries.map((query, i) => ({ query, ...search(sweeps, i) }));
        },
        readPage: async () => ({ text: 'Measured.', readAt: READ_AT }),
      }).then(({ dossier }) => dossier),
  );
}

const FOUND = { results: [{ title: 'A test', url: 'https://example.com/test', content: 'Measured.' }] };
const NOTHING = { results: [] };
const REFUSED = { results: [], failed: true as const };
const NOT_SET_UP = { ...REFUSED, missing: new MissingConfigError('SEARXNG_URL', 'web search is off') };

test('a topic is not turned down on searches that mostly failed', async () => {
  const thin = { ...sufficient(), facts: sufficient().facts.filter((fact) => fact.tier !== 'expert') };
  const outcome = (search: (sweep: number, query: number) => Omit<SerpRead, 'query'>) =>
    researchGuide(thin, { facts: [] }, { search }).then(
      () => 'passed',
      (err: Error) => err.name,
    );

  assert.equal(await outcome(() => FOUND), 'EvidenceGateError');
  assert.equal(await outcome((sweep, query) => (sweep === 1 && query > 0 ? REFUSED : FOUND)), 'SearchOutageError', 'one answered');
  assert.equal(await outcome((sweep) => (sweep === 2 ? REFUSED : FOUND)), 'SearchOutageError', 'the second sweep was refused');
  assert.equal(await outcome((sweep) => (sweep === 2 ? NOTHING : FOUND)), 'EvidenceGateError', 'it found nothing, honestly');
  assert.equal(await outcome((sweep, query) => (sweep === 1 && query % 2 === 1 ? REFUSED : FOUND)), 'EvidenceGateError', 'fewer than half');
  assert.equal(await outcome(() => NOT_SET_UP), 'MissingConfigError', 'there is no search that could come back');
});

test('a dossier that never came is put down to the searches when they mostly failed', async () => {
  const outcome = (searches: Omit<SerpRead, 'query'>) =>
    withModelStub(
      async ({ prompt }) => (prompt.startsWith('Plan web research') ? '{}' : 'I found nothing to go on.'),
      () =>
        runResearcher(promptContextFromSeed(sleekdropsSeed, 'au'), guideArticle, null, 'm', new UsageTracker(), {
          search: async (queries) => queries.map((query, i) => ({ query, ...(i === 0 ? FOUND : searches) })),
        }),
    ).then(
      () => 'passed',
      (err: Error) => err.name,
    );
  assert.equal(await outcome(REFUSED), 'SearchOutageError');
  assert.equal(await outcome(NOT_SET_UP), 'MissingConfigError');
  assert.equal(await outcome(FOUND), 'UnusableJsonError');
});

test('evidence that is there passes, however many searches failed', async () => {
  const { sufficiency } = await researchGuide(sufficient(), {}, { search: (_sweep, query) => (query > 0 ? REFUSED : FOUND) });
  assert.equal(sufficiency?.pass, true);
});

test('a fact counts only with a page to check it on, unless a person supplied the material', async () => {
  const unsourced = {
    ...sufficient(),
    facts: sufficient().facts.map((fact, i) => {
      if (fact.tier !== 'expert') return fact;
      return { ...fact, sourceUrl: i % 2 === 0 ? '' : 'http:///url?opi=89978449&q=CAESUgHEIkXX' };
    }),
  };
  const search = () => FOUND;
  await assert.rejects(researchGuide(unsourced, { facts: unsourced.facts }, { search }), EvidenceGateError);

  const found = sufficient().facts.filter((fact) => fact.tier === 'expert');
  const { facts } = await researchGuide(unsourced, { facts: found }, { search });
  assert.deepEqual(facts.filter((fact) => fact.tier === 'expert'), found, 'what nobody can check is left out');

  const topic = { source: 'manual', instructions: 'Use my test results.' } as TopicRow;
  assert.equal((await researchGuide(unsourced, {}, { search, topic })).sufficiency?.pass, true);
});

test('finding no product while the searches fail says nothing about the topic', async () => {
  const discover = (...searches: Array<Omit<SerpRead, 'query'>>) =>
    withModelStub(
      async () => '{"products": []}',
      () =>
        runProductDiscovery(promptContextFromSeed(sleekdropsSeed, 'au'), guideArticle, null, 'stick vacuum', 'm', new UsageTracker(), {
          search: async (queries) => queries.map((query, i) => ({ query, ...searches[i % searches.length] })),
        }),
    );
  await assert.rejects(discover(REFUSED), { name: 'SearchOutageError' });
  await assert.rejects(discover(NOT_SET_UP), { name: 'MissingConfigError' });
  assert.deepEqual(await discover(NOTHING), []);
  assert.deepEqual(await discover(REFUSED, FOUND), [], 'one of its two searches answered');
});

test('a dossier that already clears the bar never pays for a second sweep', async () => {
  let sweeps = 0;
  const { dossier, secondSweep } = await sweepUntilSufficient(sufficient(), guideArticle, async () => {
    sweeps += 1;
    return {};
  });
  assert.equal(sweeps, 0);
  assert.equal(secondSweep, false);
  assert.equal(dossier.sufficiency?.pass, true);
});

test('one thin stratum buys a second sweep and the piece survives it', async () => {
  // The iPhone 18 failure, in miniature: expert facts one short, everything
  // else filed. Under the old shape this was a dead card.
  const thin = sufficient();
  thin.facts = thin.facts.filter((f) => f.fact !== 'expert fact 3');

  let asked: string[] = [];
  const { dossier, secondSweep } = await sweepUntilSufficient(thin, guideArticle, async (shortfalls) => {
    asked = shortfalls.map((s) => s.stratum);
    return {
      facts: [{ fact: 'GSMArena measured 210AW on high', sourceUrl: 'https://www.gsmarena.com/x',
        tier: 'expert', date: '2026-09-16', publisher: 'GSMArena' }],
    };
  });

  assert.deepEqual(asked, ['expert']);
  assert.equal(secondSweep, true, 'it says the second sweep is what cleared the gate');
  assert.equal(dossier.sufficiency?.pass, true);
  assert.equal(dossier.facts.length, 10, 'the first pass’s evidence is added to, never replaced');
  assert.equal(dossier.facts.at(-1)?.publisher, 'GSMArena');
});

test('a second sweep that comes up empty is still the end of the line', async () => {
  const thin = sufficient();
  thin.facts = thin.facts.filter((f) => f.tier !== 'expert');
  let sweeps = 0;
  await assert.rejects(
    sweepUntilSufficient(thin, guideArticle, async () => {
      sweeps += 1;
      return { facts: [] };
    }),
    (err: unknown) => err instanceof EvidenceGateError && /facts from independent expert reviews/.test(String(err.message)),
  );
  assert.equal(sweeps, 1, 'bounded to one attempt, by construction rather than by a counter');
});

test('the re-sweep asks the strata that were thin, and no others', () => {
  const planned = resweepPlan(
    [
      { stratum: 'expert', label: 'x', have: 1, need: 2, fix: '' },
      { stratum: 'expert', label: 'y', have: 0, need: 1, fix: '' },
    ],
    'iPhone 18 Pro',
    AU,
  );
  assert.deepEqual(planned.map((p) => p.key), ['expert']);
  assert.equal(planned[0].queries.length, 2);
  // Derived from the stratum, not from the plan that just came up short -
  // re-running the first plan's phrasing buys another set of the same results.
  assert.deepEqual(planned[0].queries, ['iPhone 18 Pro independent test results measured', 'iPhone 18 Pro expert review analysis findings']);
});

test('a re-sweep may only add to the strata that were short', () => {
  const base = sufficient();
  const merged = mergeDossier(
    base,
    {
      facts: [{ fact: 'new expert fact', sourceUrl: 'https://x.test/1', tier: 'expert', date: null, publisher: 'GSMArena' }],
      priceObservations: [{ product: 'p', value: 99, currency: 'AUD', retailer: 'Kogan',
        dateChecked: '2026-09-01', sourceUrl: 'https://kogan.com/1' }],
      competitorNotes: 'a much longer competing-coverage read than the one already filed, with detail',
    },
    [{ stratum: 'expert', label: 'x', have: 1, need: 2, fix: '' }],
  );
  assert.equal(merged.facts.length, base.facts.length + 1);
  assert.equal(merged.priceObservations.length, base.priceObservations.length, 'the price stratum was not thin');
  assert.equal(merged.competitorNotes, base.competitorNotes, 'nor was the competing read');
});

test('a second sweep that re-finds the same page does not get counted twice', () => {
  const base = sufficient();
  const merged = mergeDossier(
    base,
    { facts: [{ ...base.facts[4] }, { fact: 'genuinely new', sourceUrl: 'https://x.test/9', tier: 'expert', date: null, publisher: null }] },
    [{ stratum: 'expert', label: 'x', have: 1, need: 2, fix: '' }],
  );
  assert.equal(merged.facts.length, base.facts.length + 1);
});

test('a re-sweep cannot introduce the launch record that would lower the bar it just failed', () => {
  // The second count is terminal, and `launch` is the one field that moves the
  // bar rather than meeting it. A sweep that was asked for expert evidence and
  // answered with a release date would clear the gate on a field nobody asked
  // it for and nothing corroborates.
  const base = sufficient();
  const merged = mergeDossier(
    base,
    { launch: { product: 'Dyson V15 Detect', releaseDate: '2026-09-01', sourceUrl: 'https://dyson.com.au' } },
    [{ stratum: 'expert', label: 'x', have: 1, need: 2, fix: '' }],
  );
  assert.equal(merged.launch, base.launch);
});

test('a re-sweep that falls over propagates its own fault, never the gate’s verdict', async () => {
  // A timeout is not a verdict on the evidence: nothing was counted a second
  // time. EvidenceGateError means "the re-sweep ran and the counts were still
  // short", and it is terminal on that basis - so a transient fault dressed up
  // as one would fail the card for a reason that was never checked, and spend
  // the stage retry it was owed.
  const thin = sufficient();
  thin.facts = thin.facts.filter((f) => f.tier !== 'expert');
  const upstream = new Error('upstream timed out');
  await assert.rejects(
    sweepUntilSufficient(thin, guideArticle, async () => {
      throw upstream;
    }),
    (err: unknown) => err === upstream && !(err instanceof EvidenceGateError),
  );
});

test('a re-sweep’s figure for the second product survives the merge', () => {
  // The failure this pins is silent: a claims row names itself in `subject`
  // and `measuredSourceUrl`, and a dedupe key built from the fields the other
  // row shapes use collapsed a whole roundup's claims onto their metric - so
  // the second product's measurement was dropped as a duplicate of the first
  // product's, with no error and no log line, on the one stratum a re-sweep
  // exists to refill.
  const measurement = (subject: string, measuredBy: string, url: string) => ({
    subject,
    metric: 'Battery life, screen-on',
    claimedValue: null,
    claimedBy: null,
    claimedSourceUrl: null,
    claimedConditions: null,
    measuredValue: '16 h 42 min',
    measuredBy,
    conditions: 'Battery Life Test 2.0, fixed 200 nits',
    measuredOn: '2026-09-16',
    measuredSourceUrl: url,
    withdrawnValue: null,
    ownTest: false,
    covers: null,
  });
  const base = sufficient();
  base.claims = [measurement('Dyson V15 Detect', 'GSMArena', 'https://www.gsmarena.com/v15')];

  const merged = mergeDossier(
    base,
    {
      claims: [
        measurement('Shark Detect Pro', 'GSMArena', 'https://www.gsmarena.com/detect-pro'),
        // The same page re-found for the same product is still one row.
        measurement('Dyson V15 Detect', 'GSMArena', 'https://www.gsmarena.com/v15'),
      ],
    },
    [{ stratum: 'expert', label: 'x', have: 1, need: 2, fix: '' }],
  );

  assert.deepEqual(
    merged.claims?.map((c) => c.subject),
    ['Dyson V15 Detect', 'Shark Detect Pro'],
  );
});

/** Search results for `query`: one hit per url, its snippet named after it. */
function serp(query: string, urls: string[]): SerpRead {
  return { query, results: urls.map((url) => ({ title: url, url, content: `snippet of ${url}` })) };
}

test('a sweep reads the top two pages of every search and files the text beside each snippet, on one line', async () => {
  const read: string[] = [];
  const searches = await researchSweep(['specs', 'owners'], {
    search: async (queries) => [
      serp(queries[0], ['https://maker.example/spec', 'https://shared.example/review', 'https://third.example']),
      serp(queries[1], ['https://shared.example/review', 'https://broken.example', 'https://forum.example']),
    ],
    readPage: async (url) => {
      read.push(url);
      if (url === 'https://broken.example') throw new Error('HTTP 403 fetching broken.example');
      return { text: `Full   text\n\nof ${url}.`, readAt: READ_AT };
    },
  });

  // The shared page is read once, and only the top two of each search are read.
  assert.deepEqual(read.sort(), ['https://broken.example', 'https://maker.example/spec', 'https://shared.example/review']);
  const pageText = (query: number, hit: number) => searches[query].results[hit].page?.text;
  assert.equal(pageText(0, 0), 'Full text of https://maker.example/spec.');
  assert.equal(pageText(0, 1), pageText(1, 0));
  assert.equal(pageText(0, 2), undefined);
  // A page that failed to load keeps its snippet only.
  assert.deepEqual(searches[1].results[1], { title: 'https://broken.example', url: 'https://broken.example', content: 'snippet of https://broken.example' });
  assert.equal(pageText(1, 2), undefined);
});

/** Lines of a page that stand between what matters on it, `about` characters of them. */
const shelves = (shop: string, about: number) =>
  Array.from({ length: Math.ceil(about / 50) }, (_, i) => `Shelf ${i} of the ${shop} shop, open for everybody.`.padEnd(49)).join('\n');

test('of a long page a sweep files what it says about each search that found it, wherever that stands', async () => {
  const runs = Array.from({ length: 150 }, (_, i) => `In run ${i} we measured 3,276 Wh of usable capacity.`).join('\n');
  const page = `# Acme 3000\n${shelves('garden', 5_000)}\n${runs}\n${shelves('music', 30_000)}\n## Owners\nOne owner in five reports a failed fan.\n${shelves('sports', 30_000)}`;
  const sweep = await researchSweep(['usable capacity measured', 'owner reports failed fan', 'nitrogen'], {
    search: async (queries) => queries.map((query) => serp(query, ['https://lab.example/power-station'])),
    fetch: async () => new Response(page, { headers: { 'Content-Type': 'text/plain' } }),
    resolve: resolvesPublicly,
  });

  const [capacity, owners, nothing] = sweep.map((search) => search.results[0].page?.text ?? '');
  const CUT = ' [truncated at 60000 characters]';
  assert.match(capacity, /^… .*In run \d+ we measured 3,276 Wh of usable capacity\..* … \[truncated/);
  assert.ok(capacity.length > 5_500 && capacity.length <= 6_000 + CUT.length, String(capacity.length));
  assert.match(owners, /^… .*## Owners One owner in five reports a failed fan\./);
  assert.doesNotMatch(owners, /measured/);
  assert.match(nothing, /^# Acme 3000 Shelf 0 of the garden shop.*… \[truncated/);
  assert.equal(nothing.length, 6_000 + CUT.length);
  for (const filed of [capacity, owners, nothing]) assert.ok(filed.endsWith(CUT) && !filed.includes('\n'), filed.slice(-80));
});

test('a page read in a sweep says when it was read, and the later of its day and the search\'s stands', async () => {
  const sweepOne = async (fromSearch: string | undefined, fromPage: string | undefined) => {
    const [search] = await researchSweep(['cash rate'], {
      search: async ([query]) => {
        const found = serp(query, ['https://bank.example/rate']);
        return [{ ...found, results: found.results.map((hit) => ({ ...hit, published: fromSearch })) }];
      },
      readPage: async () => ({ text: 'The rate is 4.85.', readAt: READ_AT, published: fromPage }),
    });
    return search.results[0];
  };

  const keptCurrent = await sweepOne('2026-12-09', '2001-01-01');
  assert.deepEqual(keptCurrent.page, { text: 'The rate is 4.85.', readAt: READ_AT });
  assert.equal(keptCurrent.published, '2026-12-09');
  assert.equal((await sweepOne('2026-12-01', '2026-12-22')).published, '2026-12-22');
  assert.equal((await sweepOne(undefined, '2026-12-22')).published, '2026-12-22');
  assert.equal((await sweepOne('2026-12-01', undefined)).published, '2026-12-01');
  assert.equal((await sweepOne(undefined, undefined)).published, undefined);
});

test('a sweep says once how many of its pages could not be read, and why', async () => {
  const urls = ['https://refused.example', 'https://fine.example', 'https://gone.example'];
  const output = captureConsole(['warn']);
  try {
    await researchSweep(['a', 'b', 'c'], {
      search: async (queries) => queries.map((query, i) => serp(query, [urls[i]])),
      readPage: async (url) => {
        if (url === urls[1]) return { text: 'Fine.', readAt: READ_AT };
        throw new Error(`the site refused ${url}`);
      },
    });
  } finally {
    output.restore();
  }

  assert.equal(output.lines.length, 1);
  const { message, unread_pages, pages, error } = JSON.parse(output.lines[0]);
  assert.deepEqual([message, unread_pages, pages, error], ['pages could not be read', 2, 3, 'the site refused https://refused.example']);
});

test('a page without a word on it leaves the snippet to stand alone', async () => {
  const [search] = await researchSweep(['specs'], {
    search: async ([query]) => [serp(query, ['https://maker.example/spec'])],
    readPage: async () => ({ text: '[](https://maker.example/)\n\n', readAt: READ_AT }),
  });

  assert.equal(search.results[0].page, undefined);
});

test('page text in a sweep spends none of its characters on link addresses', async () => {
  const [search] = await researchSweep(['specs'], {
    search: async ([query]) => [serp(query, ['https://maker.example/spec'])],
    readPage: async () => ({
      text: '[Best headphones](https://maker.example/a/very/long/address) last [30 hours](https://maker.example/battery).',
      readAt: READ_AT,
    }),
  });

  assert.equal(search.results[0].page?.text, 'Best headphones last 30 hours.');
});

test('a sweep reads at most four pages at a time', async () => {
  const urls = Array.from({ length: 10 }, (_, i) => `https://page-${i}.example`);
  const pending: Array<() => void> = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const sweeping = researchSweep(['a', 'b', 'c', 'd', 'e'], {
    search: async (queries) => queries.map((query, i) => serp(query, urls.slice(i * 2, i * 2 + 2))),
    readPage: (url) => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      return new Promise((resolve) => {
        pending.push(() => {
          inFlight -= 1;
          resolve({ text: url, readAt: READ_AT });
        });
      });
    },
  });

  let released = 0;
  while (released < urls.length) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const batch = pending.splice(0);
    assert.ok(batch.length > 0, 'the sweep stalled with pages left to read');
    for (const release of batch) release();
    released += batch.length;
  }
  const searches = await sweeping;
  assert.equal(mostInFlight, 4);
  assert.deepEqual(searches.flatMap((s) => s.results.map((hit) => hit.page?.text)), urls);
});
