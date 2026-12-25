import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BET_TYPES,
  EMPTY_SELECTION,
  calculateBet,
  lineCount,
  selectionLimits,
  type Bet,
  type BetResult,
  type BetType,
  type PlaceTerms,
  type Selection,
} from '../lib/bet-calc.ts';
import { isBetTypePreset } from '../lib/bet-state.ts';
import { calculateDutch, type DutchResult } from '../lib/dutch-calc.ts';
import { calculateFlexi, type FlexiSelection } from '../lib/flexi-calc.ts';
import { formatMoney, formatPercent } from '../lib/format.ts';
import { calculateLay } from '../lib/lay-calc.ts';
import { betTypeChips, betTypeName } from '../lib/bet-view.ts';
import {
  CALCULATOR_PAGES,
  MAIN_CALCULATOR_SLUG,
  UnknownCalculatorPageError,
  calculatorPage,
  calculatorPagesFor,
  type CalculatorPage,
} from './calculators.ts';
import { EDITIONS, type EditionId } from './editions.ts';

const RESERVED_SLUGS = ['odds-calculator', 'lay-calculator', 'flexi-calculator', 'dutching-calculator'];
const UK_SYSTEM_BETS = new Set([
  'round-robin',
  'trixie',
  'patent',
  'yankee',
  'lucky-15',
  'super-yankee',
  'lucky-31',
  'heinz',
  'lucky-63',
  'super-heinz',
  'goliath',
]);

/** The typo spellings the keywords carry, which never reach a heading or body copy. */
const TYPO_SPELLINGS = [
  'calculater',
  'accumulater',
  'mulit',
  'luckey',
  'trixy',
  'pattent',
  'yankie',
  'hienz',
  'goliah',
  'roundrobin',
  'robbin',
  'convertor',
  'quadie',
  'accy',
];

const at = (page: CalculatorPage): string => `${page.slug} (${page.editions.join(', ')})`;

/** Every piece of a page's copy a reader sees, but its keywords and FAQ. */
function bodyCopy(page: CalculatorPage): string[] {
  return [
    page.title,
    page.heading,
    page.description,
    page.intro,
    ...page.explainers.flatMap((explainer) => [explainer.heading, ...explainer.cards.flatMap((card) => [card.title, card.body])]),
    ...(page.layout === 'hub' ? page.steps.flatMap((step) => [step.title, step.body]) : [page.summary, ...Object.values(page.reference)]),
  ];
}

const faqCopy = (page: CalculatorPage): string[] => page.faq.flatMap(({ question, answer }) => [question, answer]);

/** Everything on the page that names what it is for, keywords included. */
const allCopy = (page: CalculatorPage): string => [...bodyCopy(page), ...faqCopy(page), ...page.keywords, page.alsoSearchedAs].join('\n');

const sentences = (text: string): number => text.split(/[.?!](?:\s|$)/).filter((part) => part.trim() !== '').length;

test('every slug is unique on its edition', () => {
  for (const edition of EDITIONS) {
    const slugs = calculatorPagesFor(edition.id).map((page) => page.slug);
    assert.equal(new Set(slugs).size, slugs.length, edition.id);
  }
});

test('every page has a title, a heading, an intro, a description that fits a meta description, a FAQ and keywords', () => {
  for (const page of CALCULATOR_PAGES) {
    assert.ok(page.editions.length > 0, at(page));
    assert.ok(page.title.length > 0 && page.title.length <= 60, `${at(page)} title: ${page.title.length} characters`);
    assert.ok(page.description.length > 0 && page.description.length <= 160, `${at(page)} description: ${page.description.length} characters`);
    assert.ok(page.heading.length > 0 && page.intro.length > 0, at(page));
    for (const { question, answer } of page.faq) assert.ok(question.endsWith('?') && answer.length > 0, at(page));
    assert.ok(page.keywords.length > 0, at(page));
    assert.equal(page.alsoSearchedAs, page.keywords.join(' · '), at(page));
  }
});

test('each edition has one hub, its main bet calculator, and every other page is a bet-type page', () => {
  for (const edition of EDITIONS) {
    const hubs = calculatorPagesFor(edition.id).filter((page) => page.layout === 'hub');
    assert.deepEqual(
      hubs.map((page) => page.slug),
      [MAIN_CALCULATOR_SLUG],
      edition.id,
    );
  }
  for (const page of CALCULATOR_PAGES) {
    assert.equal(page.layout === 'hub', page.slug === MAIN_CALCULATOR_SLUG, at(page));
  }
});

test('a hub leads with Bet Calculator, explains why to use it and walks through six steps', () => {
  for (const edition of EDITIONS) {
    const hub = calculatorPage(edition.id, MAIN_CALCULATOR_SLUG);
    assert.equal(hub.layout, 'hub');
    if (hub.layout !== 'hub') continue;
    assert.ok(hub.title.startsWith('Bet Calculator - '), hub.title);
    assert.ok(hub.heading.startsWith('Bet Calculator: '), hub.heading);
    assert.equal(hub.steps.length, 6, edition.id);
    assert.match(hub.explainers[0]?.heading ?? '', /^Why use /);
    assert.ok(hub.related.length >= 3, edition.id);
  }
});

test('the hub steps name the calculator\'s own controls', () => {
  const controls = (edition: EditionId): string => {
    const hub = calculatorPage(edition, MAIN_CALCULATOR_SLUG);
    return hub.layout === 'hub' ? hub.steps.map((step) => step.body).join(' ') : '';
  };
  for (const edition of EDITIONS) {
    for (const control of ['Bet type', 'Per line', 'Total', 'Each way', 'Add selection', 'Won', 'Placed', 'Lost', 'Void', 'Dead heat', 'How this was worked out', 'Copy link']) {
      assert.ok(controls(edition.id).includes(control), `${edition.id}: ${control}`);
    }
  }
  assert.match(controls('global'), /Rule 4/);
  assert.match(controls('au'), /Deductions/);
  assert.match(controls('au'), /Place price/);
});

test('the hub steps name only bet type chips their own edition shows', () => {
  const everyBetTypeName = new Set(EDITIONS.flatMap((edition) => BET_TYPES.map((type) => betTypeName(type, edition.id))));
  for (const edition of EDITIONS) {
    const hub = calculatorPage(edition.id, MAIN_CALCULATOR_SLUG);
    const steps = hub.layout === 'hub' ? hub.steps.map((step) => step.body).join(' ') : '';
    const chips = new Set(betTypeChips(edition.id).map((chip) => chip.label));
    for (const name of everyBetTypeName) {
      if (new RegExp(`\\b${name}\\b`).test(steps)) assert.ok(chips.has(name), `${edition.id} steps name a ${name} chip`);
    }
  }
});

test('a bet-type page is headed by its calculator\'s name, with a short intro, a one or two sentence summary and four FAQs', () => {
  for (const page of CALCULATOR_PAGES) {
    if (page.layout !== 'bet-type') continue;
    assert.equal(page.heading, page.title.split(' - ')[0], at(page));
    assert.ok(page.intro.length >= 100 && page.intro.length <= 320, `${at(page)} intro: ${page.intro.length} characters`);
    assert.ok([1, 2].includes(sentences(page.summary)), `${at(page)} summary: ${page.summary}`);
    assert.equal(page.faq.length, 4, at(page));
    assert.match(page.faq[0].question, /^What (is|are) /, `${at(page)} opens on what the bet is`);
    assert.match(page.faq[1].question, /^How (is|are|do I) /, `${at(page)} then how it is worked out`);
    assert.match(page.faq[2].question, /pros and cons|best/, `${at(page)} then its pros and cons`);
  }
});

test('every bet-type page links 3 or 4 other bet-type pages on each of its editions', () => {
  for (const page of CALCULATOR_PAGES) {
    if (page.layout === 'bet-type') assert.ok(page.related.length >= 3 && page.related.length <= 4, at(page));
    assert.equal(new Set(page.related).size, page.related.length, at(page));
    assert.ok(!page.related.includes(page.slug), at(page));
    for (const edition of page.editions) {
      for (const slug of page.related) assert.equal(calculatorPage(edition, slug).layout, 'bet-type', `${at(page)} links ${slug}`);
    }
  }
});

test('the bet-type table counts agree with the bet maths', () => {
  for (const page of CALCULATOR_PAGES) {
    if (page.layout !== 'bet-type' || page.preset === null || !isBetTypePreset(page.preset) || page.preset.type === 'same-game-multi') continue;
    const { min, max } = selectionLimits(page.preset.type);
    assert.equal(page.reference.selections, min === max ? `${min}` : `${min} to ${max}`, at(page));
    if (min === max) assert.equal(page.reference.bets, `${lineCount(page.preset.type, min)}`, at(page));
  }
  const bets = (slug: string): string => {
    const page = calculatorPage('global', slug);
    return page.layout === 'bet-type' ? page.reference.bets : '';
  };
  assert.equal(bets('accumulator-calculator'), '1');
  assert.equal(bets('each-way-calculator'), '2 per selection');
});

test('the Global hub targets its search terms and asks the questions punters search', () => {
  const hub = calculatorPage('global', MAIN_CALCULATOR_SLUG);
  const copy = allCopy(hub).toLowerCase();
  for (const term of ['bet calculator', 'betting calculator', 'betting odds calculator', 'betting winnings calculator', 'odds payout calculator']) {
    assert.ok(copy.includes(term), term);
  }
  const questions = hub.faq.map((item) => item.question);
  for (const question of ['How much will my bet win?', 'How do I work out a bet?', 'How much does my bet pay?', 'How much did I win on my bet?']) {
    assert.ok(questions.includes(question), question);
  }
  for (const bet of ['Trixie', 'Lucky 15', 'Lucky 31', 'Lucky 63', 'Goliath']) assert.ok(hub.intro.includes(bet), bet);
});

test('the AU hub targets multi and same game multi searches, and no AU page leads with acca or Lucky 15', () => {
  const copy = allCopy(calculatorPage('au', MAIN_CALCULATOR_SLUG)).toLowerCase();
  for (const term of ['bet calculator', 'multi calculator', 'multi bet calculator', 'same game multi calculator', 'sgm calculator']) {
    assert.ok(copy.includes(term), term);
  }
  for (const page of calculatorPagesFor('au')) {
    for (const text of [page.title, page.heading, page.description, page.intro]) {
      assert.doesNotMatch(text, /\bacca\b|accumulator|lucky 15/i, at(page));
    }
  }
});

test('the Global bet-type pages carry their confirmed search terms', () => {
  const targets: Readonly<Record<string, readonly string[]>> = {
    'odds-calculator': ['odds calculator', 'sports odds calculator'],
    'lucky-15-calculator': ['lucky 15 calculator', 'lucky 15 bet calculator'],
    'each-way-calculator': ['each way calculator', 'bet calculator each way'],
    'round-robin-calculator': ['round robin calculator'],
    'trixie-calculator': ['trixie calculator', 'trixie bet calculator'],
    'patent-calculator': ['patent calculator', 'patent bet calculator'],
    'yankee-calculator': ['yankee calculator', 'yankee bet calculator'],
    'lucky-31-calculator': ['lucky 31 calculator', 'lucky 31 bet calculator'],
    'lucky-63-calculator': ['lucky 63 calculator', 'lucky 63 bet calculator'],
    'single-calculator': ['single calculator', 'single bet calculator'],
  };
  for (const [slug, terms] of Object.entries(targets)) {
    const copy = allCopy(calculatorPage('global', slug)).toLowerCase();
    for (const term of terms) assert.ok(copy.includes(term), `${slug}: ${term}`);
  }
});

test('the each way and Lucky 15 pages explain deductions in their edition\'s units, taken before a dead heat', () => {
  const explained = (edition: EditionId, slug: string): string =>
    calculatorPage(edition, slug)
      .explainers.flatMap((explainer) => explainer.cards.map((card) => card.body))
      .join(' ');
  for (const slug of ['each-way-calculator', 'lucky-15-calculator']) {
    const text = explained('global', slug);
    assert.match(text, /Rule 4/, slug);
    assert.match(text, /pence in the pound/, slug);
    assert.match(text, /Rule 4 is taken first, then the dead heat/, slug);
  }
  const au = explained('au', 'each-way-calculator');
  assert.match(au, /cents in the dollar/);
  assert.match(au, /deduction comes off first, then the dead heat/);
  assert.doesNotMatch(au, /Rule 4|pence/);
});

test('typo spellings stay in the keywords and never reach a heading or body copy', () => {
  const keywords = CALCULATOR_PAGES.flatMap((page) => page.keywords).join(' ');
  for (const typo of ['calculater', 'accumulater', 'mulit', 'luckey', 'convertor']) assert.ok(keywords.includes(typo), typo);
  for (const page of CALCULATOR_PAGES) {
    const copy = [...bodyCopy(page), ...faqCopy(page)].join(' ').toLowerCase();
    for (const typo of TYPO_SPELLINGS) assert.ok(!copy.includes(typo), `${at(page)}: ${typo}`);
  }
});

test('Lucky 15 is the lead Global landing page after the main calculator', () => {
  assert.deepEqual(
    calculatorPagesFor('global').slice(0, 2).map((page) => page.slug),
    ['bet-calculator', 'lucky-15-calculator'],
  );
});

test('bet pages preset a bet type, dutching pages a dutching start and every other kind none', () => {
  for (const page of CALCULATOR_PAGES) {
    if (page.kind === 'bet') assert.ok(page.preset && isBetTypePreset(page.preset) && BET_TYPES.includes(page.preset.type), page.slug);
    else if (page.kind === 'dutching') assert.equal(page.preset?.type, 'dutching', page.slug);
    else assert.equal(page.preset, null, page.slug);
  }
});

test('the odds, lay, flexi and dutching calculators have their reserved slugs, kinds and editions', () => {
  assert.deepEqual(
    EDITIONS.map((edition) =>
      calculatorPagesFor(edition.id)
        .filter((page) => page.kind !== 'bet')
        .map(({ slug, kind }) => `${edition.id} ${slug} ${kind}`),
    ),
    [
      ['au odds-calculator odds-converter', 'au lay-calculator lay', 'au flexi-calculator exotics', 'au dutching-calculator dutching'],
      ['global odds-calculator odds-converter', 'global lay-calculator lay', 'global dutching-calculator dutching'],
    ],
  );
  for (const page of CALCULATOR_PAGES.filter((candidate) => candidate.kind === 'bet')) {
    assert.ok(!RESERVED_SLUGS.includes(page.slug), page.slug);
  }
});

test('the Trixie, Patent, Yankee, Lucky 31, Lucky 63 and Single pages are Global only and open on their own bet', () => {
  const pages: Readonly<Record<string, BetType>> = {
    'trixie-calculator': 'trixie',
    'patent-calculator': 'patent',
    'yankee-calculator': 'yankee',
    'lucky-31-calculator': 'lucky-31',
    'lucky-63-calculator': 'lucky-63',
    'single-calculator': 'single',
  };
  for (const [slug, type] of Object.entries(pages)) {
    const page = calculatorPage('global', slug);
    assert.deepEqual(page.editions, ['global'], slug);
    assert.deepEqual(page.preset, { type, eachWay: false }, slug);
    assert.equal(page.layout, 'bet-type', slug);
    assert.ok(!calculatorPagesFor('au').some((candidate) => candidate.slug === slug), slug);
  }
});

test('the AU edition has no pages for UK system bets', () => {
  for (const page of calculatorPagesFor('au')) {
    assert.ok(!(page.preset && UK_SYSTEM_BETS.has(page.preset.type)), page.slug);
  }
});

test('the lay calculator never promises a result and names no exchange or bookmaker', () => {
  for (const edition of EDITIONS) {
    const lay = calculatorPage(edition.id, 'lay-calculator');
    const copy = allCopy(lay).toLowerCase();
    for (const phrase of ['risk-free', 'risk free', 'guaranteed', 'sure profit', 'betfair', 'smarkets', 'matchbook', 'betdaq']) {
      assert.ok(!copy.includes(phrase), `${edition.id}: ${phrase}`);
    }
  }
});

test('the flexi calculator calls its return an estimate', () => {
  const flexi = calculatorPage('au', 'flexi-calculator');
  assert.match(flexi.description, /estimated return/);
  for (const bet of ['trifecta', 'first four', 'quaddie']) assert.match(flexi.title.toLowerCase(), new RegExp(bet));
});

test('asking for a page an edition does not have throws', () => {
  assert.throws(() => calculatorPage('au', 'flexi-calculator-x'), {
    name: 'UnknownCalculatorPageError',
    message: "PunterGang has no 'flexi-calculator-x' calculator on the au edition",
  });
  assert.throws(() => calculatorPage('global', 'flexi-calculator'), (error) => {
    assert.ok(error instanceof UnknownCalculatorPageError);
    assert.equal(error.edition, 'global');
    assert.equal(error.slug, 'flexi-calculator');
    return true;
  });
  assert.equal(calculatorPage('global', 'lay-calculator').kind, 'lay');
});

// ---- [peakodds.calculator-copy]: every FAQ money figure, worked out by the calculator maths ----

type Settled = Extract<BetResult, { status: 'settled' }>;

interface BetOptions {
  readonly eachWay?: PlaceTerms;
  readonly stakeIs?: Bet['stakeIs'];
}

const pick = (odds: string, extra: Partial<Selection> = {}): Selection => ({ ...EMPTY_SELECTION, odds, ...extra });
const lost = (odds: string): Selection => pick(odds, { outcome: 'lost' });
const winners = (count: number, odds: string): Selection[] => Array.from({ length: count }, () => pick(odds));
const losers = (count: number, odds: string): Selection[] => Array.from({ length: count }, () => lost(odds));
const QUARTER: PlaceTerms = { kind: 'fraction', fraction: '1/4' };
const FIFTH: PlaceTerms = { kind: 'fraction', fraction: '1/5' };
const PLACE_PRICE: PlaceTerms = { kind: 'price' };

function bet(edition: EditionId, type: BetType, stake: string, selections: readonly Selection[], options: BetOptions = {}): Bet {
  return {
    edition,
    type,
    stake,
    stakeIs: options.stakeIs ?? 'per-line',
    eachWay: options.eachWay !== undefined,
    placeTerms: options.eachWay ?? null,
    selections,
    bonus: null,
  };
}

function settle(...args: Parameters<typeof bet>): Settled {
  const result = calculateBet(bet(...args));
  if (result.status !== 'settled') throw new Error(`The example bet did not settle: ${result.status}`);
  return result;
}

/** The total stake on a bet, which needs no place terms or results. */
function totalStake(...args: Parameters<typeof bet>): number {
  const stake = calculateBet(bet(...args)).stake;
  if (!stake) throw new Error('The example bet has no stake');
  return stake.total;
}

/** The returns of each group of lines, such as Singles or 4-folds, in the order the working lists them. */
function groupReturns(result: Settled): number[] {
  const groups = new Map<string, number>();
  for (const line of result.lines) groups.set(line.group, (groups.get(line.group) ?? 0) + line.return);
  return [...groups.values()];
}

/** The combined odds of a one-line bet, as its working writes the product. */
function combinedOdds(result: Settled): string {
  const product = /= ([\d.]+), /.exec(result.lines[0].parts[0].text)?.[1];
  if (!product) throw new Error(`No combined odds in ${result.lines[0].parts[0].text}`);
  return product;
}

/** An FAQ's money example: the amounts it takes as given and the ones the maths gives it, and any other figures it must show. */
interface FaqExample {
  readonly inputs: readonly number[];
  readonly figures: readonly number[];
  readonly phrases?: readonly string[];
}

/** By edition, slug and question: the example each FAQ with money in it works through. */
const FAQ_EXAMPLES: Readonly<Record<string, () => FaqExample>> = {
  'au bet-calculator How much will my bet win?': () => {
    const result = settle('au', 'single', '10', [pick('3.50')]);
    return { inputs: [10], figures: [result.totalReturn, result.profit] };
  },
  'au bet-calculator How do I work out a multi?': () => {
    const result = settle('au', 'multi', '20', [pick('2.00'), pick('2.50'), pick('1.60')]);
    return { inputs: [20], figures: [result.totalReturn, result.profit], phrases: [`combined odds of ${combinedOdds(result)}`] };
  },
  'au bet-calculator How does the same game multi calculator work?': () => {
    const result = settle('au', 'same-game-multi', '10', [pick('6.50')]);
    return { inputs: [10], figures: [result.totalReturn, result.profit] };
  },
  'au bet-calculator How is an each way bet worked out?': () => {
    const won = settle('au', 'single', '10', [pick('5.00', { placeOdds: '1.80' })], { eachWay: PLACE_PRICE });
    const placed = settle('au', 'single', '10', [pick('5.00', { placeOdds: '1.80', outcome: 'placed' })], { eachWay: PLACE_PRICE });
    return { inputs: [10], figures: [won.stake.total, won.totalReturn, placed.totalReturn, -placed.profit] };
  },
  'au bet-calculator How are win and place deductions taken?': () => {
    const full = settle('au', 'single', '10', [pick('6.00')]);
    const deducted = settle('au', 'single', '10', [pick('6.00', { winDeduction: 20 })]);
    return { inputs: [10], figures: [full.totalReturn, deducted.totalReturn] };
  },
  'au bet-calculator What happens in a dead heat?': () => {
    const tied = settle('au', 'single', '10', [pick('5.00', { outcome: 'dead-heat', deadHeatRunners: 2 })]);
    const won = settle('au', 'single', '10', [pick('5.00')]);
    return { inputs: [10], figures: [tied.totalReturn, won.totalReturn] };
  },
  'au bet-calculator How does a flexi bet work?': () => flexiExample({ kind: 'boxed', places: 3, box: [1, 2, 3, 4] }, 12, 80, 24),
  'global bet-calculator How much will my bet win?': () => {
    const result = settle('global', 'single', '10', [pick('5/2')]);
    return { inputs: [10], figures: [result.totalReturn, result.profit] };
  },
  'global bet-calculator How do I work out a bet?': () => {
    const result = settle('global', 'single', '20', [pick('6/4')]);
    return { inputs: [20], figures: [result.totalReturn, result.profit] };
  },
  'global bet-calculator How much does my bet pay?': () => {
    const result = settle('global', 'single', '8', [pick('6/4')]);
    return { inputs: [8], figures: [result.profit, result.totalReturn] };
  },
  'global bet-calculator How much did I win on my bet?': () => {
    const result = settle('global', 'single', '15', [pick('2/1')]);
    return { inputs: [15], figures: [result.totalReturn, result.profit] };
  },
  'global bet-calculator How do I work out an accumulator?': () => {
    const result = settle('global', 'multi', '10', [pick('2.00'), pick('3.00'), pick('1.50')]);
    return { inputs: [10], figures: [result.totalReturn, result.profit], phrases: [`combined odds of ${combinedOdds(result)}`] };
  },
  'global bet-calculator How is an each way bet worked out?': () => {
    const won = settle('global', 'single', '10', [pick('4/1')], { eachWay: QUARTER });
    const placed = settle('global', 'single', '10', [pick('4/1', { outcome: 'placed' })], { eachWay: QUARTER });
    assert.equal(placed.profit, 0, 'a placed selection breaks even');
    return { inputs: [10], figures: [won.stake.total, won.totalReturn, won.profit, placed.totalReturn] };
  },
  'global bet-calculator How is Rule 4 worked out?': () => {
    const full = settle('global', 'single', '10', [pick('3/1')]);
    const deducted = settle('global', 'single', '10', [pick('3/1', { winDeduction: 25, placeDeduction: 25 })]);
    return { inputs: [10], figures: [full.profit, deducted.profit, deducted.totalReturn] };
  },
  'global bet-calculator What does a Lucky 15 cost?': () => ({
    inputs: [1],
    figures: [
      totalStake('global', 'lucky-15', '1', winners(4, '2.00')),
      totalStake('global', 'lucky-15', '1', winners(4, '2.00'), { eachWay: QUARTER }),
    ],
  }),
  'global lucky-15-calculator How is a Lucky 15 worked out?': () => {
    const result = settle('global', 'lucky-15', '1', [pick('2.00'), pick('3.00'), pick('4.00'), pick('5.00')]);
    return { inputs: [1], figures: [result.stake.total, ...groupReturns(result), result.totalReturn, result.profit] };
  },
  'global lucky-15-calculator What are the pros and cons of a Lucky 15?': () => {
    const result = settle('global', 'lucky-15', '1', [lost('2.00'), lost('3.00'), lost('4.00'), pick('5.00')]);
    return { inputs: [1], figures: [result.totalReturn, -result.profit] };
  },
  'global lucky-15-calculator What is the total stake on a Lucky 15?': () => ({
    inputs: [2],
    figures: [totalStake('global', 'lucky-15', '2', winners(4, '2.00'), { eachWay: QUARTER })],
  }),
  'global single-calculator How is a single bet worked out?': () => {
    const result = settle('global', 'single', '10', [pick('7/2')]);
    return { inputs: [10], figures: [result.totalReturn, result.profit] };
  },
  'global single-calculator What are the pros and cons of a single bet?': () => {
    const result = settle('global', 'single', '5', [lost('2.00'), pick('3.00')]);
    return { inputs: [5], figures: [result.stake.total, result.totalReturn] };
  },
  'global single-calculator What happens to my single if the selection is a non-runner?': () => {
    const result = settle('global', 'single', '10', [pick('7/2', { outcome: 'void' })]);
    return { inputs: [10], figures: [result.totalReturn] };
  },
  'au multi-calculator How is a multi worked out?': () => {
    const result = settle('au', 'multi', '10', [pick('1.90'), pick('2.20'), pick('3.00')]);
    return { inputs: [10], figures: [result.totalReturn, result.profit], phrases: [`combined odds of ${combinedOdds(result)}`] };
  },
  'au multi-calculator What happens if a leg of my multi is scratched?': () => {
    const result = settle('au', 'multi', '10', [pick('1.90'), pick('2.20', { outcome: 'void' }), pick('3.00')]);
    return { inputs: [], figures: [result.totalReturn] };
  },
  'au same-game-multi-calculator How is a same game multi worked out?': () => {
    const result = settle('au', 'same-game-multi', '10', [pick('6.50')]);
    return { inputs: [10], figures: [result.totalReturn, result.profit] };
  },
  'au same-game-multi-calculator Why not multiply the odds of each leg?': () => {
    const result = settle('au', 'same-game-multi', '10', [pick('6.50', { outcome: 'void' })]);
    return { inputs: [], figures: [result.totalReturn] };
  },
  'au each-way-calculator What is an each way bet?': () => ({
    inputs: [10],
    figures: [totalStake('au', 'single', '10', [pick('6.00', { placeOdds: '2.20' })], { eachWay: PLACE_PRICE })],
  }),
  'au each-way-calculator How is an each way bet worked out?': () => {
    const won = settle('au', 'single', '10', [pick('6.00', { placeOdds: '2.20' })], { eachWay: PLACE_PRICE });
    const placed = settle('au', 'single', '10', [pick('6.00', { placeOdds: '2.20', outcome: 'placed' })], { eachWay: PLACE_PRICE });
    const [win, place] = won.lines[0].parts;
    return {
      inputs: [10],
      figures: [won.stake.total, win.return, place.return, won.totalReturn, won.profit, placed.totalReturn, placed.profit],
    };
  },
  'au each-way-calculator How do deductions and dead heats change an each way bet?': () => {
    const deductions = { placeOdds: '2.20', winDeduction: 15, placeDeduction: 5 };
    const won = settle('au', 'single', '10', [pick('6.00', deductions)], { eachWay: PLACE_PRICE });
    const tied = settle('au', 'single', '10', [pick('6.00', { ...deductions, outcome: 'dead-heat', deadHeatRunners: 2 })], {
      eachWay: PLACE_PRICE,
    });
    return { inputs: [10], figures: [won.totalReturn, tied.totalReturn] };
  },
  'global each-way-calculator What is an each way bet?': () => ({
    inputs: [10],
    figures: [totalStake('global', 'single', '10', [pick('6/1')], { eachWay: FIFTH })],
  }),
  'global each-way-calculator How is an each way bet worked out?': () => {
    const won = settle('global', 'single', '10', [pick('6/1')], { eachWay: FIFTH });
    const placed = settle('global', 'single', '10', [pick('6/1', { outcome: 'placed' })], { eachWay: FIFTH });
    const [win, place] = won.lines[0].parts;
    return {
      inputs: [10],
      figures: [won.stake.total, win.return, place.return, won.totalReturn, won.profit, placed.totalReturn, placed.profit],
    };
  },
  'global each-way-calculator How do Rule 4 and a dead heat change an each way bet?': () => {
    const won = settle('global', 'single', '10', [pick('6/1', { winDeduction: 15, placeDeduction: 15 })], { eachWay: FIFTH });
    const tied = settle(
      'global',
      'single',
      '10',
      [pick('6/1', { winDeduction: 15, placeDeduction: 15, outcome: 'dead-heat', deadHeatRunners: 2 })],
      { eachWay: FIFTH },
    );
    return { inputs: [10], figures: [won.totalReturn, tied.totalReturn] };
  },
  'global accumulator-calculator How is an accumulator worked out?': () => {
    const result = settle('global', 'multi', '5', [pick('2.00'), pick('1.50'), pick('3.00'), pick('2.20')]);
    return { inputs: [5], figures: [result.totalReturn, result.profit], phrases: [`combined odds of ${combinedOdds(result)}`] };
  },
  'global accumulator-calculator What happens if a selection in my accumulator is a non-runner?': () => {
    const result = settle('global', 'multi', '5', [pick('2.00'), pick('1.50'), pick('3.00', { outcome: 'void' }), pick('2.20')]);
    return { inputs: [], figures: [result.totalReturn], phrases: [`combined odds of ${combinedOdds(result)}`] };
  },
  'global doubles-calculator How are doubles worked out?': () => {
    const result = settle('global', 'doubles', '2', [pick('2.00'), pick('3.00'), pick('4.00')]);
    return {
      inputs: [2],
      figures: [result.stake.total, ...result.lines.map((line) => line.return), result.totalReturn, result.profit],
    };
  },
  'global doubles-calculator What does one loser do to a doubles bet?': () => {
    const result = settle('global', 'doubles', '2', [pick('2.00'), lost('3.00'), pick('4.00')]);
    return { inputs: [], figures: [result.totalReturn, result.profit] };
  },
  'global trebles-calculator How are trebles worked out?': () => {
    const result = settle('global', 'trebles', '1', [pick('2.00'), pick('3.00'), pick('4.00'), pick('5.00')]);
    return {
      inputs: [1],
      figures: [result.stake.total, ...result.lines.map((line) => line.return), result.totalReturn, result.profit],
    };
  },
  'global trebles-calculator What does one loser do to a trebles bet?': () => {
    const result = settle('global', 'trebles', '1', [pick('2.00'), pick('3.00'), pick('4.00'), lost('5.00')]);
    return { inputs: [], figures: [result.totalReturn, result.profit] };
  },
  'global round-robin-calculator How is a round robin worked out?': () => {
    const result = settle('global', 'round-robin', '1', [pick('2.00'), pick('3.00'), pick('4.00')]);
    return { inputs: [1], figures: [result.stake.total, ...groupReturns(result), result.totalReturn, result.profit] };
  },
  'global round-robin-calculator What are the pros and cons of a round robin?': () => {
    const result = settle('global', 'round-robin', '1', [lost('2.00'), lost('3.00'), pick('4.00')]);
    return { inputs: [1], figures: [result.totalReturn, -result.profit] };
  },
  'global trixie-calculator How is a Trixie worked out?': () => {
    const result = settle('global', 'trixie', '1', [pick('2.00'), pick('3.00'), pick('4.00')]);
    return { inputs: [1], figures: [result.stake.total, ...groupReturns(result), result.totalReturn, result.profit] };
  },
  'global trixie-calculator What are the pros and cons of a Trixie?': () => {
    const result = settle('global', 'trixie', '1', [pick('2.00'), pick('3.00'), lost('4.00')]);
    return { inputs: [1], figures: [result.totalReturn, result.profit] };
  },
  'global patent-calculator How is a Patent worked out?': () => {
    const result = settle('global', 'patent', '1', [pick('2.00'), pick('3.00'), pick('4.00')]);
    return { inputs: [1], figures: [result.stake.total, ...groupReturns(result), result.totalReturn, result.profit] };
  },
  'global patent-calculator What are the pros and cons of a Patent?': () => {
    const result = settle('global', 'patent', '1', [lost('2.00'), lost('3.00'), pick('4.00')]);
    return { inputs: [1], figures: [result.totalReturn, -result.profit] };
  },
  'global patent-calculator How much does a Patent cost each way?': () => ({
    inputs: [1],
    figures: [totalStake('global', 'patent', '1', winners(3, '2.00'), { eachWay: QUARTER })],
  }),
  'global yankee-calculator How is a Yankee worked out?': () => {
    const result = settle('global', 'yankee', '1', [pick('2.00'), pick('3.00'), pick('4.00'), pick('5.00')]);
    return { inputs: [1], figures: [result.stake.total, ...groupReturns(result), result.totalReturn, result.profit] };
  },
  'global yankee-calculator What are the pros and cons of a Yankee?': () => {
    const result = settle('global', 'yankee', '1', [lost('2.00'), lost('3.00'), pick('4.00'), pick('5.00')]);
    return { inputs: [1], figures: [result.totalReturn, result.profit] };
  },
  'global super-yankee-calculator How is a Super Yankee worked out?': () => {
    const result = settle('global', 'super-yankee', '1', winners(5, '2.00'));
    return { inputs: [1], figures: [result.stake.total, ...groupReturns(result), result.totalReturn, result.profit] };
  },
  'global super-yankee-calculator What are the pros and cons of a Super Yankee?': () => {
    const result = settle('global', 'super-yankee', '1', [...winners(2, '3.00'), ...losers(3, '2.00')]);
    return { inputs: [1], figures: [result.totalReturn, -result.profit] };
  },
  'global super-yankee-calculator How much does a Super Yankee cost each way?': () => ({
    inputs: [1],
    figures: [totalStake('global', 'super-yankee', '1', winners(5, '2.00'), { eachWay: QUARTER })],
  }),
  'global lucky-31-calculator How is a Lucky 31 worked out?': () => {
    const result = settle('global', 'lucky-31', '1', winners(5, '2.00'));
    return { inputs: [1], figures: [result.stake.total, ...groupReturns(result), result.totalReturn, result.profit] };
  },
  'global lucky-31-calculator What are the pros and cons of a Lucky 31?': () => {
    const result = settle('global', 'lucky-31', '1', [pick('6.00'), ...losers(4, '2.00')]);
    return { inputs: [1], figures: [result.totalReturn, -result.profit] };
  },
  'global heinz-calculator How is a Heinz worked out?': () => {
    const result = settle('global', 'heinz', '1', winners(6, '2.00'));
    return { inputs: [1], figures: [result.stake.total, result.totalReturn, result.profit] };
  },
  'global heinz-calculator What are the pros and cons of a Heinz?': () => {
    const result = settle('global', 'heinz', '1', [...winners(2, '3.00'), ...losers(4, '2.00')]);
    return { inputs: [1], figures: [result.totalReturn, -result.profit] };
  },
  'global heinz-calculator How much does a Heinz cost each way?': () => ({
    inputs: [1],
    figures: [totalStake('global', 'heinz', '1', winners(6, '2.00'), { eachWay: QUARTER })],
  }),
  'global lucky-63-calculator How is a Lucky 63 worked out?': () => {
    const result = settle('global', 'lucky-63', '1', winners(6, '2.00'));
    return { inputs: [1], figures: [result.stake.total, result.totalReturn, result.profit] };
  },
  'global lucky-63-calculator What are the pros and cons of a Lucky 63?': () => {
    const result = settle('global', 'lucky-63', '1', [pick('6.00'), ...losers(5, '2.00')]);
    return { inputs: [1], figures: [result.totalReturn, -result.profit] };
  },
  'global super-heinz-calculator How is a Super Heinz worked out?': () => {
    const result = settle('global', 'super-heinz', '1', winners(7, '2.00'));
    return { inputs: [1], figures: [result.stake.total, result.totalReturn, result.profit] };
  },
  'global super-heinz-calculator What are the pros and cons of a Super Heinz?': () => {
    const result = settle('global', 'super-heinz', '1', [...winners(3, '3.00'), ...losers(4, '2.00')]);
    return { inputs: [1], figures: [result.totalReturn, -result.profit] };
  },
  'global goliath-calculator How is a Goliath worked out?': () => {
    const result = settle('global', 'goliath', '1', winners(8, '2.00'));
    return { inputs: [1], figures: [result.stake.total, result.totalReturn, result.profit] };
  },
  'global goliath-calculator What are the pros and cons of a Goliath?': () => {
    const result = settle('global', 'goliath', '1', [...winners(3, '3.00'), ...losers(5, '2.00')]);
    return { inputs: [1], figures: [result.totalReturn, -result.profit] };
  },
  'au odds-calculator How do I convert odds and work out a return?': () => oddsExample('au', '3.50'),
  'global odds-calculator How do I convert odds and work out a return?': () => oddsExample('global', '5/2'),
  'au lay-calculator How is the lay stake worked out?': () => layExample(),
  'global lay-calculator How is the lay stake worked out?': () => layExample(),
  'au flexi-calculator What is a flexi bet?': () => ({ inputs: [1], figures: [] }),
  'au flexi-calculator How is a flexi bet worked out?': () => flexiExample({ kind: 'legs', legs: [[1, 2, 3], [1, 2, 3], [1, 2], [1]] }, 9, 120, 18),
  ...dutchingExamples('au', ['2.50', '4.00', '5.00'], ['1.80', '2.00']),
  ...dutchingExamples('global', ['6/4', '3/1', '4/1'], ['4/5', 'evens']),
};

function dutch(stake: string, odds: readonly string[]): DutchResult {
  const outcome = calculateDutch({ stake, odds });
  if (!outcome.ok) throw new Error(`The example dutch has no figures: ${JSON.stringify(outcome.issues)}`);
  return outcome.result;
}

/** The dutching FAQs on `edition`: 85 split across `odds`, and 100 across `over`, whose combined chance is over 100%. */
function dutchingExamples(edition: EditionId, odds: readonly string[], over: readonly string[]): Record<string, () => FaqExample> {
  const key = (question: string): string => `${edition} dutching-calculator ${question}`;
  const split = (): DutchResult => dutch('85', odds);
  return {
    [key('What is dutching?')]: () => ({ inputs: [85], figures: [split().lossIfNoneWin] }),
    [key('How is a dutching stake split?')]: () => {
      const result = split();
      return {
        inputs: [85],
        figures: [...result.selections.map((selection) => selection.stake), result.lowestReturn, result.lowestProfit],
        phrases: [`on ${odds.join(', ').replace(/, ([^,]+)$/, ' and $1')} splits into`],
      };
    },
    [key('What are the pros and cons of dutching?')]: () => ({ inputs: [85], figures: [split().lossIfNoneWin] }),
    [key('How can I tell if dutching can make a profit?')]: () => {
      const result = dutch('100', over);
      assert.ok(result.noProfit, `${edition}: the over-100% example must make no profit`);
      return {
        inputs: [100],
        figures: result.selections.map((selection) => selection.return),
        phrases: [`adds up to ${formatPercent(split().combinedChance)}`, `on ${over.join(' and ')} returns`],
      };
    },
  };
}

/** £10 or $10 at `price` and at +250, the same price, which returns the same. */
function oddsExample(edition: EditionId, price: string): FaqExample {
  const result = settle(edition, 'single', '10', [pick(price)]);
  assert.equal(settle(edition, 'single', '10', [pick('+250')]).totalReturn, result.totalReturn, '+250 is the same price');
  return { inputs: [10], figures: [result.totalReturn, result.profit] };
}

function layExample(): FaqExample {
  const lay = calculateLay({ backStake: 10, backOdds: 3, layOdds: 3.2, commissionPercent: 2 });
  return { inputs: [10], figures: [lay.layStake, lay.liability, -lay.ifBackWins, -lay.ifBackLoses] };
}

function flexiExample(selection: FlexiSelection, outlay: number, dividend: number, combinations: number): FaqExample {
  const result = calculateFlexi({ selection, outlay: String(outlay), dividend: String(dividend) });
  if (result.count.status !== 'counted' || !result.flexi || result.estimatedReturn === null) throw new Error('The example flexi did not count');
  assert.equal(result.count.combinations, combinations);
  return {
    inputs: [outlay, dividend, 1],
    figures: [result.estimatedReturn],
    phrases: [`${combinations}`, `${formatPercent(result.flexi.percent)} flexi`],
  };
}

const MONEY = /[£$](\d[\d,]*(?:\.\d+)?)/g;
const amountsIn = (text: string): number[] => [...text.matchAll(MONEY)].map((match) => Number(match[1].replaceAll(',', '')));

test('[peakodds.calculator-copy] every FAQ money example shows the figures the calculator maths gives', () => {
  for (const [key, example] of Object.entries(FAQ_EXAMPLES)) {
    const [edition, slug, ...question] = key.split(' ') as [EditionId, string, ...string[]];
    const faq = calculatorPage(edition, slug).faq.find((item) => item.question === question.join(' '));
    assert.ok(faq, `[peakodds.calculator-copy] ${key} is no FAQ in data/calculators.ts`);
    const { figures, phrases = [] } = example();
    for (const figure of figures) {
      const shown = formatMoney(figure, edition);
      assert.ok(faq.answer.includes(shown), `[peakodds.calculator-copy] ${key} should show ${shown}: ${faq.answer}`);
    }
    for (const phrase of phrases) assert.ok(faq.answer.includes(phrase), `[peakodds.calculator-copy] ${key} should say '${phrase}'`);
  }
});

test('[peakodds.calculator-copy] no FAQ shows money the pinned example does not give, and no other copy shows money', () => {
  for (const page of CALCULATOR_PAGES) {
    assert.deepEqual(bodyCopy(page).flatMap(amountsIn), [], `[peakodds.calculator-copy] ${at(page)} shows money outside its FAQ`);
    for (const edition of page.editions) {
      for (const { question, answer } of page.faq) {
        const key = `${edition} ${page.slug} ${question}`;
        const amounts = [...amountsIn(question), ...amountsIn(answer)];
        const example = FAQ_EXAMPLES[key];
        if (!example) {
          assert.deepEqual(amounts, [], `[peakodds.calculator-copy] ${key} shows money with no example pinning it`);
          continue;
        }
        const { inputs, figures } = example();
        const pinned = [...inputs, ...figures];
        for (const amount of amounts) {
          assert.ok(pinned.some((figure) => Math.abs(figure - amount) < 0.005), `[peakodds.calculator-copy] ${key} shows ${amount}, which no example gives`);
        }
      }
    }
  }
});
