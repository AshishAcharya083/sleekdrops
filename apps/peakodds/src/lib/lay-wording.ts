// What the lay calculator may never say. Laying does not remove risk, so its
// copy never promises a safe or certain result, and it stays exchange-neutral:
// it names no exchange or bookmaker, so nothing on the page reads as a referral.

/** Phrases that promise a safe or certain result, matched in any case. */
export const BANNED_LAY_PHRASES: readonly string[] = ['risk-free', 'risk free', 'guaranteed', 'sure profit'];

/** Betting exchanges and bookmakers punters on either edition would know, matched as whole words in any case. */
export const BETTING_BRAND_NAMES: readonly string[] = [
  'Betfair',
  'Smarkets',
  'Matchbook',
  'Betdaq',
  'BetConnect',
  'Bet365',
  'Sportsbet',
  'Ladbrokes',
  'Neds',
  'PointsBet',
  'Unibet',
  'Betway',
  'William Hill',
  'Paddy Power',
  'Sky Bet',
  'Betfred',
  'BoyleSports',
  'BetVictor',
  '888sport',
  'Bluebet',
  'Palmerbet',
  'Betr',
  'DraftKings',
  'FanDuel',
  'BetMGM',
];

/** The TAB is also an everyday word, so only its capitalised name counts. */
const TAB_NAME = /\bTAB\b/;

/** Every banned phrase and betting brand `text` contains, as written in the lists above. */
export function layWordingBreaches(text: string): string[] {
  const lower = text.toLowerCase();
  const phrases = BANNED_LAY_PHRASES.filter((phrase) => lower.includes(phrase));
  const brands = BETTING_BRAND_NAMES.filter((name) => wholeWord(name).test(text));
  return [...phrases, ...brands, ...(TAB_NAME.test(text) ? ['TAB'] : [])];
}

function wholeWord(name: string): RegExp {
  return new RegExp(`(?<![\\w-])${name.replace(/ /g, '\\s+')}(?![\\w-])`, 'i');
}
