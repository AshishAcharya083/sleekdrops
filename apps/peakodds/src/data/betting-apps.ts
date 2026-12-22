// The licensed betting apps PunterGang lists for each country, with the
// regulator, its public register and the local rules a reader needs. Every
// app was confirmed on that country's register on lastChecked; an app the
// register did not show is left out, never guessed. Apps carry no address,
// logo or offer: the pages name them and nothing more. Change a list only
// after checking it against the register again, and move lastChecked with it.
// Order each list on the basis the pages state, RANKING_BASIS in
// lib/betting-app-pages.ts.
import type { EditionId } from './editions.ts';

export type BettingCountrySlug =
  | 'australia'
  | 'united-kingdom'
  | 'ireland'
  | 'united-states'
  | 'canada'
  | 'new-zealand'
  | 'south-africa'
  | 'nigeria'
  | 'kenya'
  | 'ghana'
  | 'germany'
  | 'france'
  | 'spain'
  | 'netherlands'
  | 'sweden'
  | 'denmark'
  | 'brazil'
  | 'mexico'
  | 'colombia'
  | 'portugal';

/**
 * Whether the country's register has apps to list:
 * - licensed: private operators are licensed, and 5 to 10 of them are ranked;
 * - monopoly: the law gives the whole market to one operator, listed alone;
 * - suspended: the law bans betting apps for now, so none is listed;
 * - relicensing: every licence is being reissued, so none is listed until the new register can be checked.
 * The country's localNotes say why for every market but licensed.
 */
export type BettingMarket = 'licensed' | 'monopoly' | 'suspended' | 'relicensing';

export interface LicensedApp {
  /** 1 is the top of the list. */
  readonly rank: number;
  /** The brand a reader knows, as plain text. */
  readonly name: string;
  /** The licence as the register shows it: its number where the register gives one, and the licensee. */
  readonly licenceRef: string;
}

export interface BettingCountry {
  readonly slug: BettingCountrySlug;
  readonly name: string;
  /** ISO 3166-1 alpha-2, 'GB' for the United Kingdom. */
  readonly code: string;
  readonly edition: EditionId;
  /** The regulator whose register the apps are taken from. */
  readonly regulator: string;
  readonly regulatorShortName: string;
  /** The regulator's public register, on its own site. */
  readonly registerUrl: string;
  /** The minimum age to bet with the listed apps. */
  readonly legalAge: number;
  /** Where and how the listed apps may legally be used, one sentence each. */
  readonly localNotes: readonly string[];
  /** The day the list was last checked against the register, 'YYYY-MM-DD'. */
  readonly lastChecked: string;
  readonly market: BettingMarket;
  readonly apps: readonly LicensedApp[];
}

function ranked(apps: readonly (readonly [name: string, licenceRef: string])[]): readonly LicensedApp[] {
  return apps.map(([name, licenceRef], index) => ({ rank: index + 1, name, licenceRef }));
}

export const BETTING_COUNTRIES: readonly BettingCountry[] = [
  {
    slug: 'australia',
    name: 'Australia',
    code: 'AU',
    edition: 'au',
    regulator: 'Northern Territory Wagering Commission',
    regulatorShortName: 'NT Wagering Commission',
    registerUrl: 'https://dth.nt.gov.au/boards-and-committees/wagering-commission/licensed-wagering-operators',
    legalAge: 18,
    localNotes: [
      'Most online bookmakers are licensed in the Northern Territory and take bets across Australia; TAB is licensed by the states instead.',
      'Betting online once an event has started is banned, so in-play bets on sport can only be placed by phone or in person.',
      'Licensed bookmakers cannot take credit cards, credit-funded digital wallets or cryptocurrency.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Sportsbet', 'Sportsbet Pty Ltd'],
      ['Ladbrokes', 'Entain Group Pty Ltd'],
      ['Neds', 'Entain Group Pty Ltd'],
      ['bet365', 'Hillside (Australia New Media) Pty Ltd'],
      ['PointsBet', 'Pointsbet Australia Pty Ltd'],
      ['Unibet', 'BetChoice Corporation Pty Ltd'],
      ['Betfair', 'Betfair Pty Ltd'],
      ['Dabble', 'Dabble Sports Pty Ltd'],
    ]),
  },
  {
    slug: 'united-kingdom',
    name: 'United Kingdom',
    code: 'GB',
    edition: 'global',
    regulator: 'Gambling Commission',
    regulatorShortName: 'UKGC',
    registerUrl: 'https://www.gamblingcommission.gov.uk/public-register/businesses',
    legalAge: 18,
    localNotes: [
      'Every app that takes bets from Great Britain must hold a Gambling Commission licence.',
      'Northern Ireland has its own gambling law.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['bet365', 'Account 55148, Hillside (UK Sports) ENC'],
      ['Sky Bet', 'Account 67370, SBG Sports Limited'],
      ['Paddy Power', 'Account 39439, PPB Counterparty Services Limited'],
      ['William Hill', 'Account 39225, WHG (International) Limited'],
      ['Betfair', 'Account 39439, PPB Counterparty Services Limited'],
      ['Ladbrokes', 'Account 54743, LC International Limited'],
      ['Coral', 'Account 54743, LC International Limited'],
    ]),
  },
  {
    slug: 'ireland',
    name: 'Ireland',
    code: 'IE',
    edition: 'global',
    regulator: 'Gambling Regulatory Authority of Ireland',
    regulatorShortName: 'GRAI',
    registerUrl: 'https://www.grai.ie/register',
    legalAge: 18,
    localNotes: [
      'Since 1 July 2026 every online bookmaker taking bets in Ireland needs a remote betting licence from the GRAI.',
      'The GRAI does not license online casinos yet.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Paddy Power', 'GRAI-1003-RB-26-0001, PPB Counterparty Services Limited'],
      ['bet365', 'GRAI-0539-RB-26-0001, Hillside (Europe) ENC'],
      ['BoyleSports', 'GRAI-0852-RB-26-0001, Boylesports (Gibraltar) Limited'],
      ['Betfair', 'GRAI-1003-RB-26-0001, PPB Counterparty Services Limited'],
      ['LiveScore Bet', 'GRAI-0724-RB-26-0001, LiveScore Betting and Gaming (Gibraltar) Limited'],
      ['Betdaq', 'GRAI-0313-RB-26-0001'],
    ]),
  },
  {
    slug: 'united-states',
    name: 'United States',
    code: 'US',
    edition: 'global',
    regulator: 'New Jersey Division of Gaming Enforcement',
    regulatorShortName: 'NJ DGE',
    registerUrl: 'https://www.njoag.gov/about/divisions-and-offices/division-of-gaming-enforcement-home/sports-wagering/',
    legalAge: 21,
    localNotes: [
      'Sports betting is legal state by state, and each app may only take bets from people inside a state that has licensed it.',
      'These apps are licensed in New Jersey through its casinos and racetracks; check your own state regulator before you bet elsewhere.',
      'The betting age is 21 in New Jersey and most other states.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['FanDuel', 'Online sports pool of Meadowlands Racing and Entertainment'],
      ['DraftKings', 'Online sports pool of Resorts Casino Hotel Atlantic City'],
      ['BetMGM', 'Online sports pool of Borgata Hotel Casino & Spa'],
      ['Fanatics', "Online sports pool of Bally's Atlantic City"],
      ['Caesars Sportsbook', "Caesars Interactive Entertainment New Jersey, for Caesars, Harrah's and Tropicana Atlantic City"],
      ['bet365', 'Online sports pool of Hard Rock Hotel Casino'],
    ]),
  },
  {
    slug: 'canada',
    name: 'Canada',
    code: 'CA',
    edition: 'global',
    regulator: 'Alcohol and Gaming Commission of Ontario and iGaming Ontario',
    regulatorShortName: 'AGCO, Ontario',
    registerUrl: 'https://igamingontario.ca/en/player/regulated-igaming-market',
    legalAge: 19,
    localNotes: [
      'Ontario is the only province that licenses private betting apps: each is registered with the AGCO and contracted with iGaming Ontario.',
      'You must be 19 or older and physically in Ontario to bet with them.',
      'Other provinces offer betting only through their government lottery corporations.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['bet365', 'Hillside (International Sports) ENC'],
      ['FanDuel', 'FanDuel Canada ULC'],
      ['DraftKings', 'Crown DK CAN Ltd.'],
      ['BetMGM', 'BetMGM Canada Inc.'],
      ['theScore Bet', 'Score Media and Gaming Inc.'],
      ['Bet99', '1000007698 Ontario Ltd'],
      ['Caesars', 'American Wagering Inc'],
      ['BetRivers', 'Rush Street Interactive Canada, ULC'],
    ]),
  },
  {
    slug: 'new-zealand',
    name: 'New Zealand',
    code: 'NZ',
    edition: 'global',
    regulator: 'Department of Internal Affairs',
    regulatorShortName: 'DIA',
    registerUrl: 'https://www.dia.govt.nz/Online-gambling-for-players',
    legalAge: 18,
    localNotes: [
      'By law TAB NZ is the only operator allowed to take racing and sports bets in New Zealand, online or in person.',
      'Online casinos licensed under the Online Casino Gambling Act cannot offer sports betting.',
    ],
    lastChecked: '2026-12-21',
    market: 'monopoly',
    apps: ranked([['TAB NZ', 'Sole racing and sports betting operator under the Racing Industry Act 2020']]),
  },
  {
    slug: 'south-africa',
    name: 'South Africa',
    code: 'ZA',
    edition: 'global',
    regulator: 'Western Cape Gambling and Racing Board',
    regulatorShortName: 'WCGRB',
    registerUrl: 'https://www.wcgrb.co.za/gambling-devices-2/',
    legalAge: 18,
    localNotes: [
      'Bookmakers are licensed by the provinces; these apps are licensed in the Western Cape and may take bets online only on their approved websites.',
      'Online casino games are not legal in South Africa; online sports betting is.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Hollywoodbets', 'Hollywood Sportsbook Western Cape (Pty) Ltd'],
      ['Betway', 'Raging River Trading (Pty) Ltd'],
      ['Sportingbet', 'Greatodds (Pty) Ltd'],
      ['YesPlay', 'SA Sportsbook (Pty) Ltd'],
      ['Easybet', 'Easybet Group (Pty) Ltd'],
      ['Gbets', 'Dymanex (Pty) Ltd'],
      ['Playabets', 'Playabets WC (Pty) Ltd'],
      ['SuperSportBet', 'SuperSportBet (Pty) Ltd'],
    ]),
  },
  {
    slug: 'nigeria',
    name: 'Nigeria',
    code: 'NG',
    edition: 'global',
    regulator: 'Lagos State Lotteries and Gaming Authority',
    regulatorShortName: 'LSLGA',
    registerUrl: 'https://lslga.org/list-of-licenced-operators-by-lagos-state-lotteries-and-gaming-authority/',
    legalAge: 18,
    localNotes: [
      'Each state now licenses its own betting operators; these apps hold Lagos State licences.',
      'Outside Lagos, check that an app is licensed by your own state.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Bet9ja', 'KC Gaming Networks Limited'],
      ['SportyBet', 'Marawin Limited'],
      ['Betano', 'Kaizen Gaming Limited'],
      ['1xBet', 'Beauforbet Nigeria Limited'],
      ['Betway', 'Digi Bay Limited'],
      ['MSport', 'Msport Technology Limited'],
      ['BetPawa', 'Choplife Gaming Limited'],
      ['LiveScore Bet', 'Visatech Limited'],
    ]),
  },
  {
    slug: 'kenya',
    name: 'Kenya',
    code: 'KE',
    edition: 'global',
    regulator: 'Gambling Regulatory Authority',
    regulatorShortName: 'GRA',
    registerUrl: 'https://gra.go.ke/licensed-operators/',
    legalAge: 18,
    localNotes: [
      'The Gambling Regulatory Authority replaced the Betting Control and Licensing Board in 2026 and is reissuing every licence under the Gambling Control Act 2025.',
      'Several of the new licences are being challenged in court, so we list no Kenyan apps until the 2026/27 register can be checked.',
    ],
    lastChecked: '2026-12-21',
    market: 'relicensing',
    apps: [],
  },
  {
    slug: 'ghana',
    name: 'Ghana',
    code: 'GH',
    edition: 'global',
    regulator: 'Gaming Commission of Ghana',
    regulatorShortName: 'Gaming Commission',
    registerUrl: 'https://www.gamingcommission.gov.gh/licensed-operators/',
    legalAge: 18,
    localNotes: ["Licences run for one calendar year, so check that an app is on the current year's register."],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['SportyBet', 'SPORTYBET, sports betting licence'],
      ['Betway', 'BETWAY, sports betting licence'],
      ['BetPawa', 'BETPAWA, sports betting licence'],
      ['1xBet', '1XBET, sports betting licence'],
      ['Betika', 'BETIKA, online sports betting licence'],
      ['MSport', 'MSPORT, sports betting licence'],
      ['Premier Bet', 'PREMIER BET, sports betting licence'],
      ['Betano', 'BETANO, sports betting licence'],
    ]),
  },
  {
    slug: 'germany',
    name: 'Germany',
    code: 'DE',
    edition: 'global',
    regulator: 'Gemeinsame Glücksspielbehörde der Länder',
    regulatorShortName: 'GGL',
    registerUrl: 'https://www.gluecksspiel-behoerde.de/de/fuer-spielende/uebersicht-erlaubter-anbieter-whitelist',
    legalAge: 18,
    localNotes: [
      'Only operators on the GGL whitelist may take bets from Germany.',
      'Deposits are capped at €1,000 a month across all operators unless a higher limit is approved.',
      'Live bets are limited to the final result and a few events such as the next goal.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Tipico', 'Tipico Co. Limited'],
      ['Betano', 'Betkick Sportsbetting Limited'],
      ['bwin', 'bwin (Deutschland) Limited'],
      ['Interwetten', 'Interwetten Gaming Limited'],
      ['Betway', 'Betway Limited'],
      ['PokerStars Sports', 'Cyan Blue International Limited'],
    ]),
  },
  {
    slug: 'france',
    name: 'France',
    code: 'FR',
    edition: 'global',
    regulator: 'Autorité nationale des jeux',
    regulatorShortName: 'ANJ',
    registerUrl: 'https://anj.fr/offre-de-jeu-et-marche/operateurs-agrees',
    legalAge: 18,
    localNotes: [
      'Online sports betting, horse-race betting and poker are licensed by the ANJ; online casino games are not legal.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Winamax', 'Winamax'],
      ['Betclic', 'Betclic Enterprises Limited'],
      ['Unibet', 'Fdj Online Betting and Gaming France'],
      ['PMU', 'Pari Mutuel Urbain'],
      ['bet365', 'Hillside (New Media Malta) PLC'],
      ['bwin', 'B.E.S. SAS'],
      ['PokerStars Sports', 'Reel Malta Limited'],
      ['NetBet', 'Netbet FR SAS'],
      ['Betsson', 'Betsson France SA'],
    ]),
  },
  {
    slug: 'spain',
    name: 'Spain',
    code: 'ES',
    edition: 'global',
    regulator: 'Dirección General de Ordenación del Juego',
    regulatorShortName: 'DGOJ',
    registerUrl: 'https://www.ordenacionjuego.es/en/operadores-juego/operadores-licencia/operadores',
    legalAge: 18,
    localNotes: [
      'Only operators licensed by the DGOJ may take bets from Spain.',
      'Royal Decree 958/2020 strictly limits how online gambling may be advertised.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['bet365', 'Hillside España Leisure, SA'],
      ['Codere', 'Codere Online, SAU'],
      ['Sportium', 'Sportium Apuestas Digital, SA'],
      ['Betfair', 'Betfair International Spain SA'],
      ['Betway', 'Betway Spain, S.A.'],
      ['888sport', '888 Online Games España, S.A.'],
      ['Kirolbet', 'Artxibet 2022 SA'],
      ['AdmiralBet', 'Beatya Online, S.A.'],
    ]),
  },
  {
    slug: 'netherlands',
    name: 'Netherlands',
    code: 'NL',
    edition: 'global',
    regulator: 'Kansspelautoriteit',
    regulatorShortName: 'Ksa',
    registerUrl: 'https://kansspelautoriteit.nl/veilig-spelen/kansspelwijzer/',
    legalAge: 18,
    localNotes: [
      'Only operators licensed by the Kansspelautoriteit may take bets from the Netherlands, and each must check every player against Cruks.',
      'Gambling advertising may not target anyone under 24.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['TOTO', 'Licence 3621, TOTO Online B.V.'],
      ['Unibet', 'Licence 1730, Optdeck Service Limited'],
      ['bet365', 'Licence 3598, Hillside (New Media Malta) PLC'],
      ['BetCity', 'Licence 3629, Betent B.V.'],
      ['BetMGM', 'Licence 2080, 21 Heads Up Limited'],
    ]),
  },
  {
    slug: 'sweden',
    name: 'Sweden',
    code: 'SE',
    edition: 'global',
    regulator: 'Spelinspektionen',
    regulatorShortName: 'Spelinspektionen',
    registerUrl: 'https://www.spelinspektionen.se/licens-o-tillstand/licensregister/',
    legalAge: 18,
    localNotes: [
      'Only operators licensed by Spelinspektionen may take bets from Sweden.',
      'A licensed operator may offer you a bonus only the first time you play with it.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Svenska Spel', 'Svenska Spel Sport & Casino AB'],
      ['Unibet', 'Kaprifol Services Limited'],
      ['ATG', 'AB Trav och Galopp'],
      ['BetMGM', 'MGMNordic Ltd'],
      ['Paf', 'Paf International p.l.c.'],
    ]),
  },
  {
    slug: 'denmark',
    name: 'Denmark',
    code: 'DK',
    edition: 'global',
    regulator: 'Spillemyndigheden',
    regulatorShortName: 'Spillemyndigheden',
    registerUrl: 'https://spillemyndigheden.dk/en-us/licensed-gambling-operators',
    legalAge: 18,
    localNotes: [
      'Only operators licensed by Spillemyndigheden may take bets from Denmark, and each must check every player against ROFUS.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Danske Spil', 'Danske Licens Spil A/S, betting licence'],
      ['bet365', 'Hillside (New Media Malta) Plc, betting licence'],
      ['Unibet', 'Unibet (Denmark) Limited, betting licence'],
      ['Bet25', '25syv A/S, betting licence'],
      ['Betano', 'Insipia Limited, betting licence'],
    ]),
  },
  {
    slug: 'brazil',
    name: 'Brazil',
    code: 'BR',
    edition: 'global',
    regulator: 'Secretaria de Prêmios e Apostas',
    regulatorShortName: 'SPA',
    registerUrl:
      'https://www.gov.br/fazenda/pt-br/composicao/orgaos/secretaria-de-premios-e-apostas/transparencia-ativa-processos-de-autorizacao-de-apostas-de-quota-fixa/empresas-autorizadas',
    legalAge: 18,
    localNotes: [
      "Provisional Measure 1,394 of 25 September 2026 bans fixed-odds betting in Brazil and ended every operator's authorisation, so no betting app is licensed there now.",
      'Congress has still to vote on the measure, and we will list licensed apps again if betting is reopened.',
    ],
    lastChecked: '2026-12-21',
    market: 'suspended',
    apps: [],
  },
  {
    slug: 'mexico',
    name: 'Mexico',
    code: 'MX',
    edition: 'global',
    regulator: 'Secretaría de Gobernación, Dirección General de Juegos y Sorteos',
    regulatorShortName: 'SEGOB',
    registerUrl: 'https://juegosysorteos.segob.gob.mx/salas-de-sorteos-de-numeros-y-centros-de-apuestas-remotas',
    legalAge: 18,
    localNotes: [
      'Online betting is allowed only on websites SEGOB has authorised under a federal permit and lists as operating.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Caliente', 'Permit 8599, Impulsora Géminis, S.A. de C.V.'],
      ['Codere', 'Permit DGAJS/SCEVF/P-04/2005'],
      ['Betway', 'Permit 4184, Espectáculos Deportivos Frontón México, S.A. de C.V.'],
      ['Winpot', 'Permit DGJS/DGAFJ/DCRCA/P-08/2014, Pur Umazal Tov, S.A.'],
      ['Versus', 'Permit DGJS/DGAJ/DEV/P-01/2014'],
    ]),
  },
  {
    slug: 'colombia',
    name: 'Colombia',
    code: 'CO',
    edition: 'global',
    regulator: 'Coljuegos',
    regulatorShortName: 'Coljuegos',
    registerUrl: 'https://www.coljuegos.gov.co/publicaciones/301841/juegosonline/',
    legalAge: 18,
    localNotes: [
      'Online betting is allowed only with operators holding a concession contract from Coljuegos, and only for people living in Colombia.',
    ],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Wplay', 'Contract 2182, Aquila Global Group S.A.S.'],
      ['BetPlay', 'Contract 1876, Corredor Empresarial S.A.'],
      ['Rushbet', 'Contract 1972, Rush Street Interactive Colombia S.A.S.'],
      ['Codere', 'Contract 2218, Codere Online Colombia S.A.S.'],
      ['Betsson', 'Contract 1895, Colbet S.A.S.'],
      ['Betano', 'Contract 2104, Kaizen Gaming Colombia S.A.S.'],
      ['Yajuego', 'Contract 2240, Games and Betting S.A.S.'],
      ['Zamba', 'Contract 1894, E Total Gaming S.A.S.'],
    ]),
  },
  {
    slug: 'portugal',
    name: 'Portugal',
    code: 'PT',
    edition: 'global',
    regulator: 'Serviço de Regulação e Inspeção de Jogos',
    regulatorShortName: 'SRIJ',
    registerUrl: 'https://www.srij.turismodeportugal.pt/pt/jogos-e-apostas-online/entidades-licenciadas',
    legalAge: 18,
    localNotes: ['Only operators licensed by the SRIJ may offer online betting in Portugal, and sports betting needs its own licence.'],
    lastChecked: '2026-12-21',
    market: 'licensed',
    apps: ranked([
      ['Betclic', 'Licence 001, Bem Operations Limited'],
      ['Betano', 'Licence 018, Kaizen Gaming International Limited'],
      ['Placard', 'Licence 013, SAS Apostas Sociais, Jogos e Apostas Online, S.A.'],
      ['bwin', 'Licence 002, Gobet - Entretenimento, S.A.'],
      ['Solverde', 'Licence 024, Solverde - Sociedade de Investimentos Turísticos da Costa Verde, S.A.'],
      ['ESC Online', 'Licence 008, Estoril Sol Digital, Online Gaming Products and Services, S.A.'],
      ['Casino Portugal', 'Licence 007, SFP Online S.A.'],
      ['LeBull', 'Licence 027, Southern Stingray, S.A.'],
    ]),
  },
];

/** The country with this slug; an unknown slug is refused rather than defaulted. */
export function bettingCountry(slug: string): BettingCountry {
  const country = BETTING_COUNTRIES.find((candidate) => candidate.slug === slug);
  if (!country) throw new Error(`Unknown betting country '${slug}'`);
  return country;
}
