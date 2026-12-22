// Every calculator page on PunterGang, with the copy each one carries
// ([peakodds.bet-calculator]): its slug, editions, preset bet, title,
// description, FAQ, keywords and 'Also searched as' line. Pages, the
// sitemap and the links between editions all read this one list. The
// keywords include the typo and casual spellings punters search with; they
// are shown on the page as 'Also searched as', never hidden.
import type { BetType } from '../lib/bet-calc.ts';
import type { BetPreset } from '../lib/bet-state.ts';
import type { EditionId } from './editions.ts';

export type CalculatorKind = 'bet' | 'odds-converter' | 'lay' | 'exotics';

export interface CalculatorFaq {
  readonly question: string;
  readonly answer: string;
}

export interface CalculatorPage {
  readonly slug: string;
  readonly kind: CalculatorKind;
  readonly editions: readonly EditionId[];
  /** How the page's bet starts; null for every kind but 'bet'. */
  readonly preset: BetPreset | null;
  readonly title: string;
  readonly description: string;
  readonly faq: readonly CalculatorFaq[];
  readonly keywords: readonly string[];
  readonly alsoSearchedAs: string;
}

type PageCopy = Omit<CalculatorPage, 'alsoSearchedAs'>;

/** The keywords, as the visible 'Also searched as' line shows them. */
function page(copy: PageCopy): CalculatorPage {
  return { ...copy, alsoSearchedAs: copy.keywords.join(' · ') };
}

/** A bet calculator page; a bare bet type starts with each way off. */
function betPage(
  slug: string,
  editions: readonly EditionId[],
  preset: BetType | BetPreset,
  copy: Omit<PageCopy, 'slug' | 'kind' | 'editions' | 'preset'>,
): CalculatorPage {
  const start = typeof preset === 'string' ? { type: preset, eachWay: false } : preset;
  return page({ slug, kind: 'bet', editions, preset: start, ...copy });
}

/** The edition's main bet calculator, which the Sections nav links and every other calculator page sits under. */
export const MAIN_CALCULATOR_SLUG = 'bet-calculator';

const AU: readonly EditionId[] = ['au'];
const GLOBAL: readonly EditionId[] = ['global'];
const BOTH: readonly EditionId[] = ['au', 'global'];

const EACH_WAY_SINGLE: BetPreset = { type: 'single', eachWay: true };

const MULTI_RETURN_FAQ: CalculatorFaq = {
  question: 'How do I work out the return on a multi?',
  answer:
    'Multiply the decimal odds of every selection together, then multiply by your stake. A void selection counts as odds of 1.00, and a lost selection ends the bet.',
};

const ACCUMULATOR_RETURN_FAQ: CalculatorFaq = {
  question: 'How do I work out the return on an accumulator?',
  answer:
    'Multiply the decimal odds of every selection together, then multiply by your stake. A void selection counts as odds of 1.00, and a lost selection ends the bet.',
};

const DEAD_HEAT_FAQ: CalculatorFaq = {
  question: 'What is a dead heat?',
  answer:
    'When two or more runners tie for a position, the stake on that part is divided by the number of runners in the tie. Choose Dead heat on a selection and set how many runners shared it.',
};

const RULE_4_FAQ: CalculatorFaq = {
  question: 'How is Rule 4 worked out?',
  answer:
    'Rule 4 is a deduction from the winnings on a selection after another runner is withdrawn, in pence in the pound. It comes off the winnings first, then any dead heat divides the stake.',
};

/**
 * A full-cover bet page on the Global edition: each one names how many bets
 * it makes on how many selections.
 */
function systemBetPage(
  slug: string,
  type: BetType,
  name: string,
  makeUp: string,
  keywords: readonly string[],
  extraFaq: readonly CalculatorFaq[] = [],
): CalculatorPage {
  return betPage(slug, GLOBAL, type, {
    title: `${name} Calculator - Each Way & Rule 4`,
    description: `${makeUp} Each way, Rule 4, dead heats and void legs, line by line.`,
    faq: [
      {
        question: `How many bets are in a ${name}?`,
        answer: `${makeUp} With each way on, every bet has a win part and a place part, so the total stake is doubled.`,
      },
      ...extraFaq,
      RULE_4_FAQ,
    ],
    keywords,
  });
}

export const CALCULATOR_PAGES: readonly CalculatorPage[] = [
  betPage(MAIN_CALCULATOR_SLUG, AU, 'multi', {
    title: 'Bet Calculator - Multi, Each Way & Same Game Multi',
    description:
      'Work out the return on a single, multi, same game multi or each way bet, with separate place prices, deductions, dead heats, tote dividends and full working.',
    faq: [
      MULTI_RETURN_FAQ,
      {
        question: 'What does each way mean?',
        answer:
          'An each way bet is two bets of equal stake: one on the selection to win and one on it to place. The place part pays a fraction of the odds, such as 1/4, or a separate place price.',
      },
      DEAD_HEAT_FAQ,
    ],
    keywords: ['bet calc', 'betting calculator', 'odds calculator', 'multi calc', 'acca calculator', 'parlay calculator', 'bet calculater', 'accumulater calculator'],
  }),
  betPage(MAIN_CALCULATOR_SLUG, GLOBAL, 'multi', {
    title: 'Bet Calculator - Each Way, Lucky 15, Accumulator & Odds',
    description:
      'Work out the return on singles, accumulators and every full-cover bet from a Trixie to a Goliath, with each way, Rule 4, dead heats and full working.',
    faq: [
      ACCUMULATOR_RETURN_FAQ,
      {
        question: 'How do I convert fractional odds to decimal?',
        answer:
          'Divide the first number by the second and add one, so 5/2 is 3.50. Type any price into an odds field and its other formats and implied chance show beneath it.',
      },
      DEAD_HEAT_FAQ,
    ],
    keywords: ['bet calc', 'betting calculator', 'odds calculator', 'acca calculator', 'accumulator calc', 'each way calculator', 'bet calculater', 'accumulater calculator'],
  }),
  systemBetPage(
    'lucky-15-calculator',
    'lucky-15',
    'Lucky 15',
    '15 bets on 4 selections: 4 singles, 6 doubles, 4 trebles and a 4-fold.',
    ['lucky 15 calc', 'lucky fifteen calculator', 'luckey 15 calculator', 'lucky 15 bet calculator', 'lucky 15 each way calculator', 'L15 calc'],
    [
      {
        question: 'How does the Lucky 15 bonus work?',
        answer:
          "Some bookmakers multiply the odds when only one selection wins, often doubling them, or add a percentage when all four win. Some pay that percentage on returns and others on winnings only, so switch on Bonus and enter your bookmaker's terms. Either bonus applies to the win part only, and a non-runner usually cancels it.",
      },
    ],
  ),
  betPage('multi-calculator', AU, 'multi', {
    title: 'Multi Calculator - Returns, Each Way & Dead Heats',
    description:
      'Work out a multi of 2 to 20 legs: odds multiplied, void legs at 1.00, dead heats, win and place deductions in cents and each way, with the working shown.',
    faq: [
      MULTI_RETURN_FAQ,
      {
        question: 'What happens if a leg of my multi is scratched?',
        answer:
          'A scratched or void leg counts as odds of 1.00, so the multi carries on with the other legs. Mark that selection Void to see the new return.',
      },
    ],
    keywords: ['multi calc', 'multi bet calculator', 'parlay calculator', 'acca calculator', 'mulit calculator', 'multi calculater'],
  }),
  betPage('same-game-multi-calculator', AU, 'same-game-multi', {
    title: 'Same Game Multi Calculator - SGM Returns',
    description:
      'Work out the return on a same game multi from the combined price your bookmaker quotes, with your stake, profit and the working shown.',
    faq: [
      {
        question: 'Why not multiply the odds of each leg?',
        answer:
          'Legs in the same game are linked, so bookmakers price the combination below the legs multiplied together. Enter the combined price from your bet slip.',
      },
      {
        question: 'How is the return worked out?',
        answer: 'Stake multiplied by the decimal price. A void same game multi returns your stake.',
      },
    ],
    keywords: ['sgm calculator', 'same game multi calc', 'sgm calc', 'same game parlay calculator', 'same game mulit calculator'],
  }),
  betPage('each-way-calculator', AU, EACH_WAY_SINGLE, {
    title: 'Each Way Calculator - Place Price & Deductions',
    description:
      'Work out an each way bet with a separate place price or place fraction, win and place deductions in cents, dead heats and tote dividends.',
    faq: [
      {
        question: 'How much does an each way bet cost?',
        answer: 'Twice your stake, because it is two bets: one to win and one to place. $10.00 each way is $20.00 in all.',
      },
      {
        question: 'How are win and place deductions taken?',
        answer:
          'Enter them in cents in the dollar for each selection. They come off the winnings of that part first, then any dead heat reduces the stake.',
      },
      {
        question: 'Can I use tote dividends?',
        answer:
          'Yes. Mark a selection as tote and enter its win and place dividends for a $1 unit once the race is run. Tote dividends already allow for scratchings and dead heats.',
      },
    ],
    keywords: ['each way calculator', 'e/w calculator', 'each way bet calc', 'each way bet calculater', 'place bet calculator'],
  }),
  betPage('each-way-calculator', GLOBAL, EACH_WAY_SINGLE, {
    title: 'Each Way Calculator - Place Terms & Rule 4',
    description:
      'Work out an each way bet at any place terms from 1/2 to 1/10 or your own place price, with Rule 4, dead heats for a win or a place and full working.',
    faq: [
      {
        question: 'How much does an each way bet cost?',
        answer: 'Twice your stake, because it is two bets: one to win and one to place. £10.00 each way is £20.00 in all.',
      },
      {
        question: 'How is the place part worked out?',
        answer:
          'The place odds are the win odds times the place terms. At 1/4 the odds, a 10/1 winner pays 10/4 on the place part, which is 3.50 in decimal.',
      },
      RULE_4_FAQ,
    ],
    keywords: ['each way calc', 'e/w calculator', 'each way bet calculator', 'each way calculater', 'ew calc', 'place terms calculator'],
  }),
  betPage('accumulator-calculator', GLOBAL, 'multi', {
    title: 'Accumulator Calculator - Acca Returns & Each Way',
    description:
      'Work out an accumulator of 2 to 20 selections: odds multiplied, void legs at 1.00, dead heats, Rule 4 and each way, with the working shown.',
    faq: [
      ACCUMULATOR_RETURN_FAQ,
      {
        question: 'How does each way work on an accumulator?',
        answer:
          'It makes two accumulators: one on every selection winning and one on every selection placing. Each has the same stake, so the total stake is doubled.',
      },
    ],
    keywords: ['acca calculator', 'accumulator calc', 'acca calc', 'accumulater calculator', 'accy calculator', 'parlay calculator'],
  }),
  betPage('doubles-calculator', GLOBAL, 'doubles', {
    title: 'Doubles Calculator - Every Double on Your Selections',
    description:
      'Work out every double on 2 to 20 selections: the number of bets, total stake and return, with each way, Rule 4, dead heats and void legs.',
    faq: [
      {
        question: 'How many doubles are there?',
        answer: 'One for every pair of selections: 3 selections make 3 doubles, 4 make 6 and 5 make 10.',
      },
      ACCUMULATOR_RETURN_FAQ,
    ],
    keywords: ['doubles calc', 'double bet calculator', 'every double calculator', 'doubles calculater'],
  }),
  betPage('trebles-calculator', GLOBAL, 'trebles', {
    title: 'Trebles Calculator - Every Treble on Your Selections',
    description:
      'Work out every treble on 3 to 20 selections: the number of bets, total stake and return, with each way, Rule 4, dead heats and void legs.',
    faq: [
      {
        question: 'How many trebles are there?',
        answer: 'One for every three selections: 3 selections make 1 treble, 4 make 4 and 5 make 10.',
      },
      ACCUMULATOR_RETURN_FAQ,
    ],
    keywords: ['trebles calc', 'treble bet calculator', 'every treble calculator', 'trebles calculater', 'treble calc'],
  }),
  systemBetPage(
    'round-robin-calculator',
    'round-robin',
    'Round Robin',
    '10 bets on 3 selections: 3 doubles, a treble and 3 pairs of single stakes about.',
    ['round robin calc', 'round robin bet calculator', 'roundrobin calculator', 'round robbin calculator'],
    [
      {
        question: 'What is a single stakes about bet?',
        answer:
          'Two singles on a pair of selections: when one returns, the same stake again goes on the other. A Round Robin has one in each direction for every pair.',
      },
    ],
  ),
  systemBetPage(
    'trixie-calculator',
    'trixie',
    'Trixie',
    '4 bets on 3 selections: 3 doubles and a treble.',
    ['trixie calc', 'trixy calculator', 'trixie bet calculator', 'trixie each way calculator', '3 horse perm calculator'],
    [
      {
        question: 'What is the difference between a Trixie and a Patent?',
        answer: 'A Patent adds three singles to the Trixie, making seven bets on the same three selections.',
      },
    ],
  ),
  systemBetPage(
    'patent-calculator',
    'patent',
    'Patent',
    '7 bets on 3 selections: 3 singles, 3 doubles and a treble.',
    ['patent calc', 'patent bet calculator', 'patent each way calculator', 'pattent calculator'],
  ),
  systemBetPage(
    'yankee-calculator',
    'yankee',
    'Yankee',
    '11 bets on 4 selections: 6 doubles, 4 trebles and a 4-fold.',
    ['yankee calc', 'yankee bet calculator', 'yankee each way calculator', 'yankie calculator'],
  ),
  systemBetPage(
    'super-yankee-calculator',
    'super-yankee',
    'Super Yankee',
    '26 bets on 5 selections: 10 doubles, 10 trebles, 5 4-folds and a 5-fold.',
    ['super yankee calc', 'canadian bet calculator', 'super yankee bet calculator', 'super yankie calculator'],
  ),
  systemBetPage(
    'lucky-31-calculator',
    'lucky-31',
    'Lucky 31',
    '31 bets on 5 selections: 5 singles, 10 doubles, 10 trebles, 5 4-folds and a 5-fold.',
    ['lucky 31 calc', 'lucky thirty one calculator', 'lucky 31 bet calculator', 'luckey 31 calculator'],
  ),
  systemBetPage(
    'heinz-calculator',
    'heinz',
    'Heinz',
    '57 bets on 6 selections: 15 doubles, 20 trebles, 15 4-folds, 6 5-folds and a 6-fold.',
    ['heinz calc', 'heinz bet calculator', 'heinz each way calculator', 'hienz calculator'],
  ),
  systemBetPage(
    'lucky-63-calculator',
    'lucky-63',
    'Lucky 63',
    '63 bets on 6 selections: 6 singles, 15 doubles, 20 trebles, 15 4-folds, 6 5-folds and a 6-fold.',
    ['lucky 63 calc', 'lucky sixty three calculator', 'lucky 63 bet calculator', 'luckey 63 calculator'],
  ),
  systemBetPage(
    'super-heinz-calculator',
    'super-heinz',
    'Super Heinz',
    '120 bets on 7 selections: every double, treble and bigger fold up to a 7-fold.',
    ['super heinz calc', 'super heinz bet calculator', 'super hienz calculator', 'super heinz each way calculator'],
  ),
  systemBetPage(
    'goliath-calculator',
    'goliath',
    'Goliath',
    '247 bets on 8 selections: every double, treble and bigger fold up to an 8-fold.',
    ['goliath calc', 'goliath bet calculator', 'goliath each way calculator', 'goliah calculator'],
  ),
  page({
    slug: 'odds-calculator',
    kind: 'odds-converter',
    editions: BOTH,
    preset: null,
    title: 'Odds Calculator - Convert Decimal, Fractional & American',
    description:
      'Convert odds between decimal, fractional and American, and see the chance each price implies. Type 5/2, 3.50, +250 or evens.',
    faq: [
      {
        question: 'How do I convert fractional odds to decimal?',
        answer: 'Divide the first number by the second and add one, so 5/2 is 3.50 and evens is 2.00.',
      },
      {
        question: 'How do American odds work?',
        answer:
          'A plus price is the winnings on a 100 stake, so +250 is 3.50 in decimal. A minus price is the stake needed to win 100, so -200 is 1.50.',
      },
      {
        question: 'What is implied chance?',
        answer:
          'One divided by the decimal odds, as a percentage: 3.50 implies about 29%. It is the chance the price suggests, not a prediction of the result.',
      },
    ],
    keywords: ['odds converter', 'odds calc', 'decimal to fraction odds', 'fractional odds calculator', 'american odds converter', 'odds convertor', 'implied probability calculator'],
  }),
  page({
    slug: 'lay-calculator',
    kind: 'lay',
    editions: BOTH,
    preset: null,
    title: 'Lay Calculator - Lay Stake, Liability & Commission',
    description:
      'Work out a lay stake from your back stake and odds, the lay odds and the commission rate, with the liability and the result whether the back bet wins or loses.',
    faq: [
      {
        question: 'What is a lay bet?',
        answer:
          'A lay bet is a bet against a selection winning. You take the stake of the person backing it, and if it wins you pay out at the lay odds. That payout is your liability.',
      },
      {
        question: 'How is the lay stake worked out?',
        answer:
          'Back stake times back odds, divided by the lay odds less the commission rate. That lay stake gives the same result whether the back bet wins or loses.',
      },
      {
        question: 'Where does commission come in?',
        answer:
          'Commission is a percentage taken from a winning lay stake. Enter the rate your exchange charges and it is built into every figure.',
      },
    ],
    keywords: ['lay bet calculator', 'lay betting calculator', 'lay calc', 'exchange calculator', 'lay bet calculater'],
  }),
  page({
    slug: 'flexi-calculator',
    kind: 'exotics',
    editions: AU,
    preset: null,
    title: 'Flexi Calculator - Trifecta, First Four & Quaddie',
    description:
      'Work out the combinations, flexi percentage and an estimated return from the dividend for a trifecta, first four or quaddie.',
    faq: [
      {
        question: 'What is a flexi bet?',
        answer:
          'A flexi bet covers every combination for the amount you choose. Your outlay divided by the number of combinations gives your flexi percentage, and you are paid that percentage of the $1 dividend. $9.00 on 18 combinations is 50% flexi.',
      },
      {
        question: 'How is the estimated return worked out?',
        answer:
          'The dividend for a $1 bet multiplied by your flexi percentage. It stays an estimate: the tote sets the dividend, and some totes round flexi payouts.',
      },
      {
        question: 'What is the difference between boxed and standout?',
        answer:
          'Boxed covers your runners finishing in any order. Standout lets you pick different runners for each position, such as one runner to win with four to run second or third. A runner is never counted in two positions of the same combination.',
      },
      {
        question: 'How are quaddie combinations counted?',
        answer:
          'Multiply the number of runners picked in each of the four legs. Two, three, one and four runners make 2 × 3 × 1 × 4 = 24 combinations.',
      },
    ],
    keywords: ['flexi calculator', 'trifecta calculator', 'first four calculator', 'quaddie calculator', 'flexi bet calc', 'trifecta calculater', 'quadie calculator'],
  }),
];

/** Every page shown on an edition, in the order its lists show them. */
export function calculatorPagesFor(edition: EditionId): readonly CalculatorPage[] {
  return CALCULATOR_PAGES.filter((candidate) => candidate.editions.includes(edition));
}

export class UnknownCalculatorPageError extends Error {
  override readonly name = 'UnknownCalculatorPageError';
  readonly edition: EditionId;
  readonly slug: string;

  constructor(edition: EditionId, slug: string) {
    super(`PunterGang has no '${slug}' calculator on the ${edition} edition`);
    this.edition = edition;
    this.slug = slug;
  }
}

/** The edition's page with that slug. Throws UnknownCalculatorPageError when the edition has none. */
export function calculatorPage(edition: EditionId, slug: string): CalculatorPage {
  const found = CALCULATOR_PAGES.find((candidate) => candidate.slug === slug && candidate.editions.includes(edition));
  if (!found) throw new UnknownCalculatorPageError(edition, slug);
  return found;
}
