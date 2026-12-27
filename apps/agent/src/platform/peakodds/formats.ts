// PeakOdds' own formats: the `preview` post type and the three layouts behind
// it, and the shapes its guides and explainers take. They are spread into the
// shared catalogue, and PeakOdds selects them by id. None of SleekDrops'
// shopping shapes is offered here: their sections are written for buyers
// choosing a product, which is not what a PunterGang reader is doing.
//
// What is missing is deliberate. Competitor previews carry a bookmaker column,
// unit stakes and a sign-up offer under every pick; those are the referral
// parts, and none of them is here. The responsible-gambling footer is not a
// section either: the assembler appends it from the edition's data, so no
// model ever writes it.
import { KEY_TAKEAWAYS_OPENING, KEY_TAKEAWAYS_SECTION, READABILITY_LIMITS } from '../../content/readability.js';
import type { PostTypeDef } from '../../content/catalogue.js';
import type { ArticleShape, ShapeSection } from '../../content/shapes.js';

/**
 * The picks table header, column for column. `content/compliance.ts` rejects any other.
 * Mirrors apps/peakodds/src/lib/picks.ts (PICKS_HEADER), which draws only a table with this header as picks.
 */
export const PICKS_TABLE_COLUMNS = ['Market', 'Selection', 'Indicative odds (decimal)', 'As at'] as const;

export const PEAKODDS_POST_TYPES: PostTypeDef[] = [
  {
    id: 'preview',
    description:
      'tips for an upcoming fixture, round or player/award market - a picks table with indicative decimal odds and the time each price was seen, the reasoning for each pick, and a hedged verdict. Event-bound: it expires at the start time.',
  },
];

/**
 * What the shared post types mean on PunterGang. The catalogue's own wording
 * is SleekDrops' ("best X for Y" buying guide, at least three contenders),
 * which would ask a PunterGang writer for products.
 */
export const PEAKODDS_POST_TYPE_WORDING: Readonly<Record<string, string>> = {
  article:
    'betting analysis of one development, fixture, market or bet type - what it means for the markets, the evidence for and against, and a closing bet-or-pass call. Plain English, no length minimum.',
  guide:
    'a plain-English betting guide to a competition, team, market or betting concept - the numbers that matter, what they mean for the markets, how that reading could be wrong, and a closing bet-or-pass call. Scannable over long: no word minimum.',
};

const BET_CALL_PURPOSE =
  'The call: a hedged lean - the market, the selection and its indicative decimal price with where and when it was seen - or an explicit pass, with the reason in a sentence or two either way. Never a certainty, a stake size or a multi. A topic with no betting market at all says so here in one sentence and makes no call.';

/** The closing section every PunterGang article and guide shape ends on. */
const BET_CALL_SECTION: ShapeSection = {
  kind: 'bet-call',
  label: 'Bet or pass',
  required: true,
  slot: 'close',
  purpose: BET_CALL_PURPOSE,
  carriesAnswer: false,
};

/**
 * The call PunterGang's articles and guides close on, and what the writer, the
 * editor and the reviewer are told about it. A preview has its own picks and verdict.
 */
export const PEAKODDS_BET_CALL = {
  postTypes: ['article', 'guide'],
  rule: `${BET_CALL_SECTION.label} - this piece is betting analysis, not a news report, and it closes
on a "${BET_CALL_SECTION.label}" section. ${BET_CALL_PURPOSE}`,
} as const;

const PICKS_TABLE_PURPOSE = `A markdown table with exactly these columns, in this order: ${PICKS_TABLE_COLUMNS.join(' | ')}.
One row per pick. "Indicative odds (decimal)" is a bare decimal price such as 1.85 - never fractional, never American, never a currency symbol.
"As at" is when that price was seen, written YYYY-MM-DD HH:MM with an explicit zone (UTC, UTC+10, AEST, AEDT).
Every price comes from an odds-comparison or news source in the dossier; a price that only a bookmaker's own page shows is left out, and so is its row.
No bookmaker column, no stake or unit column, no bookmaker named anywhere in the table.`;

const VERDICT_PURPOSE =
  'The overall lean in two or three sentences, hedged in plain words: it can be wrong, and the prices are subject to change. No certainty language, no staking advice.';

const NO_FOOTER_NOTE = `Do not write a responsible-gambling notice, a helpline or an 18+ line - the
site appends the one for this edition to every article.`;

export const PEAKODDS_SHAPES: ArticleShape[] = [
  {
    id: 'match-preview',
    description:
      'One fixture: summary bullets, a picks table of indicative decimal odds with the time each was seen, the reasoning for each pick, then a hedged verdict.',
    name: 'Match preview with tips',
    openingStyle: `Open with three to five summary bullets: the fixture, its start time with an
explicit time zone, the one fact that shapes the game, and the lean. No
scene-setting and no hype. ${NO_FOOTER_NOTE}`,
    passageBudget: { passages: 2, words: { min: 40, max: 60 } },
    faq: 'omit',
    postTypes: ['preview'],
    serpFormats: ['match preview', 'preview', 'tips', 'prediction', 'betting tips'],
    sections: [
      {
        kind: 'summary',
        label: 'The short version',
        required: true,
        slot: 'open',
        purpose: 'Three to five bullets: fixture, start time and zone, the deciding fact, the lean.',
        carriesAnswer: true,
      },
      {
        kind: 'picks-table',
        label: 'The picks',
        required: true,
        slot: 'open',
        purpose: PICKS_TABLE_PURPOSE,
        carriesAnswer: false,
      },
      {
        kind: 'context',
        label: 'Team news and form',
        required: true,
        slot: 'body',
        purpose:
          'Selections, injuries, recent form and the match-up that matters, each from a dated source in the dossier.',
        carriesAnswer: false,
      },
      {
        kind: 'pick-reasoning',
        label: 'Why <selection>',
        required: true,
        slot: 'body',
        purpose:
          'One per row of the picks table: the evidence for it, what would make it lose, and the price as at its stated time.',
        carriesAnswer: true,
        repeats: true,
      },
      {
        kind: 'verdict',
        label: 'Verdict',
        required: true,
        slot: 'close',
        purpose: VERDICT_PURPOSE,
        carriesAnswer: false,
      },
    ],
  },
  {
    id: 'round-roundup',
    description:
      'A whole round or weekend: one summary bullet per game, a single picks table across the round, short reasoning per game, then a hedged verdict on the round.',
    name: 'Round and weekend roundup',
    openingStyle: `Open with one bullet per game in start-time order, each with its start time and
an explicit time zone and the lean in a few words. ${NO_FOOTER_NOTE}`,
    passageBudget: { passages: 2, words: { min: 35, max: 55 } },
    faq: 'omit',
    postTypes: ['preview'],
    serpFormats: ['round', 'weekend', 'roundup', 'every game', 'tips for every'],
    sections: [
      {
        kind: 'summary',
        label: 'The round at a glance',
        required: true,
        slot: 'open',
        purpose: 'One bullet per game: teams, start time and zone, the lean.',
        carriesAnswer: true,
      },
      {
        kind: 'picks-table',
        label: 'The picks for the round',
        required: true,
        slot: 'open',
        purpose: `${PICKS_TABLE_PURPOSE}\nName the game in the Market cell, e.g. "Swans v Lions - Head to head".`,
        carriesAnswer: false,
      },
      {
        kind: 'game',
        label: '<home> v <away>',
        required: true,
        slot: 'body',
        purpose:
          'One per game: the deciding team news or form, and the reasoning for its pick in the table. Short - a paragraph or two.',
        carriesAnswer: true,
        repeats: true,
      },
      {
        kind: 'verdict',
        label: 'Verdict on the round',
        required: true,
        slot: 'close',
        purpose: VERDICT_PURPOSE,
        carriesAnswer: false,
      },
    ],
  },
  {
    id: 'player-markets',
    description:
      'A player or award market: summary bullets, how the market is decided, a picks table of indicative decimal odds with the time each was seen, the reasoning per pick, then a hedged verdict.',
    name: 'Player and award markets',
    openingStyle: `Open with three to five summary bullets: the market, when it is decided (with an
explicit time zone), who leads it on the evidence, and the lean. ${NO_FOOTER_NOTE}`,
    passageBudget: { passages: 3, words: { min: 40, max: 60 } },
    faq: 'optional',
    postTypes: ['preview'],
    serpFormats: ['player', 'anytime', 'goalscorer', 'try scorer', 'disposals', 'props', 'award', 'medal', 'mvp'],
    sections: [
      {
        kind: 'summary',
        label: 'The short version',
        required: true,
        slot: 'open',
        purpose: 'Three to five bullets: the market, when it is decided, the leaders, the lean.',
        carriesAnswer: true,
      },
      {
        kind: 'market',
        label: 'How the market is decided',
        required: true,
        slot: 'open',
        purpose:
          'The rules that settle it - the voting system, the stat counted, dead-heat and void rules - from the governing body or a news source.',
        carriesAnswer: true,
      },
      {
        kind: 'picks-table',
        label: 'The picks',
        required: true,
        slot: 'body',
        purpose: PICKS_TABLE_PURPOSE,
        carriesAnswer: false,
      },
      {
        kind: 'pick-reasoning',
        label: 'Why <selection>',
        required: true,
        slot: 'body',
        purpose:
          'One per row of the picks table: the numbers behind the player, their role, and what would stop it landing.',
        carriesAnswer: true,
        repeats: true,
      },
      {
        kind: 'faq',
        label: 'FAQ',
        required: false,
        slot: 'close',
        purpose:
          'Only for real long-tail questions about the market the sections above leave open. Real questions ending in "?", answered in the passage word range.',
        carriesAnswer: false,
      },
      {
        kind: 'verdict',
        label: 'Verdict',
        required: true,
        slot: 'close',
        purpose: VERDICT_PURPOSE,
        carriesAnswer: false,
      },
    ],
  },
];

const TAKEAWAYS_OPENING = `${KEY_TAKEAWAYS_OPENING} Then go straight into the first
section: no scene-setting, no history of the sport and no hype.`;

const SCANNABLE_NOTE = `Short paragraphs - one to three sentences, never more than ${READABILITY_LIMITS.paragraphSentences} - and a
list, table or worked steps at least every ${READABILITY_LIMITS.paragraphsBetweenBreaks} paragraphs. Any sum or price-to-chance
working goes in a numbered list or a table, never through a paragraph.`;

/** PunterGang's guides and explainers. Every one opens with Key takeaways. */
export const PUNTERGANG_GUIDE_SHAPES: ArticleShape[] = [
  {
    id: 'punter-explainer',
    description:
      'How one bet type, market or rule works: key takeaways, what it means, how the price works with the chance it implies, a worked example in numbered steps, where it catches punters out, and a closing bet-or-pass call.',
    name: 'Betting explainer',
    openingStyle: `${TAKEAWAYS_OPENING}\n${SCANNABLE_NOTE} ${NO_FOOTER_NOTE}`,
    passageBudget: { passages: 2, words: { min: 30, max: 50 } },
    faq: 'optional',
    postTypes: ['article', 'guide'],
    serpFormats: ['explained', 'explainer', 'what is', 'meaning', 'how does', 'how-to', 'rules', 'definition'],
    sections: [
      KEY_TAKEAWAYS_SECTION,
      {
        kind: 'definition',
        label: 'What it means',
        required: true,
        slot: 'open',
        purpose: 'The bet, market or rule in two or three plain sentences, from the governing body or a news source in the dossier.',
        carriesAnswer: true,
      },
      {
        kind: 'pricing',
        label: 'How the price works',
        required: true,
        slot: 'body',
        purpose:
          'How it is priced, with each decimal price shown as the chance it implies, in a small table (price, implied chance). Every price is indicative, with its source and the time it was seen.',
        carriesAnswer: true,
      },
      {
        kind: 'worked-example',
        label: 'A worked example',
        required: true,
        slot: 'body',
        purpose:
          'One example as numbered steps, labelled as an illustration with made-up figures unless every number comes from the dossier. No stake sizes, no staking advice.',
        carriesAnswer: false,
      },
      {
        kind: 'pitfalls',
        label: 'Where it catches punters out',
        required: true,
        slot: 'body',
        purpose: 'A bulleted list of the rules, dead-heat or void terms and misreadings that most often surprise people, each with its source.',
        carriesAnswer: false,
      },
      {
        kind: 'faq',
        label: 'FAQ',
        required: false,
        slot: 'close',
        purpose:
          'Only for real long-tail questions the sections above leave open. Real questions ending in "?", answered in the passage word range.',
        carriesAnswer: false,
      },
      BET_CALL_SECTION,
    ],
  },
  {
    id: 'punter-guide',
    description:
      'A guide to a competition, team, window or market: key takeaways, the state of play, the numbers that matter in a table, one short section per team or angle, what it means for the markets, what could change the reading, and a closing bet-or-pass call.',
    name: 'Sport guide',
    openingStyle: `${TAKEAWAYS_OPENING}\n${SCANNABLE_NOTE} ${NO_FOOTER_NOTE}`,
    passageBudget: { passages: 2, words: { min: 35, max: 55 } },
    faq: 'optional',
    postTypes: ['guide', 'article'],
    serpFormats: ['guide', 'season', 'window', 'trends', 'stats', 'form guide', 'team totals', 'ladder', 'standings'],
    sections: [
      KEY_TAKEAWAYS_SECTION,
      {
        kind: 'state-of-play',
        label: 'Where things stand',
        required: true,
        slot: 'open',
        purpose: 'What has changed and when, from dated sources in the dossier, in two or three short paragraphs.',
        carriesAnswer: true,
      },
      {
        kind: 'numbers',
        label: 'The numbers that matter',
        required: true,
        slot: 'body',
        purpose:
          'A table of the figures the rest of the piece leans on - form, totals, results, indicative prices with their time and zone - each from a source in the dossier. Never a whole table copied from a data provider.',
        carriesAnswer: false,
      },
      {
        kind: 'angle',
        label: '<team or angle>',
        required: true,
        slot: 'body',
        purpose:
          'One per team, player group or angle: a short paragraph on what the evidence shows, then a bulleted list of the two or three facts behind it.',
        carriesAnswer: false,
        repeats: true,
      },
      {
        kind: 'markets',
        label: 'What it means for the markets',
        required: true,
        slot: 'body',
        purpose:
          'How the evidence lines up against the indicative prices, each shown as the chance it implies. A judgement, hedged in plain words - never a certainty, never a stake.',
        carriesAnswer: true,
      },
      {
        kind: 'risks',
        label: 'What could change this',
        required: true,
        slot: 'close',
        purpose: 'A bulleted list of the injuries, fixtures, rule changes or price moves that would undo the reading.',
        carriesAnswer: false,
      },
      {
        kind: 'faq',
        label: 'FAQ',
        required: false,
        slot: 'close',
        purpose:
          'Only for real long-tail questions the sections above leave open. Real questions ending in "?", answered in the passage word range.',
        carriesAnswer: false,
      },
      BET_CALL_SECTION,
    ],
  },
  {
    id: 'punter-questions',
    description:
      'The questions punters ask about a topic, in the order they ask them: key takeaways, then each question answered outright with a list or table under it, closing on the headline question, then a bet-or-pass call.',
    name: 'Punter questions',
    openingStyle: `${TAKEAWAYS_OPENING}\n${SCANNABLE_NOTE} ${NO_FOOTER_NOTE}`,
    passageBudget: { passages: 3, words: { min: 30, max: 50 } },
    faq: 'omit',
    postTypes: ['article', 'guide'],
    serpFormats: ['q&a', 'faq', 'questions', 'informational', 'can you', 'should you'],
    sections: [
      KEY_TAKEAWAYS_SECTION,
      {
        kind: 'question',
        label: '<question>?',
        required: true,
        slot: 'body',
        purpose:
          'One per question, in the order a punter asks them, answered outright in the first sentence, then a short list or table of the facts behind the answer. Every People Also Ask question the plan carries belongs here.',
        carriesAnswer: true,
        repeats: true,
      },
      {
        kind: 'final-question',
        label: '<the headline question>?',
        required: true,
        slot: 'close',
        purpose: 'The headline question answered outright, with how that answer could turn out wrong.',
        carriesAnswer: true,
      },
      BET_CALL_SECTION,
    ],
  },
];

/**
 * The myth-busting explainer: a belief punters hold, answered first and then
 * shown with the maths. It opens on the answer rather than Key takeaways,
 * because the answer is the passage search and answer engines quote.
 */
export const PUNTERGANG_MYTH_BUSTER_SHAPE: ArticleShape = {
  id: 'myth-buster',
  description:
    'A belief or question punters get wrong, answered with maths: the short answer first, the arithmetic worked step by step on a real, dated price, what it means for the reader, the questions punters ask, then a closing bet-or-pass call.',
  name: 'Myth-busting explainer',
  openingStyle: `Open with the short answer: the headline question or belief answered outright in
the first sentence, then the one reason it holds. No scene-setting, no history of
the sport and no hype.
Every figure in the piece is either arithmetic worked on the page or comes from a
dated source in the dossier, named with its date; a number that is neither is
left out. The headline and every heading explain - why, what, how it works - and
never promise a way to win, profit or beat the bookmaker.
${SCANNABLE_NOTE} ${NO_FOOTER_NOTE}`,
  passageBudget: { passages: 1, words: { min: 40, max: 60 } },
  faq: 'required',
  postTypes: ['article', 'guide'],
  serpFormats: ['myth', 'myth-busting', 'misconception', 'debunk', 'truth about', 'does it work'],
  sections: [
    {
      kind: 'short-answer',
      label: 'The short answer',
      required: true,
      slot: 'open',
      purpose:
        'The headline question or belief answered outright in the first sentence, then the one reason it holds, in two or three plain sentences.',
      carriesAnswer: true,
    },
    {
      kind: 'worked-example',
      label: 'The worked example',
      required: true,
      slot: 'body',
      purpose:
        'The maths as numbered steps or a table, built on one real example: an indicative decimal price from an odds-comparison or news source in the dossier, with the time it was seen and an explicit time zone. Every other figure is worked from it on the page. No bookmaker named, no stake sizes, no staking advice.',
      carriesAnswer: false,
    },
    {
      kind: 'what-it-means',
      label: 'What this means for you',
      required: true,
      slot: 'body',
      purpose:
        'What the maths changes about how a punter reads a price, a tip or a run of results, and what it does not show. Never framed as a way to win, profit, beat the bookmaker or make money.',
      carriesAnswer: false,
    },
    {
      kind: 'faq',
      label: 'Questions punters ask',
      required: true,
      slot: 'close',
      purpose:
        'The real questions punters ask about this belief, from the plan\'s People Also Ask list where it has them. Each one a real question ending in "?", answered in the passage word range.',
      carriesAnswer: false,
    },
    BET_CALL_SECTION,
  ],
};
