// Every calculator page on PunterGang, with the copy each one carries
// ([peakodds.bet-calculator], [peakodds.calculator-copy]): its slug,
// editions, preset bet, title, heading, intro, explainers, FAQ, keywords and
// 'Also searched as' line. Pages, the sitemap and the links between editions
// all read this one list. Each edition has one hub, its main bet calculator,
// with a reference table of every other page and how-to steps; every other
// page is a bet-type page with exactly four FAQs: what the bet is, how it is
// worked out with a money example, its pros and cons, and one practical rule.
// Every money figure in an FAQ is pinned by calculators.test.ts against the
// calculator maths. The keywords include the typo and casual spellings
// punters search with; they are shown on the page as 'Also searched as',
// never hidden, and never written into headings or body copy.
import type { BetType } from '../lib/bet-calc.ts';
import type { BetPreset, DutchingPreset } from '../lib/bet-state.ts';
import type { EditionId } from './editions.ts';

export type CalculatorKind = 'bet' | 'odds-converter' | 'lay' | 'exotics' | 'dutching';

/** How a page's calculator is named in its headings, the label over its panel and what its copied link holds. */
export interface CalculatorKindCopy {
  readonly name: string;
  readonly panelLabel: string;
  readonly linkSubject: string;
}

export const CALCULATOR_KINDS: Readonly<Record<CalculatorKind, CalculatorKindCopy>> = {
  bet: { name: 'Bet calculator', panelLabel: 'Your bet', linkSubject: 'this bet' },
  'odds-converter': { name: 'Odds calculator', panelLabel: 'Your price', linkSubject: 'this price' },
  lay: { name: 'Lay calculator', panelLabel: 'Your bet', linkSubject: 'this bet' },
  exotics: { name: 'Flexi calculator', panelLabel: 'Your bet', linkSubject: 'this bet' },
  dutching: { name: 'Dutching calculator', panelLabel: 'Your selections', linkSubject: 'these selections' },
};

export interface CalculatorFaq {
  readonly question: string;
  readonly answer: string;
}

/** A titled card: a reason to use the hub, an explainer point or a how-to step. */
export interface CalculatorCard {
  readonly title: string;
  readonly body: string;
}

/** A headed group of cards, such as the hub's 'why use it' or a bet-type page's Rule 4 and dead heats. */
export interface CalculatorExplainer {
  readonly heading: string;
  readonly cards: readonly CalculatorCard[];
}

/** A bet-type page's row in its edition's hub table. */
export interface CalculatorReference {
  /** How many selections it takes: '4', '2 to 20'. */
  readonly selections: string;
  /** How many bets those selections make: '15', '1 per pair'. */
  readonly bets: string;
  /** What it covers, in a short sentence. */
  readonly covers: string;
}

interface PageCopy {
  readonly slug: string;
  readonly kind: CalculatorKind;
  readonly editions: readonly EditionId[];
  /** How the page's bet starts; null for every kind but 'bet' and 'dutching'. */
  readonly preset: BetPreset | null;
  /** The <title> and structured-data name: the calculator's name, a dash, then what it covers. */
  readonly title: string;
  /** The page's h1: a hub's benefit heading, or a bet-type page's calculator name. */
  readonly heading: string;
  /** The meta description, 160 characters at most. */
  readonly description: string;
  /** The lede under the heading: two or three lines on a bet-type page. */
  readonly intro: string;
  /** The slugs of the edition's bet-type pages this page links, each shown with its summary. */
  readonly related: readonly string[];
  readonly explainers: readonly CalculatorExplainer[];
  readonly keywords: readonly string[];
}

/** An edition's main bet calculator: the hub every other calculator page sits under. */
export interface HubPage extends PageCopy {
  readonly layout: 'hub';
  /** Six numbered steps that walk through the calculator's own controls. */
  readonly steps: readonly CalculatorCard[];
  readonly faq: readonly CalculatorFaq[];
  readonly alsoSearchedAs: string;
}

/** What the bet is, how it is worked out with a money example, its pros and cons, and one practical rule. */
export type BetTypeFaq = readonly [CalculatorFaq, CalculatorFaq, CalculatorFaq, CalculatorFaq];

/** A calculator for one bet type, or the odds, lay or flexi calculator. */
export interface BetTypePage extends PageCopy {
  readonly layout: 'bet-type';
  /** One or two sentences, shown wherever another page links this one. */
  readonly summary: string;
  readonly reference: CalculatorReference;
  readonly faq: BetTypeFaq;
  readonly alsoSearchedAs: string;
}

export type CalculatorPage = HubPage | BetTypePage;

/** The edition's main bet calculator, which the Sections nav links and every other calculator page sits under. */
export const MAIN_CALCULATOR_SLUG = 'bet-calculator';

const AU: readonly EditionId[] = ['au'];
const GLOBAL: readonly EditionId[] = ['global'];

const EACH_WAY_SINGLE: BetPreset = { type: 'single', eachWay: true };

/** The keywords, as the visible 'Also searched as' line shows them. */
function alsoSearchedAs(keywords: readonly string[]): string {
  return keywords.join(' · ');
}

type HubCopy = Omit<HubPage, 'slug' | 'kind' | 'editions' | 'preset' | 'layout' | 'alsoSearchedAs'>;

/** The edition's main bet calculator, opening on a multi. */
function hubPage(edition: EditionId, copy: HubCopy): HubPage {
  return {
    slug: MAIN_CALCULATOR_SLUG,
    kind: 'bet',
    editions: [edition],
    preset: { type: 'multi', eachWay: false },
    layout: 'hub',
    ...copy,
    alsoSearchedAs: alsoSearchedAs(copy.keywords),
  };
}

type BetTypeCopy = Omit<BetTypePage, 'slug' | 'kind' | 'editions' | 'preset' | 'layout' | 'alsoSearchedAs'>;

/** A bet type's page; a bare bet type starts with each way off. */
function betTypePage(
  slug: string,
  editions: readonly EditionId[],
  preset: BetType | BetPreset,
  copy: BetTypeCopy,
): BetTypePage {
  const start = typeof preset === 'string' ? { type: preset, eachWay: false } : preset;
  return { slug, kind: 'bet', editions, preset: start, layout: 'bet-type', ...copy, alsoSearchedAs: alsoSearchedAs(copy.keywords) };
}

/** The odds, lay or flexi calculator's page, which has no preset bet. */
function toolPage(
  slug: string,
  kind: Exclude<CalculatorKind, 'bet'>,
  editions: readonly EditionId[],
  copy: BetTypeCopy,
): BetTypePage {
  return { slug, kind, editions, preset: null, layout: 'bet-type', ...copy, alsoSearchedAs: alsoSearchedAs(copy.keywords) };
}

/** The money examples a dutching page's FAQ works through, in its edition's odds and currency. */
interface DutchingExample {
  /** Three selections whose stakes split evenly to the cent. */
  readonly selections: readonly [string, string, string];
  readonly total: string;
  readonly stakes: string;
  readonly winnerReturn: string;
  readonly profit: string;
  /** Two selections whose combined chance is over 100%. */
  readonly overSelections: string;
  readonly overTotal: string;
  readonly overReturns: string;
}

/** The dutching calculator on `editions`, its FAQ worked through `example`. */
function dutchingPage(
  editions: readonly EditionId[],
  preset: DutchingPreset,
  related: readonly string[],
  example: DutchingExample,
): BetTypePage {
  const [first, second, third] = example.selections;
  const keywords = ['dutch betting calculator', 'dutching calc', 'dutch bet calculator', 'dutching stake calculator', 'dutch calculator'];
  return {
    slug: 'dutching-calculator',
    kind: 'dutching',
    editions,
    preset,
    layout: 'bet-type',
    title: 'Dutching Calculator - Split One Stake Across Selections',
    heading: 'Dutching Calculator',
    description:
      'Split one total stake across 2 to 20 selections so whichever wins returns the same. See each stake, the return, the profit and the combined chance.',
    intro:
      'Enter a total stake and the odds for 2 to 20 selections in the same race or market to see how much to put on each, so whichever one wins returns the same. If none of them win, the whole stake is lost.',
    summary: 'One total stake split across several selections so whichever wins returns about the same. Shows each stake, the return and the combined chance.',
    reference: { selections: '2 to 20', bets: '1 per selection', covers: 'One stake split so any one winner returns the same.' },
    related,
    explainers: [],
    faq: [
      {
        question: 'What is dutching?',
        answer: `Dutching is backing two or more selections in the same race or market, with each stake sized so whichever one wins pays about the same return. Only one can win, so one bet pays and the others lose. If none of them win, you lose the whole stake: all ${example.total} in the example below.`,
      },
      {
        question: 'How is a dutching stake split?',
        answer: `Each selection gets a share of the total in line with 1 divided by its decimal odds. ${example.total} on ${first}, ${second} and ${third} splits into ${example.stakes}, and whichever wins returns ${example.winnerReturn}, a profit of ${example.profit}. Each stake is rounded to the cent, so returns can end up a cent or two apart.`,
      },
      {
        question: 'What are the pros and cons of dutching?',
        answer: `You know the return before the event starts, and it is the same whichever of your selections wins. But every selection you add lowers the profit, and if none of them win you lose the whole ${example.total} total stake.`,
      },
      {
        question: 'How can I tell if dutching can make a profit?',
        answer: `Add up each selection's implied chance. Under 100% leaves room for a profit: the example above adds up to 85%. At 100% or more a winner returns less than you staked: ${example.overTotal} on ${example.overSelections} returns ${example.overReturns}, whichever wins.`,
      },
    ],
    keywords,
    alsoSearchedAs: alsoSearchedAs(keywords),
  };
}

const GLOBAL_RULE_4_AND_DEAD_HEATS: CalculatorExplainer = {
  heading: 'Rule 4 and dead heats',
  cards: [
    {
      title: 'Rule 4 deductions',
      body: 'When a runner is withdrawn late, bookmakers can cut the winnings on the rest of the field under Rule 4. The cut is quoted in pence in the pound, so 20p takes a fifth off your winnings and leaves your stake alone. Switch on Rule 4 and enter the pence on each selection it applies to.',
    },
    {
      title: 'Dead heats',
      body: 'When runners tie, the stake on that part is divided by the number of runners in the tie and paid at full odds, and the rest is lost. Any Rule 4 is taken first, then the dead heat divides what is left, in every bet the selection is part of.',
    },
  ],
};

const AU_DEDUCTIONS_AND_DEAD_HEATS: CalculatorExplainer = {
  heading: 'Deductions and dead heats',
  cards: [
    {
      title: 'Win and place deductions',
      body: 'When a runner is scratched late, bookmakers can take a deduction from the winnings on the rest of the field. It is quoted in cents in the dollar, separately for the win and the place, so a 15c win deduction takes 15% off the win winnings. Switch on Deductions and enter both on the runner.',
    },
    {
      title: 'Dead heats',
      body: 'When runners tie, the stake on that part is divided by the number of runners in the tie and paid at full odds, and the rest is lost. A deduction comes off first, then the dead heat divides what is left. A dead heat for first leaves the place part whole; one for the last place paid divides it too.',
    },
  ],
};

/**
 * Every slug ends in -calculator. Mirrors
 * apps/agent/src/platform/peakodds/sitePages.ts (PEAKODDS_SITE_PAGES), which
 * gives no article such an address; edition-pages.test.ts holds each page to it.
 */
export const CALCULATOR_PAGES: readonly CalculatorPage[] = [
  hubPage('au', {
    title: 'Bet Calculator - Multi, Same Game Multi (SGM) & Each Way',
    heading: 'Bet Calculator: see what your multi pays before you bet',
    description:
      'A free-to-use bet calculator and multi calculator for multis, same game multis (SGM) and each way bets: see the potential return and profit.',
    intro:
      'This bet calculator works out the total stake, potential return and profit on singles, multis, same game multis and each way bets, with deductions, dead heats and tote dividends. Use it as a multi bet calculator for up to 20 legs, or as an SGM calculator with the price your bookmaker quotes.',
    related: [
      'multi-calculator',
      'same-game-multi-calculator',
      'each-way-calculator',
      'flexi-calculator',
      'odds-calculator',
      'lay-calculator',
      'dutching-calculator',
    ],
    explainers: [
      {
        heading: 'Why use this bet calculator',
        cards: [
          {
            title: 'See the full cost first',
            body: 'The total stake counts every bet you are placing, so an each way bet shows as two stakes before you put it on.',
          },
          {
            title: 'Check every result',
            body: 'Mark each leg won, placed, lost, void or a dead heat to see what the bet returns, not just when everything gets up.',
          },
          {
            title: 'Follow the working',
            body: 'Every line shows the prices it was settled at, including deductions, dead heats and tote dividends, so you can match it to your bet slip.',
          },
        ],
      },
    ],
    steps: [
      {
        title: 'Choose your bet type',
        body: 'Tap Single, Multi or Same game multi under Bet type. Bigger system bets sit further along the same row.',
      },
      {
        title: 'Set your stake',
        body: 'Enter your stake, then choose Per line for each bet or Total to split one amount across every bet.',
      },
      {
        title: 'Add each way or deductions',
        body: 'Switch on Each way and choose a place fraction or Place price, or switch on Deductions to enter win and place deductions in cents.',
      },
      {
        title: 'Enter the odds',
        body: 'Type the price for each leg and tap Add selection for another. For a same game multi, enter the one price your bookmaker quotes.',
      },
      {
        title: 'Mark each result',
        body: 'Choose Won, Lost, Void or Dead heat for every leg, or Placed when Each way is on. Switch on Tote to settle a runner at its dividends.',
      },
      {
        title: 'Read your return',
        body: 'The total stake, potential return and profit update as you type. Open How this was worked out to check every line, and use Copy link to keep the bet.',
      },
    ],
    faq: [
      {
        question: 'How much will my bet win?',
        answer:
          'Multiply your stake by the decimal odds for your return, then take away the stake for your profit. A $10 bet at 3.50 returns $35.00, a profit of $25.00. The calculator shows both for every bet type.',
      },
      {
        question: 'How do I work out a multi?',
        answer:
          'Multiply the odds of every leg together, then multiply by your stake. $20 on legs at 2.00, 2.50 and 1.60 has combined odds of 8.00, so it returns $160.00, a profit of $140.00, if all three get up. If one leg loses, the multi returns nothing.',
      },
      {
        question: 'How does the same game multi calculator work?',
        answer:
          'Enter the one combined price your bookmaker quotes for the whole SGM, because legs from the same match are priced together. $10 on an SGM at 6.50 returns $65.00, a profit of $55.00, if every leg wins.',
      },
      {
        question: 'How is an each way bet worked out?',
        answer:
          'It is two bets of the same stake, one to win and one to place. $10 each way at 5.00 to win and 1.80 to place costs $20.00. If it wins it returns $68.00. If it only places it returns $18.00, a loss of $2.00.',
      },
      {
        question: 'How are win and place deductions taken?',
        answer:
          'In cents in the dollar off the winnings, never the stake. $10 to win at 6.00 returns $60.00, but with a 20c win deduction it returns $50.00. Enter separate win and place deductions on each runner.',
      },
      {
        question: 'What happens in a dead heat?',
        answer:
          'The stake is divided by the number of runners that tied, and that share is paid at full odds. $10 to win at 5.00 in a dead heat of two returns $25.00 rather than $50.00. Any deduction is taken before the dead heat divides it.',
      },
      {
        question: 'How does a flexi bet work?',
        answer:
          'Your outlay divided by the cost of every combination is your flexi percentage, and you are paid that share of the dividend. $12 on a 24-combination trifecta is 50% flexi, so an $80.00 dividend for $1 pays an estimated $40.00.',
      },
    ],
    keywords: [
      'bet calc',
      'betting calculator',
      'odds calculator',
      'multi calc',
      'multi bet calculator',
      'same game multi calculator',
      'sgm calculator',
      'parlay calculator',
      'bet calculater',
      'accumulater calculator',
    ],
  }),
  hubPage('global', {
    title: 'Bet Calculator - Betting Odds, Each Way & Lucky 15 Returns',
    heading: 'Bet Calculator: work out your return before you bet',
    description:
      'A free-to-use bet calculator and betting odds calculator: enter your odds and stake to see the potential return on singles, accas, each way and Lucky 15.',
    intro:
      'This betting calculator works out the total stake, potential return and profit for singles, accumulators, each way bets and every full-cover bet from a Trixie to a Goliath, including the Lucky 15, Lucky 31 and Lucky 63. It is a betting winnings calculator and an odds payout calculator in one: enter the odds and stake, mark each result and every bet is settled line by line.',
    related: [
      'single-calculator',
      'each-way-calculator',
      'accumulator-calculator',
      'doubles-calculator',
      'trebles-calculator',
      'trixie-calculator',
      'patent-calculator',
      'round-robin-calculator',
      'yankee-calculator',
      'lucky-15-calculator',
      'super-yankee-calculator',
      'lucky-31-calculator',
      'heinz-calculator',
      'lucky-63-calculator',
      'super-heinz-calculator',
      'goliath-calculator',
      'odds-calculator',
      'lay-calculator',
      'dutching-calculator',
    ],
    explainers: [
      {
        heading: 'Why use this bet calculator',
        cards: [
          {
            title: 'See the full cost first',
            body: 'The total stake counts every bet in a multiple, so a Lucky 15 shows as 15 stakes, or 30 each way, before you place it.',
          },
          {
            title: 'Check every result',
            body: 'Mark each selection won, placed, lost, void or a dead heat to see what the bet returns, not just the best case.',
          },
          {
            title: 'Follow the working',
            body: 'Every line shows the prices it was settled at, including Rule 4 and dead heats, so you can match it to your bet slip.',
          },
        ],
      },
    ],
    steps: [
      {
        title: 'Choose your bet type',
        body: 'Tap a chip under Bet type, from Single and Accumulator to a Lucky 15 or a Goliath. A full-cover bet sets the number of selections for you.',
      },
      {
        title: 'Set your stake',
        body: 'Enter your stake, then choose Per line for each bet or Total to split one amount across every bet.',
      },
      {
        title: 'Add each way or Rule 4',
        body: 'Switch on Each way and choose the place terms, or switch on Rule 4 to enter a deduction in pence on any selection.',
      },
      {
        title: 'Enter the odds',
        body: 'Type each price as fractional, decimal or American odds, and tap Add selection for another where the bet takes more.',
      },
      {
        title: 'Mark each result',
        body: 'Choose Won, Lost, Void or Dead heat for every selection, or Placed when Each way is on, and for a dead heat set how many runners tied.',
      },
      {
        title: 'Read your return',
        body: 'The total stake, potential return and profit update as you type. Open How this was worked out to check every line, and use Copy link to keep the bet.',
      },
    ],
    faq: [
      {
        question: 'How much will my bet win?',
        answer:
          'Multiply your stake by the decimal odds for your return, then take away the stake for your profit. A £10 bet at 5/2, which is 3.50 in decimal, returns £35.00, a profit of £25.00. The calculator shows both for every bet type.',
      },
      {
        question: 'How do I work out a bet?',
        answer:
          'Turn the odds into decimal by dividing the fraction and adding one, then multiply by your stake. £20 at 6/4 is 2.50 in decimal, so it returns £50.00 and makes £30.00 profit if it wins. A multiple bet is worked out line by line, and the returns are added up.',
      },
      {
        question: 'How much does my bet pay?',
        answer:
          'A winning bet pays your winnings plus your stake back. £8 at 6/4 wins £12.00, so it pays £20.00 in all. A losing bet pays nothing, and a void one hands back the stake.',
      },
      {
        question: 'How much did I win on my bet?',
        answer:
          'Take your stake away from what the bet paid. A £15 bet at 2/1 that won pays £45.00, so you won £30.00. Enter the odds and stake and mark the result to check any bet you have placed.',
      },
      {
        question: 'How do I work out an accumulator?',
        answer:
          'Multiply the decimal odds of every selection together, then multiply by your stake. £10 on selections at 2.00, 3.00 and 1.50 has combined odds of 9.00, so it returns £90.00, a profit of £80.00, if all three win. If one loses, the bet returns nothing.',
      },
      {
        question: 'How is an each way bet worked out?',
        answer:
          'It is two bets of the same stake, one to win and one to place. £10 each way at 4/1 with a quarter of the odds for a place costs £20.00. If it wins it returns £70.00, a profit of £50.00. If it only places it returns £20.00, so you break even.',
      },
      {
        question: 'How is Rule 4 worked out?',
        answer:
          'Rule 4 takes pence in the pound off your winnings, never your stake. £10 to win at 3/1 wins £30.00 with no deduction. A 25p Rule 4 cuts that to £22.50, a return of £32.50. It is taken before any dead heat divides the stake.',
      },
      {
        question: 'What does a Lucky 15 cost?',
        answer:
          'A Lucky 15 is 15 bets on four selections, so £1 a bet costs £15.00, or £30.00 each way. One winner at short odds can return less than that, so check each result before you bet.',
      },
    ],
    keywords: [
      'bet calc',
      'betting calculator',
      'betting odds calculator',
      'betting winnings calculator',
      'odds payout calculator',
      'odds calculator',
      'acca calculator',
      'accumulator calc',
      'each way calculator',
      'bet calculater',
      'accumulater calculator',
    ],
  }),
  betTypePage('lucky-15-calculator', GLOBAL, 'lucky-15', {
    title: 'Lucky 15 Calculator - Each Way, Rule 4 & Dead Heats',
    heading: 'Lucky 15 Calculator',
    description:
      'A Lucky 15 bet calculator for 15 bets on 4 selections, with each way, Rule 4, dead heats and void selections, and every line of the working shown.',
    intro:
      'Enter four prices and your stake per bet to see what a Lucky 15 costs and what it could return. Mark each selection won, placed, lost, void or a dead heat, and all 15 bets are settled for you.',
    summary: 'Four selections covered by 15 bets, from four singles up to a four-fold. See what any mix of winners returns.',
    reference: { selections: '4', bets: '15', covers: 'Four singles, six doubles, four trebles and a four-fold.' },
    related: ['yankee-calculator', 'lucky-31-calculator', 'each-way-calculator', 'accumulator-calculator'],
    explainers: [GLOBAL_RULE_4_AND_DEAD_HEATS],
    faq: [
      {
        question: 'What is a Lucky 15 bet?',
        answer:
          'A Lucky 15 covers four selections with every bet they can make: four singles, six doubles, four trebles and one four-fold. That is 15 bets at the same stake, so one winner can still bring something back.',
      },
      {
        question: 'How is a Lucky 15 worked out?',
        answer:
          'Each bet is settled on its own, then the returns are added up. £1 a bet costs £15.00. With winners at 2.00, 3.00, 4.00 and 5.00, the singles return £14.00, the doubles £71.00, the trebles £154.00 and the four-fold £120.00: £359.00 in all, a profit of £344.00.',
      },
      {
        question: 'What are the pros and cons of a Lucky 15?',
        answer:
          'For: a lone winner still pays its single, and every extra winner adds doubles, trebles and the four-fold. Against: you pay 15 stakes, and one winner at short odds returns less than that. If only the 5.00 selection wins, £1 a bet returns £5.00, a loss of £10.00.',
      },
      {
        question: 'What is the total stake on a Lucky 15?',
        answer:
          'Your stake per bet times 15, or times 30 each way, because each way gives every bet a win part and a place part. £2 a bet each way is £60.00 in all. Decide the total you are happy to spend first, or set the stake to Total and the calculator splits it for you.',
      },
    ],
    keywords: ['lucky 15 calc', 'lucky fifteen calculator', 'luckey 15 calculator', 'lucky 15 bet calculator', 'lucky 15 each way calculator', 'L15 calc'],
  }),
  betTypePage('multi-calculator', AU, 'multi', {
    title: 'Multi Calculator - Returns, Each Way & Dead Heats',
    heading: 'Multi Calculator',
    description:
      'A multi bet calculator for 2 to 20 legs: odds multiplied, scratched legs at 1.00, win and place deductions, dead heats and each way, with the working shown.',
    intro:
      'Add 2 to 20 legs, enter each price and your stake, and see what your multi returns if every leg gets up. Scratched legs, deductions, dead heats and each way are all settled for you.',
    summary: 'One bet across several legs that all have to win, at the odds multiplied together. Shows the combined price, return and profit.',
    reference: { selections: '2 to 20', bets: '1', covers: 'One bet that needs every leg to win.' },
    related: ['same-game-multi-calculator', 'each-way-calculator', 'odds-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a multi bet?',
        answer:
          'One bet on two or more legs that all have to win, such as winners in three races or three teams in a round. The return from each leg rolls on to the next, so the prices are multiplied together.',
      },
      {
        question: 'How is a multi worked out?',
        answer:
          '$10 on legs at 1.90, 2.20 and 3.00 has combined odds of 12.54, so it returns $125.40, a profit of $115.40, if all three win. If one leg loses, the multi returns nothing.',
      },
      {
        question: 'What are the pros and cons of a multi?',
        answer:
          'For: a small stake can return a lot, because every winning leg multiplies the price. Against: one losing leg loses the lot, and the chance of every leg getting up falls with each one you add.',
      },
      {
        question: 'What happens if a leg of my multi is scratched?',
        answer:
          'A scratched leg is void and counts as odds of 1.00, so the multi carries on with the other legs. In the example above, if the 2.20 leg is scratched the multi returns $57.00. Mark that leg Void to see the new figure.',
      },
    ],
    keywords: ['multi calc', 'multi bet calculator', 'parlay calculator', 'mulit calculator', 'multi calculater'],
  }),
  betTypePage('same-game-multi-calculator', AU, 'same-game-multi', {
    title: 'Same Game Multi Calculator - SGM Returns',
    heading: 'Same Game Multi Calculator',
    description:
      'A same game multi calculator: enter the SGM price your bookmaker quotes and your stake to see the potential return and profit, with void bets handled.',
    intro:
      'Enter the combined price from your bet slip and your stake to see what your same game multi returns. This SGM calculator uses the quoted price, because legs from the same match are priced together.',
    summary: 'Legs from one match in a single bet, worked out from the combined price your bookmaker quotes.',
    reference: { selections: '1 quoted price', bets: '1', covers: 'Legs from one match at one combined price.' },
    related: ['multi-calculator', 'odds-calculator', 'lay-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a same game multi?',
        answer:
          'A multi with two or more legs from the one match, such as a team to win and a player to score. Every leg has to come in, and the whole bet has one combined price.',
      },
      {
        question: 'How is a same game multi worked out?',
        answer: 'Your stake times the quoted price. $10 on an SGM quoted at 6.50 returns $65.00, a profit of $55.00, if every leg wins.',
      },
      {
        question: 'What are the pros and cons of a same game multi?',
        answer:
          'For: you can back several things happening in the match you are watching, in one bet. Against: the legs are linked, so the price is shorter than the legs multiplied together, and one leg that misses loses the lot.',
      },
      {
        question: 'Why not multiply the odds of each leg?',
        answer:
          'Legs in the same game are linked, so bookmakers price the combination below the legs multiplied together. Enter the combined price from your bet slip. If the whole SGM is void, mark it Void and it returns your $10.00 stake.',
      },
    ],
    keywords: ['sgm calculator', 'same game multi calc', 'sgm calc', 'same game parlay calculator', 'same game mulit calculator'],
  }),
  betTypePage('each-way-calculator', AU, EACH_WAY_SINGLE, {
    title: 'Each Way Calculator - Place Price & Deductions',
    heading: 'Each Way Calculator',
    description:
      'Work out an each way bet with a separate place price or place fraction, win and place deductions in cents, dead heats and tote dividends.',
    intro:
      'Enter the win odds, the place price or place fraction and your stake to see what an each way bet costs and returns if it wins or only places. Deductions, dead heats and tote dividends are settled for you.',
    summary: 'Win and place returns on an each way bet, with a place price or fraction, deductions in cents and dead heats.',
    reference: { selections: '1 to 20', bets: '2 per selection', covers: 'A win bet and a place bet at the same stake.' },
    related: ['multi-calculator', 'flexi-calculator', 'odds-calculator'],
    explainers: [AU_DEDUCTIONS_AND_DEAD_HEATS],
    faq: [
      {
        question: 'What is an each way bet?',
        answer:
          'Two bets of the same stake on one runner: one for it to win and one for it to place. The place part pays the place price, or a fraction of the win odds. $10 each way costs $20.00.',
      },
      {
        question: 'How is an each way bet worked out?',
        answer:
          '$10 each way at 6.00 to win and 2.20 to place costs $20.00. If it wins, the win part returns $60.00 and the place part $22.00, $82.00 in all, a profit of $62.00. If it only places, it returns $22.00, a profit of $2.00.',
      },
      {
        question: 'What are the pros and cons of an each way bet?',
        answer:
          'For: a runner that places but does not win still returns money. Against: the stake is doubled, and when the place price is short a placed runner can return less than your whole outlay.',
      },
      {
        question: 'How do deductions and dead heats change an each way bet?',
        answer:
          'The deduction comes off first, then the dead heat. $10 each way at 6.00 and 2.20 with a 15c win and 5c place deduction returns $73.90 as a winner. If it dead heats for first with one other runner, the win part is halved after the deduction and the bet returns $47.65.',
      },
    ],
    keywords: ['each way calculator', 'e/w calculator', 'each way bet calc', 'each way bet calculater', 'place bet calculator'],
  }),
  betTypePage('each-way-calculator', GLOBAL, EACH_WAY_SINGLE, {
    title: 'Each Way Calculator - Place Terms, Rule 4 & Dead Heats',
    heading: 'Each Way Calculator',
    description:
      'A bet calculator for each way bets on any place terms from 1/2 to 1/10 or your own place price, with Rule 4, dead heats and the working for both parts.',
    intro:
      'Enter the odds, your stake and the place terms to see what an each way bet costs and what it returns if it wins or only places. Each way works on every bet type here too: choose one under Bet type.',
    summary: 'Win and place returns on an each way bet, with place terms from 1/2 to 1/10 or your own place price, Rule 4 and dead heats.',
    reference: { selections: '1 to 20', bets: '2 per selection', covers: 'A win bet and a place bet at the same stake.' },
    related: ['lucky-15-calculator', 'accumulator-calculator', 'odds-calculator'],
    explainers: [GLOBAL_RULE_4_AND_DEAD_HEATS],
    faq: [
      {
        question: 'What is an each way bet?',
        answer:
          'Two bets of the same stake on one selection: one for it to win and one for it to place. The place part pays a fraction of the win odds, such as 1/5, for finishing in the places your bookmaker pays. A £10 each way bet costs £20.00.',
      },
      {
        question: 'How is an each way bet worked out?',
        answer:
          '£10 each way at 6/1 with 1/5 the odds for a place costs £20.00. If it wins, the win part returns £70.00 and the place part £22.00, £92.00 in all, a profit of £72.00. If it only places, it returns £22.00, a profit of £2.00.',
      },
      {
        question: 'What are the pros and cons of an each way bet?',
        answer:
          'For: a selection that runs well but does not win can still return money. Against: the stake is doubled, and the place part pays only a fraction of the odds, so at short prices a placed selection can return less than your whole outlay.',
      },
      {
        question: 'How do Rule 4 and a dead heat change an each way bet?',
        answer:
          'Rule 4 comes off first, then the dead heat. £10 each way at 6/1, 1/5 the odds, with a 15p Rule 4 returns £81.20 as an outright winner. If it dead heats for first with one other runner, the win part is halved after the deduction and the bet returns £50.70.',
      },
    ],
    keywords: [
      'each way calc',
      'e/w calculator',
      'each way bet calculator',
      'bet calculator each way',
      'each way calculater',
      'ew calc',
      'place terms calculator',
    ],
  }),
  betTypePage('single-calculator', GLOBAL, 'single', {
    title: 'Single Bet Calculator - Returns, Each Way & Rule 4',
    heading: 'Single Bet Calculator',
    description:
      'A single calculator for one bet or a list of singles: enter the odds and stake to see the return and profit, with each way, Rule 4 and dead heats.',
    intro:
      'Enter the odds and your stake to see what a single bet returns and the profit it makes. Add more selections to work out a list of singles at the same stake, each one settled on its own.',
    summary: 'One stake on one selection, or a list of singles each settled on its own. Shows the return and profit at your odds.',
    reference: { selections: '1 to 20', bets: '1 per selection', covers: 'One bet on each selection, settled on its own.' },
    related: ['accumulator-calculator', 'each-way-calculator', 'doubles-calculator', 'odds-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a single bet?',
        answer:
          'A single is one bet on one selection, and it wins if that selection wins. Backing several selections as singles makes one bet on each, so every selection is settled on its own and the total stake is your stake times the number of selections.',
      },
      {
        question: 'How is a single bet worked out?',
        answer:
          'Multiply your stake by the decimal odds for the return. £10 at 7/2 is 4.50 in decimal, so it returns £45.00 if it wins, a profit of £35.00. If it loses, the bet returns nothing.',
      },
      {
        question: 'What are the pros and cons of a single bet?',
        answer:
          'For: only one selection has to win, and in a list of singles one loser does not sink the rest. £5 singles at 2.00 and 3.00 cost £10.00, and if the 2.00 selection loses the bet still returns £15.00. Against: the odds are not multiplied together, so the return is smaller than an accumulator on the same winners.',
      },
      {
        question: 'What happens to my single if the selection is a non-runner?',
        answer:
          'It is void and your stake comes back: £10 on a non-runner returns £10.00. In a list of singles only that one bet is void and the rest stand. Mark the selection Void to see the new total.',
      },
    ],
    keywords: ['single calculator', 'single bet calc', 'singles calculator', 'win bet calculator', 'straight bet calculator'],
  }),
  betTypePage('accumulator-calculator', GLOBAL, 'multi', {
    title: 'Accumulator Calculator - Acca Returns & Each Way',
    heading: 'Accumulator Calculator',
    description:
      'Work out an accumulator of 2 to 20 selections: odds multiplied, void selections at 1.00, dead heats, Rule 4 and each way, with the working shown.',
    intro:
      'Add 2 to 20 selections, enter the odds and your stake, and see what your acca returns if every selection wins. Void selections, Rule 4, dead heats and each way are all settled for you.',
    summary: 'One bet where every selection has to win, at the odds multiplied together. Shows the combined price, return and profit.',
    reference: { selections: '2 to 20', bets: '1', covers: 'One bet that needs every selection to win.' },
    related: ['doubles-calculator', 'trebles-calculator', 'each-way-calculator', 'lucky-15-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is an accumulator?',
        answer:
          'One bet on two or more selections that all have to win. The return from each selection rolls on to the next, so the odds are multiplied together. Two selections make a double, three a treble, and four or more a four-fold and up.',
      },
      {
        question: 'How is an accumulator worked out?',
        answer:
          '£5 on four selections at 2.00, 1.50, 3.00 and 2.20 has combined odds of 19.80. If all four win it returns £99.00, a profit of £94.00. If any one loses, the bet returns nothing.',
      },
      {
        question: 'What are the pros and cons of an accumulator?',
        answer:
          'For: a small stake can win a large amount, because each winner multiplies the return. Against: one losing selection loses the whole bet, and the chance of every selection winning falls with each one you add.',
      },
      {
        question: 'What happens if a selection in my accumulator is a non-runner?',
        answer:
          'It is void and counts as odds of 1.00, so the bet carries on with the rest. In the example above, if the 3.00 selection is void, the other three have combined odds of 6.60 and return £33.00. Mark it Void to see the new figure.',
      },
    ],
    keywords: ['acca calculator', 'accumulator calc', 'acca calc', 'accumulater calculator', 'accy calculator', 'parlay calculator'],
  }),
  betTypePage('doubles-calculator', GLOBAL, 'doubles', {
    title: 'Doubles Calculator - Every Double on Your Selections',
    heading: 'Doubles Calculator',
    description:
      'Work out every double on 2 to 20 selections: the number of bets, total stake and return, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter 2 to 20 selections and a stake per double to see how many doubles they make, the total stake and the return for any mix of winners.',
    summary: 'Every pair of your selections as its own double. See how many bets that is and what each result pays.',
    reference: { selections: '2 to 20', bets: '1 per pair', covers: 'Every double your selections make.' },
    related: ['trebles-calculator', 'accumulator-calculator', 'trixie-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a doubles bet?',
        answer:
          'A double is one bet on two selections that both have to win. A doubles bet puts a double on every pair you pick: 3 selections make 3 doubles, 4 make 6 and 5 make 10.',
      },
      {
        question: 'How are doubles worked out?',
        answer:
          '£2 doubles on selections at 2.00, 3.00 and 4.00 is 3 bets, £6.00 in all. If all three win, the doubles return £12.00, £16.00 and £24.00: £52.00 in all, a profit of £46.00.',
      },
      {
        question: 'What are the pros and cons of doubles?',
        answer:
          'For: two winners are enough for a return, where an accumulator needs every one. Against: the number of bets climbs quickly as you add selections, and so does the total stake, while one winner returns nothing.',
      },
      {
        question: 'What does one loser do to a doubles bet?',
        answer:
          'Every double with the loser in it loses, and the rest still pay. In the example above, if the 3.00 selection loses, only the double on 2.00 and 4.00 pays: £16.00, still a profit of £10.00.',
      },
    ],
    keywords: ['doubles calc', 'double bet calculator', 'every double calculator', 'doubles calculater'],
  }),
  betTypePage('trebles-calculator', GLOBAL, 'trebles', {
    title: 'Trebles Calculator - Every Treble on Your Selections',
    heading: 'Trebles Calculator',
    description:
      'Work out every treble on 3 to 20 selections: the number of bets, total stake and return, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter 3 to 20 selections and a stake per treble to see how many trebles they make, what they cost and what they return for any mix of winners.',
    summary: 'Every group of three from your selections as its own treble, with the number of bets, total stake and return.',
    reference: { selections: '3 to 20', bets: '1 per three', covers: 'Every treble your selections make.' },
    related: ['doubles-calculator', 'accumulator-calculator', 'trixie-calculator', 'yankee-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a trebles bet?',
        answer:
          'A treble is one bet on three selections that all have to win. A trebles bet covers every group of three you pick: 3 selections make 1 treble, 4 make 4 and 5 make 10.',
      },
      {
        question: 'How are trebles worked out?',
        answer:
          '£1 trebles on 2.00, 3.00, 4.00 and 5.00 is 4 bets, £4.00 in all. If all four win, the trebles return £24.00, £30.00, £40.00 and £60.00: £154.00 in all, a profit of £150.00.',
      },
      {
        question: 'What are the pros and cons of trebles?',
        answer:
          'For: one losing selection does not sink every bet, as it would in a four-fold. Against: you need at least three winners for any return, and the bets add up fast: 6 selections make 20 trebles.',
      },
      {
        question: 'What does one loser do to a trebles bet?',
        answer:
          'Only the trebles without it pay. In the example above, if the 5.00 selection loses, the one treble on 2.00, 3.00 and 4.00 returns £24.00, a profit of £20.00.',
      },
    ],
    keywords: ['trebles calc', 'treble bet calculator', 'every treble calculator', 'trebles calculater', 'treble calc'],
  }),
  betTypePage('round-robin-calculator', GLOBAL, 'round-robin', {
    title: 'Round Robin Calculator - 10 Bets on 3 Selections',
    heading: 'Round Robin Calculator',
    description:
      'A round robin calculator for 3 doubles, a treble and 3 pairs of single stakes about on 3 selections, with each way, Rule 4 and the working shown.',
    intro:
      'Enter three prices and your stake per bet to see what a round robin costs and what it returns. All 10 bets, the single stakes about included, are settled line by line.',
    summary: 'Ten bets on three selections: three doubles, a treble and three pairs of single stakes about.',
    reference: { selections: '3', bets: '10', covers: 'Three doubles, a treble and three pairs of single stakes about.' },
    related: ['trixie-calculator', 'patent-calculator', 'doubles-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a round robin bet?',
        answer:
          'A round robin is 10 bets on 3 selections: 3 doubles, 1 treble and 3 pairs of single stakes about. A single stakes about is two singles on a pair: when the first returns, the same stake again goes on the second, in both directions.',
      },
      {
        question: 'How is a round robin worked out?',
        answer:
          '£1 a bet costs £10.00. With winners at 2.00, 3.00 and 4.00, the doubles return £26.00, the treble £24.00 and the single stakes about £30.00: £80.00 in all, a profit of £70.00.',
      },
      {
        question: 'What are the pros and cons of a round robin?',
        answer:
          'For: the single stakes about pay from one winner, and two winners add a double. Against: one winner rarely covers the 10 stakes. If only the 4.00 selection wins, £1 a bet returns £6.00, a loss of £4.00.',
      },
      {
        question: 'Which round robin does the calculator work out?',
        answer:
          'The UK round robin: the 10 bets on three selections described above. In the US a round robin means a set of parlays, which you can work out here with the doubles or trebles calculator.',
      },
    ],
    keywords: ['round robin calc', 'round robin bet calculator', 'roundrobin calculator', 'round robbin calculator'],
  }),
  betTypePage('trixie-calculator', GLOBAL, 'trixie', {
    title: 'Trixie Calculator - Each Way & Rule 4',
    heading: 'Trixie Calculator',
    description:
      'A Trixie calculator for 4 bets on 3 selections: 3 doubles and a treble, with each way, Rule 4, dead heats and void selections, line by line.',
    intro:
      'Enter three prices and your stake per bet to see what a Trixie costs and what it returns. Each of the four bets is settled line by line, with each way, Rule 4 and dead heats when you need them.',
    summary: 'Four bets on three selections: three doubles and a treble. Two winners are enough for a return.',
    reference: { selections: '3', bets: '4', covers: 'Three doubles and a treble.' },
    related: ['patent-calculator', 'yankee-calculator', 'round-robin-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a Trixie bet?',
        answer: 'A Trixie is 4 bets on 3 selections: 3 doubles and 1 treble. There are no singles, so it needs at least two winners to return anything.',
      },
      {
        question: 'How is a Trixie worked out?',
        answer:
          '£1 a bet costs £4.00. With winners at 2.00, 3.00 and 4.00, the doubles return £26.00 and the treble £24.00: £50.00 in all, a profit of £46.00.',
      },
      {
        question: 'What are the pros and cons of a Trixie?',
        answer:
          'For: two winners pay a double, so one loser does not end the bet. Against: one winner returns nothing, and two can return little. If the 4.00 selection loses, £1 a bet returns £6.00, a profit of only £2.00.',
      },
      {
        question: 'What is the difference between a Trixie and a Patent?',
        answer:
          'A Patent adds a single on each selection, making 7 bets instead of 4 on the same three selections. Choose a Patent if you want one winner to return something.',
      },
    ],
    keywords: ['trixie calc', 'trixy calculator', 'trixie bet calculator', 'trixie each way calculator', '3 horse perm calculator'],
  }),
  betTypePage('patent-calculator', GLOBAL, 'patent', {
    title: 'Patent Calculator - Each Way & Rule 4',
    heading: 'Patent Calculator',
    description:
      'A Patent calculator for 7 bets on 3 selections: 3 singles, 3 doubles and a treble, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter three prices and your stake per bet to see what a Patent costs and what it returns. All seven bets are settled line by line, from the singles to the treble.',
    summary: 'Seven bets on three selections: three singles, three doubles and a treble. One winner still pays its single.',
    reference: { selections: '3', bets: '7', covers: 'Three singles, three doubles and a treble.' },
    related: ['trixie-calculator', 'lucky-15-calculator', 'round-robin-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a Patent bet?',
        answer: 'A Patent is 7 bets on 3 selections: 3 singles, 3 doubles and 1 treble. It is a Trixie with a single on each selection added.',
      },
      {
        question: 'How is a Patent worked out?',
        answer:
          '£1 a bet costs £7.00. With winners at 2.00, 3.00 and 4.00, the singles return £9.00, the doubles £26.00 and the treble £24.00: £59.00 in all, a profit of £52.00.',
      },
      {
        question: 'What are the pros and cons of a Patent?',
        answer:
          'For: one winner pays its single, and more winners add the doubles and the treble. Against: one winner at short odds returns less than the outlay. If only the 4.00 selection wins, £1 a bet returns £4.00, a loss of £3.00.',
      },
      {
        question: 'How much does a Patent cost each way?',
        answer:
          'Twice as much, because each way gives every bet a win part and a place part, making 14 stakes. £1 a bet each way is £14.00 in all.',
      },
    ],
    keywords: ['patent calc', 'patent bet calculator', 'patent each way calculator', 'pattent calculator'],
  }),
  betTypePage('yankee-calculator', GLOBAL, 'yankee', {
    title: 'Yankee Calculator - Each Way & Rule 4',
    heading: 'Yankee Calculator',
    description:
      'A Yankee calculator for 11 bets on 4 selections: 6 doubles, 4 trebles and a four-fold, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter four prices and your stake per bet to see what a Yankee costs and what it returns. All 11 bets are settled line by line, with each way, Rule 4 and dead heats when you need them.',
    summary: 'Eleven bets on four selections: six doubles, four trebles and a four-fold. Two winners are enough for a return.',
    reference: { selections: '4', bets: '11', covers: 'Six doubles, four trebles and a four-fold.' },
    related: ['lucky-15-calculator', 'trixie-calculator', 'super-yankee-calculator', 'accumulator-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a Yankee bet?',
        answer:
          'A Yankee is 11 bets on 4 selections: 6 doubles, 4 trebles and 1 four-fold. There are no singles, so it needs two winners to return anything.',
      },
      {
        question: 'How is a Yankee worked out?',
        answer:
          '£1 a bet costs £11.00. With winners at 2.00, 3.00, 4.00 and 5.00, the doubles return £71.00, the trebles £154.00 and the four-fold £120.00: £345.00 in all, a profit of £334.00.',
      },
      {
        question: 'What are the pros and cons of a Yankee?',
        answer:
          'For: two winners pay a double, and each extra winner adds trebles and the four-fold. Against: one winner returns nothing. With only the 4.00 and 5.00 selections winning, £1 a bet returns £20.00, a profit of £9.00.',
      },
      {
        question: 'What is the difference between a Yankee and a Lucky 15?',
        answer:
          'A Lucky 15 adds a single on each of the four selections, making 15 bets instead of 11, so one winner can return something. A Yankee needs two.',
      },
    ],
    keywords: ['yankee calc', 'yankee bet calculator', 'yankee each way calculator', 'yankie calculator'],
  }),
  betTypePage('super-yankee-calculator', GLOBAL, 'super-yankee', {
    title: 'Super Yankee Calculator - Each Way & Rule 4',
    heading: 'Super Yankee Calculator',
    description:
      'A Super Yankee calculator for 26 bets on 5 selections, from 10 doubles to a five-fold, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter five prices and your stake per bet to see what a Super Yankee costs and what it returns. All 26 bets are settled line by line.',
    summary: 'Twenty-six bets on five selections, from ten doubles up to a five-fold. Also called a Canadian.',
    reference: { selections: '5', bets: '26', covers: 'Ten doubles, ten trebles, five four-folds and a five-fold.' },
    related: ['yankee-calculator', 'lucky-31-calculator', 'heinz-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a Super Yankee bet?',
        answer:
          'A Super Yankee, also called a Canadian, is 26 bets on 5 selections: 10 doubles, 10 trebles, 5 four-folds and 1 five-fold. There are no singles.',
      },
      {
        question: 'How is a Super Yankee worked out?',
        answer:
          '£1 a bet costs £26.00. With all five winning at 2.00, the doubles return £40.00, the trebles £80.00, the four-folds £80.00 and the five-fold £32.00: £232.00 in all, a profit of £206.00.',
      },
      {
        question: 'What are the pros and cons of a Super Yankee?',
        answer:
          'For: two winners pay a double, and five winners pay every bet. Against: the outlay is 26 stakes, and two winners rarely cover it. With two winners at 3.00, £1 a bet returns £9.00, a loss of £17.00.',
      },
      {
        question: 'How much does a Super Yankee cost each way?',
        answer:
          'Twice the 26 stakes, because each way gives every bet a win part and a place part. £1 a bet each way is £52.00. Set the stake to Total and the calculator splits one amount across all 52 stakes for you.',
      },
    ],
    keywords: ['super yankee calc', 'canadian bet calculator', 'super yankee bet calculator', 'super yankie calculator'],
  }),
  betTypePage('lucky-31-calculator', GLOBAL, 'lucky-31', {
    title: 'Lucky 31 Calculator - Each Way & Rule 4',
    heading: 'Lucky 31 Calculator',
    description:
      'A Lucky 31 calculator for 31 bets on 5 selections, from 5 singles to a five-fold, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter five prices and your stake per bet to see what a Lucky 31 costs and what it returns. All 31 bets, from the singles to the five-fold, are settled line by line.',
    summary: 'Thirty-one bets on five selections, from five singles up to a five-fold. One winner still pays its single.',
    reference: { selections: '5', bets: '31', covers: 'Five singles, ten doubles, ten trebles, five four-folds and a five-fold.' },
    related: ['lucky-15-calculator', 'super-yankee-calculator', 'lucky-63-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a Lucky 31 bet?',
        answer:
          'A Lucky 31 is 31 bets on 5 selections: 5 singles, 10 doubles, 10 trebles, 5 four-folds and 1 five-fold. It is a Super Yankee with a single on each selection added.',
      },
      {
        question: 'How is a Lucky 31 worked out?',
        answer:
          '£1 a bet costs £31.00. With all five winning at 2.00, the singles return £10.00, the doubles £40.00, the trebles £80.00, the four-folds £80.00 and the five-fold £32.00: £242.00 in all, a profit of £211.00.',
      },
      {
        question: 'What are the pros and cons of a Lucky 31?',
        answer:
          'For: one winner pays its single, so a winner never leaves you with nothing. Against: one winner seldom covers 31 stakes. If one selection wins at 6.00, £1 a bet returns £6.00, a loss of £25.00.',
      },
      {
        question: 'How does Rule 4 affect a Lucky 31?',
        answer:
          "A Rule 4 deduction comes off that selection's winnings in all 16 bets it is part of, from its single to the five-fold. Enter the pence once on the selection and every bet uses it, before any dead heat is applied.",
      },
    ],
    keywords: ['lucky 31 calc', 'lucky thirty one calculator', 'lucky 31 bet calculator', 'luckey 31 calculator'],
  }),
  betTypePage('heinz-calculator', GLOBAL, 'heinz', {
    title: 'Heinz Calculator - Each Way & Rule 4',
    heading: 'Heinz Calculator',
    description:
      'A Heinz calculator for 57 bets on 6 selections, from 15 doubles to a six-fold, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter six prices and your stake per bet to see what a Heinz costs and what it returns. All 57 bets are settled line by line.',
    summary: 'Fifty-seven bets on six selections, from fifteen doubles up to a six-fold.',
    reference: { selections: '6', bets: '57', covers: 'Fifteen doubles, twenty trebles, fifteen four-folds, six five-folds and a six-fold.' },
    related: ['super-yankee-calculator', 'lucky-63-calculator', 'super-heinz-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a Heinz bet?',
        answer:
          'A Heinz is 57 bets on 6 selections: 15 doubles, 20 trebles, 15 four-folds, 6 five-folds and 1 six-fold. There are no singles.',
      },
      {
        question: 'How is a Heinz worked out?',
        answer:
          '£1 a bet costs £57.00. With all six winning at 2.00, the bet returns £716.00, a profit of £659.00. The working shows the return from each group of bets, from the doubles up to the six-fold.',
      },
      {
        question: 'What are the pros and cons of a Heinz?',
        answer:
          'For: two winners pay a double, and each extra winner brings in many more bets. Against: 57 stakes is a big outlay, and two winners rarely cover it. With two winners at 3.00, £1 a bet returns £9.00, a loss of £48.00.',
      },
      {
        question: 'How much does a Heinz cost each way?',
        answer:
          'Each way doubles all 57 bets, so £1 a bet each way is £114.00. Set the stake to Total to see what the amount you choose buys per bet.',
      },
    ],
    keywords: ['heinz calc', 'heinz bet calculator', 'heinz each way calculator', 'hienz calculator'],
  }),
  betTypePage('lucky-63-calculator', GLOBAL, 'lucky-63', {
    title: 'Lucky 63 Calculator - Each Way & Rule 4',
    heading: 'Lucky 63 Calculator',
    description:
      'A Lucky 63 calculator for 63 bets on 6 selections, from 6 singles to a six-fold, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter six prices and your stake per bet to see what a Lucky 63 costs and what it returns. All 63 bets, from the six singles to the six-fold, are settled line by line.',
    summary: 'Sixty-three bets on six selections, from six singles up to a six-fold.',
    reference: {
      selections: '6',
      bets: '63',
      covers: 'Six singles, fifteen doubles, twenty trebles, fifteen four-folds, six five-folds and a six-fold.',
    },
    related: ['lucky-31-calculator', 'heinz-calculator', 'lucky-15-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a Lucky 63 bet?',
        answer:
          'A Lucky 63 is 63 bets on 6 selections: 6 singles, 15 doubles, 20 trebles, 15 four-folds, 6 five-folds and 1 six-fold. It is a Heinz with a single on each selection added.',
      },
      {
        question: 'How is a Lucky 63 worked out?',
        answer: '£1 a bet costs £63.00. With all six winning at 2.00, the bet returns £728.00, a profit of £665.00.',
      },
      {
        question: 'What are the pros and cons of a Lucky 63?',
        answer:
          'For: every selection has a single, so one winner pays something. Against: the outlay is 63 stakes. If one selection wins at 6.00, £1 a bet returns £6.00, a loss of £57.00.',
      },
      {
        question: 'What happens to a Lucky 63 if a selection is a non-runner?',
        answer:
          'It counts as odds of 1.00 in every bet it is part of, so its single hands back the stake and the other bets carry on with the five selections left. Mark it Void to see the new return.',
      },
    ],
    keywords: ['lucky 63 calc', 'lucky sixty three calculator', 'lucky 63 bet calculator', 'luckey 63 calculator'],
  }),
  betTypePage('super-heinz-calculator', GLOBAL, 'super-heinz', {
    title: 'Super Heinz Calculator - Each Way & Rule 4',
    heading: 'Super Heinz Calculator',
    description:
      'A Super Heinz calculator for 120 bets on 7 selections, from 21 doubles to a seven-fold, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter seven prices and your stake per bet to see what a Super Heinz costs and what it returns. All 120 bets are settled line by line.',
    summary: '120 bets on seven selections, from 21 doubles up to a seven-fold.',
    reference: { selections: '7', bets: '120', covers: 'Every double, treble and bigger fold up to a seven-fold.' },
    related: ['heinz-calculator', 'goliath-calculator', 'lucky-63-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a Super Heinz bet?',
        answer:
          'A Super Heinz is 120 bets on 7 selections: 21 doubles, 35 trebles, 35 four-folds, 21 five-folds, 7 six-folds and 1 seven-fold. There are no singles.',
      },
      {
        question: 'How is a Super Heinz worked out?',
        answer: '£1 a bet costs £120.00. With all seven winning at 2.00, the bet returns £2,172.00, a profit of £2,052.00.',
      },
      {
        question: 'What are the pros and cons of a Super Heinz?',
        answer:
          'For: any two winners pay, and the return climbs steeply with each extra winner. Against: 120 stakes is a large outlay, and three winners at modest prices return little of it. With three winners at 3.00, £1 a bet returns £54.00, a loss of £66.00.',
      },
      {
        question: 'How do I keep a Super Heinz affordable?',
        answer:
          'Decide the total first, then set the stake to Total. The calculator divides it across the 120 bets, and tells you when it does not split into whole pence.',
      },
    ],
    keywords: ['super heinz calc', 'super heinz bet calculator', 'super hienz calculator', 'super heinz each way calculator'],
  }),
  betTypePage('goliath-calculator', GLOBAL, 'goliath', {
    title: 'Goliath Calculator - Each Way & Rule 4',
    heading: 'Goliath Calculator',
    description:
      'A Goliath calculator for 247 bets on 8 selections, from 28 doubles to an eight-fold, with each way, Rule 4, dead heats and void selections.',
    intro:
      'Enter eight prices and your stake per bet to see what a Goliath costs and what it returns. All 247 bets are settled line by line.',
    summary: '247 bets on eight selections, from 28 doubles up to an eight-fold.',
    reference: { selections: '8', bets: '247', covers: 'Every double, treble and bigger fold up to an eight-fold.' },
    related: ['super-heinz-calculator', 'heinz-calculator', 'lucky-63-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a Goliath bet?',
        answer:
          'A Goliath is 247 bets on 8 selections: 28 doubles, 56 trebles, 70 four-folds, 56 five-folds, 28 six-folds, 8 seven-folds and 1 eight-fold.',
      },
      {
        question: 'How is a Goliath worked out?',
        answer: '£1 a bet costs £247.00. With all eight winning at 2.00, the bet returns £6,544.00, a profit of £6,297.00.',
      },
      {
        question: 'What are the pros and cons of a Goliath?',
        answer:
          'For: it covers every combination of eight selections, so any two winners pay. Against: 247 stakes is the largest outlay of any full-cover bet here. With three winners at 3.00, £1 a bet returns £54.00, a loss of £193.00.',
      },
      {
        question: 'Can I check every bet in a Goliath?',
        answer:
          'Yes. How this was worked out lists all 247 lines, grouped from the doubles to the eight-fold, with the price and return of each, so you can check any one against your bet slip.',
      },
    ],
    keywords: ['goliath calc', 'goliath bet calculator', 'goliath each way calculator', 'goliah calculator'],
  }),
  toolPage('odds-calculator', 'odds-converter', AU, {
    title: 'Odds Calculator - Convert Decimal, Fractional & American',
    heading: 'Odds Calculator',
    description:
      'Convert odds between decimal, fractional and American, and see the chance each price implies. Type 3.50, 5/2, +250 or evens.',
    intro:
      'Type a price in any format to see it as decimal, fractional and American odds, with the chance it implies. Handy when a form guide or an overseas market quotes a price you do not use.',
    summary: 'Converts any price between decimal, fractional and American odds, and shows the chance it implies.',
    reference: { selections: '1 price', bets: 'None', covers: 'Decimal, fractional and American odds, with the implied chance.' },
    related: ['multi-calculator', 'each-way-calculator', 'lay-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What are decimal, fractional and American odds?',
        answer:
          'Three ways of writing the same price. Decimal odds include your stake (3.50), fractional odds show the winnings against the stake (5/2), and American odds show the winnings on 100, or the stake needed to win 100 (+250).',
      },
      {
        question: 'How do I convert odds and work out a return?',
        answer:
          'For decimal, divide the fraction and add one, so 5/2 is 3.50. Then multiply by your stake: $10 at 3.50 returns $35.00, a profit of $25.00. +250 is the same price, so it returns the same.',
      },
      {
        question: 'Which odds format is best?',
        answer:
          'Decimal odds already include the stake and are the easiest to multiply in a multi. Fractional odds show the profit at a glance but are hard to add up. American odds suit US markets, but plus and minus prices work differently.',
      },
      {
        question: 'What is implied chance?',
        answer:
          "One divided by the decimal odds, as a percentage: 3.50 implies about 29%. Add up the implied chances across a whole market and the total comes to more than 100%, which is the bookmaker's margin. It is what the price suggests, not a prediction.",
      },
    ],
    keywords: ['odds converter', 'odds calc', 'decimal to fraction odds', 'fractional odds calculator', 'american odds converter', 'odds convertor', 'implied probability calculator'],
  }),
  toolPage('odds-calculator', 'odds-converter', GLOBAL, {
    title: 'Odds Calculator - Convert Decimal, Fractional & American',
    heading: 'Odds Calculator',
    description:
      'A sports odds calculator: convert decimal, fractional and American odds and see the chance each price implies. Type 5/2, 3.50, +250 or evens.',
    intro:
      'Type a price in any format to see it as fractional, decimal and American odds, with the chance it implies. Use it as a sports odds calculator for any market, from football to racing.',
    summary: 'Converts any price between fractional, decimal and American odds, and shows the chance it implies.',
    reference: { selections: '1 price', bets: 'None', covers: 'Fractional, decimal and American odds, with the implied chance.' },
    related: ['each-way-calculator', 'accumulator-calculator', 'lay-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What are fractional, decimal and American odds?',
        answer:
          'Three ways of writing the same price. Fractional odds show the winnings against the stake (5/2), decimal odds include your stake (3.50), and American odds show the winnings on 100, or the stake needed to win 100 (+250).',
      },
      {
        question: 'How do I convert odds and work out a return?',
        answer:
          'For decimal, divide the fraction and add one, so 5/2 is 3.50 and evens is 2.00. Then multiply by your stake: £10 at 5/2 returns £35.00, a profit of £25.00. +250 is the same price, so it returns the same.',
      },
      {
        question: 'Which odds format is best?',
        answer:
          'Fractional odds show the profit at a glance but are hard to add up. Decimal odds already include the stake and are the easiest to multiply in an accumulator. American odds suit US markets, but plus and minus prices work differently.',
      },
      {
        question: 'What is implied chance?',
        answer:
          "One divided by the decimal odds, as a percentage: 5/2 implies about 29%. Add up the implied chances across a whole market and the total comes to more than 100%, which is the bookmaker's margin. It is what the price suggests, not a prediction.",
      },
    ],
    keywords: [
      'odds converter',
      'odds calc',
      'sports odds calculator',
      'decimal to fraction odds',
      'fractional odds calculator',
      'american odds converter',
      'odds convertor',
      'implied probability calculator',
    ],
  }),
  toolPage('lay-calculator', 'lay', AU, {
    title: 'Lay Calculator - Lay Stake, Liability & Commission',
    heading: 'Lay Calculator',
    description:
      'Work out a lay stake from your back stake and odds, the lay odds and the commission rate, with the liability and the result whether the back bet wins or loses.',
    intro:
      'Enter your back stake and odds, the lay odds and your exchange commission to see the lay stake that leaves almost the same result whichever way the bet goes, and the liability it carries.',
    summary: 'The lay stake, liability and result either way when you lay a selection you have backed.',
    reference: { selections: '1', bets: '1 back, 1 lay', covers: 'The lay stake and liability that match a back bet.' },
    related: ['odds-calculator', 'each-way-calculator', 'multi-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a lay bet?',
        answer:
          'A lay bet is a bet against a selection winning. You take the stake of the person backing it, and if it wins you pay out at the lay odds. That payout is your liability.',
      },
      {
        question: 'How is the lay stake worked out?',
        answer:
          'Back stake times back odds, divided by the lay odds less the commission rate. Backing $10 at 3.00 and laying at 3.20 with 2% commission takes a lay stake of $9.43, with a liability of $20.75. The result is a loss of $0.75 if the back bet wins and $0.76 if it loses.',
      },
      {
        question: 'What are the pros and cons of laying?',
        answer:
          'For: a matched lay stake fixes your result before the event, whichever way it goes. Against: the liability can be several times the lay stake at long odds, and commission and the gap between back and lay odds usually leave a small loss.',
      },
      {
        question: 'Where does commission come in?',
        answer:
          'Commission is a percentage taken from a winning lay stake. Enter the rate your exchange charges and it is built into every figure.',
      },
    ],
    keywords: ['lay bet calculator', 'lay betting calculator', 'lay calc', 'exchange calculator', 'lay bet calculater'],
  }),
  toolPage('lay-calculator', 'lay', GLOBAL, {
    title: 'Lay Calculator - Lay Stake, Liability & Commission',
    heading: 'Lay Calculator',
    description:
      'Work out a lay stake from your back stake and odds, the lay odds and the commission rate, with the liability and the result whether the back bet wins or loses.',
    intro:
      'Enter your back stake and odds, the lay odds and your exchange commission to see the lay stake that leaves almost the same result whichever way the bet goes, and the liability it carries.',
    summary: 'The lay stake, liability and result either way when you lay a selection you have backed.',
    reference: { selections: '1', bets: '1 back, 1 lay', covers: 'The lay stake and liability that match a back bet.' },
    related: ['odds-calculator', 'each-way-calculator', 'accumulator-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a lay bet?',
        answer:
          'A lay bet is a bet against a selection winning. You take the stake of the person backing it, and if it wins you pay out at the lay odds. That payout is your liability.',
      },
      {
        question: 'How is the lay stake worked out?',
        answer:
          'Back stake times back odds, divided by the lay odds less the commission rate. Backing £10 at 3.00 and laying at 3.20 with 2% commission takes a lay stake of £9.43, with a liability of £20.75. The result is a loss of £0.75 if the back bet wins and £0.76 if it loses.',
      },
      {
        question: 'What are the pros and cons of laying?',
        answer:
          'For: a matched lay stake fixes your result before the event, whichever way it goes. Against: the liability can be several times the lay stake at long odds, and commission and the gap between back and lay odds usually leave a small loss.',
      },
      {
        question: 'Where does commission come in?',
        answer:
          'Commission is a percentage taken from a winning lay stake. Enter the rate your exchange charges and it is built into every figure.',
      },
    ],
    keywords: ['lay bet calculator', 'lay betting calculator', 'lay calc', 'exchange calculator', 'lay bet calculater'],
  }),
  toolPage('flexi-calculator', 'exotics', AU, {
    title: 'Flexi Calculator - Trifecta, First Four & Quaddie',
    heading: 'Flexi Calculator',
    description:
      'Work out the combinations, flexi percentage and an estimated return from the dividend for a trifecta, first four or quaddie.',
    intro:
      'Pick your runners for a trifecta, first four or quaddie and enter your outlay to see the combinations and the flexi percentage it buys. Add the dividend once it is declared for an estimated return.',
    summary: 'Trifecta, first four and quaddie combinations, with the flexi percentage your outlay buys and an estimated return.',
    reference: { selections: '3 or more runners', bets: 'Every combination', covers: 'Trifecta, first four and quaddie flexi bets.' },
    related: ['each-way-calculator', 'multi-calculator', 'odds-calculator'],
    explainers: [],
    faq: [
      {
        question: 'What is a flexi bet?',
        answer:
          'A flexi bet covers every combination for the amount you choose, and you are paid that share of the dividend for a $1 unit. Your outlay divided by the number of combinations is your flexi percentage.',
      },
      {
        question: 'How is a flexi bet worked out?',
        answer:
          '$9.00 on 18 combinations is a 50% flexi. If the dividend for $1 is $120.00, the estimated return is $60.00. It stays an estimate: the tote sets the dividend, and some totes round flexi payouts.',
      },
      {
        question: 'What are the pros and cons of a flexi bet?',
        answer:
          'For: you can cover more runners than a full unit on every combination would let you afford. Against: a smaller flexi percentage takes a smaller share of the dividend, and the tote sets a minimum flexi of 1%.',
      },
      {
        question: 'How are quaddie combinations counted?',
        answer:
          'Multiply the number of runners picked in each of the four legs. Two, three, one and four runners make 2 × 3 × 1 × 4 = 24 combinations.',
      },
    ],
    keywords: ['flexi calculator', 'trifecta calculator', 'first four calculator', 'quaddie calculator', 'flexi bet calc', 'trifecta calculater', 'quadie calculator'],
  }),
  dutchingPage(AU, { type: 'dutching', oddsFormat: 'decimal' }, ['each-way-calculator', 'odds-calculator', 'lay-calculator'], {
    selections: ['2.50', '4.00', '5.00'],
    total: '$85.00',
    stakes: '$40.00, $25.00 and $20.00',
    winnerReturn: '$100.00',
    profit: '$15.00',
    overSelections: '1.80 and 2.00',
    overTotal: '$100.00',
    overReturns: '$94.73 or $94.74',
  }),
  dutchingPage(GLOBAL, { type: 'dutching', oddsFormat: 'fractional' }, ['each-way-calculator', 'odds-calculator', 'lay-calculator'], {
    selections: ['6/4', '3/1', '4/1'],
    total: '£85.00',
    stakes: '£40.00, £25.00 and £20.00',
    winnerReturn: '£100.00',
    profit: '£15.00',
    overSelections: '4/5 and evens',
    overTotal: '£100.00',
    overReturns: '£94.73 or £94.74',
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
