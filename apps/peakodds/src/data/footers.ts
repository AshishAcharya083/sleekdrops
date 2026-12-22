// The responsible-gambling notice for each edition. Mirrors
// apps/agent/src/platform/peakodds/footers.ts (AU_FOOTER, GLOBAL_FOOTER): the
// agent appends that copy to every PeakOdds post, and the site shows the same
// words in its footer. Here the copy is structured so the site can link the
// phone numbers; AU_FOOTER and GLOBAL_FOOTER below rebuild the agent's
// markdown from it, and footers.test.ts and the agent's footers.test.ts
// assert the same literals, so a change to one copy fails until the other
// matches. A wrong helpline number on a gambling page is worse than none:
// change a number only after checking it with the service itself.
import type { BettingCountrySlug } from './betting-apps.ts';
import type { EditionId } from './editions.ts';

export type NoticeInline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'strong'; readonly text: string }
  /** A markdown link in the agent's copy. */
  | { readonly kind: 'link'; readonly text: string; readonly href: string }
  /** Plain text in the agent's copy, such as a phone number, that the site links. */
  | { readonly kind: 'contact'; readonly text: string; readonly href: string };

export type NoticeBlock =
  | { readonly kind: 'paragraph'; readonly content: readonly NoticeInline[] }
  | { readonly kind: 'list'; readonly lead: readonly NoticeInline[]; readonly items: readonly (readonly NoticeInline[])[] }
  /** The note on how odds are quoted, set apart from the help. */
  | { readonly kind: 'note'; readonly content: readonly NoticeInline[] };

const text = (value: string): NoticeInline => ({ kind: 'text', text: value });
const strong = (value: string): NoticeInline => ({ kind: 'strong', text: value });
const link = (value: string, href: string): NoticeInline => ({ kind: 'link', text: value, href });
const contact = (value: string, href: string): NoticeInline => ({ kind: 'contact', text: value, href });

const GAMBLING_HELP_ONLINE = { phone: '1800 858 858', tel: 'tel:1800858858', url: 'https://www.gamblinghelponline.org.au' };
const BETSTOP = { name: 'BetStop - the National Self-Exclusion Register', url: 'https://www.betstop.gov.au' };
const GAMCARE = { phone: '0808 8020 133', tel: 'tel:+448088020133', url: 'https://www.gamcare.org.uk' };
const NCPG_HELPLINE = {
  phone: '1-800-MY-RESET (1-800-697-3738)',
  shortPhone: '1-800-MY-RESET',
  tel: 'tel:+18006973738',
  url: 'https://www.ncpgambling.org/help-treatment/',
};
const GAMBLER_800 = { url: 'https://800gambler.org' };
const NZ_GAMBLING_HELPLINE = { phone: '0800 654 655', tel: 'tel:+64800654655', url: 'https://gamblinghelpline.co.nz' };
const GAMSTOP = { url: 'https://www.gamstop.co.uk' };
const GAMBLINGCARE = { phone: '1800 936 725', tel: 'tel:1800936725', url: 'https://gamblingcare.ie' };
const CONNEX_ONTARIO = { phone: '1-866-531-2600', tel: 'tel:+18665312600', url: 'https://www.connexontario.ca' };
const NRGP = { phone: '0800 006 008', tel: 'tel:+27800006008', url: 'https://responsiblegambling.org.za' };
const GAMBLE_ALERT = { phone: '+234 705 889 0073', tel: 'tel:+2347058890073', url: 'https://gamblealert.org' };
const GHANA_HELPLINE = { phone: '0800 454 545', tel: 'tel:+233800454545' };
const CHECK_DEIN_SPIEL = { phone: '0800 1 37 27 00', tel: 'tel:+498001372700', url: 'https://www.check-dein-spiel.de' };
const JOUEURS_INFO_SERVICE = { phone: '09 74 75 13 13', tel: 'tel:+33974751313', url: 'https://www.joueurs-info-service.fr' };
const ANJ_SELF_EXCLUSION = { url: 'https://interdictiondejeux.anj.fr' };
const FEJAR = { phone: '900 200 225', tel: 'tel:+34900200225', url: 'https://fejar.org' };
const RGIAJ = { url: 'https://www.ordenacionjuego.es/en/participantes-juego/juego-seguro/rgiaj' };
const OPEN_OVER_GOKKEN = { phone: '0800 24 000 22', tel: 'tel:+318002400022', url: 'https://openovergokken.nl' };
const STODLINJEN = { phone: '020-81 91 00', tel: 'tel:+4620819100', url: 'https://stodlinjen.se' };
const SPELPAUS = { url: 'https://www.spelpaus.se' };
const STOPSPILLET = { phone: '70 22 28 25', tel: 'tel:+4570222825', url: 'https://www.stopspillet.dk' };
const ROFUS = { url: 'https://www.rofus.nu' };
const SUS_OMBUDSMAN = { phone: '136', tel: 'tel:136' };
const LINEA_DE_LA_VIDA = { phone: '800 911 2000', tel: 'tel:+528009112000' };
const LINHA_1414 = { phone: '1414', tel: 'tel:1414' };
const SRIJ_SELF_EXCLUSION = { url: 'https://www.srij.turismodeportugal.pt/pt/sos-jogadores/autoexclusao-e-proibicao' };

/** One of the seven official Consistent Gambling Messaging taglines, word for word. */
const AU_TAGLINE = "Chances are you're about to lose.";
const AU_CALL_TO_ACTION: readonly NoticeInline[] = [
  text(' For free and confidential support call '),
  contact(GAMBLING_HELP_ONLINE.phone, GAMBLING_HELP_ONLINE.tel),
  text(' or visit '),
  contact('gamblinghelponline.org.au', GAMBLING_HELP_ONLINE.url),
  text('.'),
];

const ODDS_NOTE: NoticeBlock = {
  kind: 'note',
  content: [
    text(
      'Any odds quoted are indicative, in decimal format, as at the time shown, and subject to change. ' +
        'Nothing here is a guarantee of any result.',
    ),
  ],
};

/** The footer notice of each edition, in the agent's words. */
export const FOOTER_NOTICES: Readonly<Record<EditionId, readonly NoticeBlock[]>> = {
  au: [
    { kind: 'paragraph', content: [strong(`18+ only. ${AU_TAGLINE}`), ...AU_CALL_TO_ACTION] },
    {
      kind: 'paragraph',
      content: [
        text('To block yourself from every licensed Australian online and phone gambling provider, register with '),
        link(BETSTOP.name, BETSTOP.url),
        text('.'),
      ],
    },
    ODDS_NOTE,
  ],
  global: [
    {
      kind: 'paragraph',
      content: [
        strong('18+ (21+ where local law requires).'),
        text(' Betting is illegal or restricted in some places, check your local law before you bet.'),
      ],
    },
    {
      kind: 'list',
      lead: [text('If gambling is causing you or someone close to you harm, free and confidential help is available:')],
      items: [
        [text('UK: '), link('GamCare', GAMCARE.url), text(', '), contact(GAMCARE.phone, GAMCARE.tel)],
        [
          text('US: '),
          link('National Problem Gambling Helpline', NCPG_HELPLINE.url),
          text(', '),
          contact(NCPG_HELPLINE.phone, NCPG_HELPLINE.tel),
          text(', or '),
          link('1-800-GAMBLER', GAMBLER_800.url),
        ],
        [
          text('New Zealand: '),
          link('Gambling Helpline', NZ_GAMBLING_HELPLINE.url),
          text(', '),
          contact(NZ_GAMBLING_HELPLINE.phone, NZ_GAMBLING_HELPLINE.tel),
        ],
        [text('Anywhere else: contact your local gambling support service.')],
      ],
    },
    ODDS_NOTE,
  ],
};

/** The short 18+ line above every page's header. Site copy, built from the same helplines. */
export const NOTICE_STRIPS: Readonly<Record<EditionId, readonly NoticeInline[]>> = {
  au: [strong(AU_TAGLINE), ...AU_CALL_TO_ACTION],
  global: [
    strong('21+ where local law requires.'),
    text(' Free and confidential help: UK '),
    contact(GAMCARE.phone, GAMCARE.tel),
    text(' · US '),
    contact(NCPG_HELPLINE.shortPhone, NCPG_HELPLINE.tel),
    text(' · NZ '),
    contact(NZ_GAMBLING_HELPLINE.phone, NZ_GAMBLING_HELPLINE.tel),
  ],
};

/** The age line that opens every offer's fine print ('18+ · T&Cs apply · Ends 31 Jan 2027'). Site copy. */
export const OFFER_AGE_NOTICES: Readonly<Record<EditionId, readonly NoticeInline[]>> = {
  au: [text('18+')],
  global: [text('18+')],
};

/** A service on the responsible-gambling page's 'Get help now' panels. */
export interface HelpPanel {
  readonly service: string;
  /** The number to call, or what the service does when it has no number. */
  readonly headline: NoticeInline;
  readonly detail: readonly NoticeInline[];
}

/** A helpline for readers in another country. */
export interface HelpElsewhere {
  readonly place: string;
  readonly service: NoticeInline;
  readonly contact: NoticeInline;
}

export interface ResponsibleGamblingHelp {
  /** The edition's helpline and its self-exclusion register. */
  readonly now: readonly HelpPanel[];
  readonly elsewhereHeading: string;
  readonly elsewhere: readonly HelpElsewhere[];
  /** Said after the list, for readers it does not cover. */
  readonly elsewhereNote: readonly NoticeInline[] | null;
}

const ALWAYS_OPEN = '24 hours, every day. ';

const GAMBLING_HELP_ONLINE_PANEL: HelpPanel = {
  service: 'Gambling Help Online',
  headline: contact(GAMBLING_HELP_ONLINE.phone, GAMBLING_HELP_ONLINE.tel),
  detail: [
    text(`${ALWAYS_OPEN}Call or chat online at `),
    contact('gamblinghelponline.org.au', GAMBLING_HELP_ONLINE.url),
    text('.'),
  ],
};

const BETSTOP_PANEL: HelpPanel = {
  service: 'BetStop',
  headline: text('Self-exclusion'),
  detail: [
    text('Block yourself from every licensed Australian online and phone gambling provider at '),
    contact('betstop.gov.au', BETSTOP.url),
    text('.'),
  ],
};

const GAMCARE_PANEL: HelpPanel = {
  service: 'GamCare',
  headline: contact(GAMCARE.phone, GAMCARE.tel),
  detail: [text(`United Kingdom. ${ALWAYS_OPEN}Call or chat online at `), contact('gamcare.org.uk', GAMCARE.url), text('.')],
};

const GAMSTOP_PANEL: HelpPanel = {
  service: 'GAMSTOP',
  headline: text('Self-exclusion'),
  detail: [
    text('Block yourself from every gambling website and app licensed in Great Britain at '),
    contact('gamstop.co.uk', GAMSTOP.url),
    text('.'),
  ],
};

/** The responsible-gambling page of each edition. Site copy, built from the same helplines. */
export const RESPONSIBLE_GAMBLING_HELP: Readonly<Record<EditionId, ResponsibleGamblingHelp>> = {
  au: {
    now: [GAMBLING_HELP_ONLINE_PANEL, BETSTOP_PANEL],
    elsewhereHeading: 'Help outside Australia',
    elsewhere: [
      { place: 'United Kingdom', service: link('GamCare', GAMCARE.url), contact: contact(GAMCARE.phone, GAMCARE.tel) },
      {
        place: 'United States',
        service: link('National Problem Gambling Helpline', NCPG_HELPLINE.url),
        contact: contact(NCPG_HELPLINE.shortPhone, NCPG_HELPLINE.tel),
      },
      {
        place: 'New Zealand',
        service: link('Gambling Helpline', NZ_GAMBLING_HELPLINE.url),
        contact: contact(NZ_GAMBLING_HELPLINE.phone, NZ_GAMBLING_HELPLINE.tel),
      },
    ],
    elsewhereNote: null,
  },
  global: {
    now: [GAMCARE_PANEL, GAMSTOP_PANEL],
    elsewhereHeading: 'Help in other countries',
    elsewhere: [
      {
        place: 'United States',
        service: link('National Problem Gambling Helpline', NCPG_HELPLINE.url),
        contact: contact(NCPG_HELPLINE.shortPhone, NCPG_HELPLINE.tel),
      },
      {
        place: 'New Zealand',
        service: link('Gambling Helpline', NZ_GAMBLING_HELPLINE.url),
        contact: contact(NZ_GAMBLING_HELPLINE.phone, NZ_GAMBLING_HELPLINE.tel),
      },
      {
        place: 'Australia',
        service: link('Gambling Help Online', GAMBLING_HELP_ONLINE.url),
        contact: contact(GAMBLING_HELP_ONLINE.phone, GAMBLING_HELP_ONLINE.tel),
      },
    ],
    elsewhereNote: [text('Anywhere else: contact your local gambling support service.')],
  },
};

/** The minimum betting age, shown large, and where it applies. */
export interface AgeNotice {
  readonly headline: NoticeInline;
  readonly detail: readonly NoticeInline[];
}

/** The notices on a country's best-betting-apps page. */
export interface CountryNotice {
  readonly age: AgeNotice;
  /** The national gambling help service, or what to do where the country has none. */
  readonly help: HelpPanel;
  /** The national self-exclusion scheme, or what to do where the country has none. */
  readonly selfExclusion: HelpPanel;
}

const minimumAge = (years: number, where: string): AgeNotice => ({ headline: strong(`${years}+`), detail: [text(where)] });

const SELF_EXCLUSION = text('Self-exclusion');

/** For a country with no national self-exclusion register in use: why, then what to do instead. */
function askEachOperator(situation?: string): HelpPanel {
  const instead = 'Ask each betting app to exclude you.';
  return { service: 'Ask each operator', headline: SELF_EXCLUSION, detail: [text(situation === undefined ? instead : `${situation} ${instead}`)] };
}

/** For a country with no national gambling helpline. */
function noNationalHelpline(country: string, instead: string): HelpPanel {
  return {
    service: 'No national helpline',
    headline: text('Gambling help'),
    detail: [text(`${country} has no national gambling helpline. ${instead}`)],
  };
}

/** The age, help line and self-exclusion notices of each country with a betting apps list. Site copy. */
export const COUNTRY_NOTICES: Readonly<Record<BettingCountrySlug, CountryNotice>> = {
  australia: {
    age: minimumAge(18, 'The minimum age across Australia.'),
    help: GAMBLING_HELP_ONLINE_PANEL,
    selfExclusion: BETSTOP_PANEL,
  },
  'united-kingdom': {
    age: minimumAge(18, 'The minimum age across the United Kingdom.'),
    help: GAMCARE_PANEL,
    selfExclusion: GAMSTOP_PANEL,
  },
  ireland: {
    age: minimumAge(18, 'The minimum age in Ireland.'),
    help: {
      service: 'GamblingCare',
      headline: contact(GAMBLINGCARE.phone, GAMBLINGCARE.tel),
      detail: [text('The national gambling helpline. Call or visit '), contact('gamblingcare.ie', GAMBLINGCARE.url), text('.')],
    },
    selfExclusion: askEachOperator("Ireland's national gambling exclusion register has not started yet."),
  },
  'united-states': {
    age: minimumAge(21, 'The minimum age in New Jersey and most states with legal sports betting.'),
    help: {
      service: 'National Problem Gambling Helpline',
      headline: contact(NCPG_HELPLINE.shortPhone, NCPG_HELPLINE.tel),
      detail: [text(`${ALWAYS_OPEN}Call, text or chat at `), contact('ncpgambling.org', NCPG_HELPLINE.url), text('.')],
    },
    selfExclusion: askEachOperator('There is no national register: each state runs its own self-exclusion programme.'),
  },
  canada: {
    age: minimumAge(19, 'The minimum age in Ontario, where these apps are licensed.'),
    help: {
      service: 'ConnexOntario',
      headline: contact(CONNEX_ONTARIO.phone, CONNEX_ONTARIO.tel),
      detail: [text(`Ontario. Free and confidential, ${ALWAYS_OPEN}Visit `), contact('connexontario.ca', CONNEX_ONTARIO.url), text('.')],
    },
    selfExclusion: askEachOperator('Canada has no national self-exclusion register.'),
  },
  'new-zealand': {
    age: minimumAge(18, 'The minimum age to bet with TAB NZ.'),
    help: {
      service: 'Gambling Helpline',
      headline: contact(NZ_GAMBLING_HELPLINE.phone, NZ_GAMBLING_HELPLINE.tel),
      detail: [text(`Free, ${ALWAYS_OPEN}Visit `), contact('gamblinghelpline.co.nz', NZ_GAMBLING_HELPLINE.url), text('.')],
    },
    selfExclusion: {
      service: 'TAB NZ',
      headline: SELF_EXCLUSION,
      detail: [text('TAB NZ is the only licensed betting operator, so ask TAB NZ to exclude you.')],
    },
  },
  'south-africa': {
    age: minimumAge(18, 'The minimum age across South Africa.'),
    help: {
      service: 'National Responsible Gambling Programme',
      headline: contact(NRGP.phone, NRGP.tel),
      detail: [text('Free counselling. Call or visit '), contact('responsiblegambling.org.za', NRGP.url), text('.')],
    },
    selfExclusion: {
      service: 'National exclusion',
      headline: SELF_EXCLUSION,
      detail: [text('Ask any licensed operator or your provincial gambling board to exclude you, for at least six months.')],
    },
  },
  nigeria: {
    age: minimumAge(18, 'The minimum age to bet with a licensed operator.'),
    help: {
      service: 'Gamble Alert',
      headline: contact(GAMBLE_ALERT.phone, GAMBLE_ALERT.tel),
      detail: [text('A free helpline run by a non-profit. Visit '), contact('gamblealert.org', GAMBLE_ALERT.url), text('.')],
    },
    selfExclusion: askEachOperator('Nigeria has no national self-exclusion register.'),
  },
  kenya: {
    age: minimumAge(18, 'The minimum age in Kenya.'),
    help: noNationalHelpline('Kenya', 'Ask a doctor or health centre to refer you to counselling.'),
    selfExclusion: askEachOperator(),
  },
  ghana: {
    age: minimumAge(18, 'The minimum age in Ghana.'),
    help: {
      service: 'Toll-free helpline',
      headline: contact(GHANA_HELPLINE.phone, GHANA_HELPLINE.tel),
      detail: [text('The help line the Gaming Commission of Ghana names for gambling harm.')],
    },
    selfExclusion: {
      service: 'Gaming Commission of Ghana',
      headline: SELF_EXCLUSION,
      detail: [text('Ask the Gaming Commission or your betting app to exclude you.')],
    },
  },
  germany: {
    age: minimumAge(18, 'The minimum age across Germany.'),
    help: {
      service: 'Beratungstelefon zur Glücksspielsucht',
      headline: contact(CHECK_DEIN_SPIEL.phone, CHECK_DEIN_SPIEL.tel),
      detail: [text('The federal gambling addiction helpline. Call or visit '), contact('check-dein-spiel.de', CHECK_DEIN_SPIEL.url), text('.')],
    },
    selfExclusion: {
      service: 'OASIS',
      headline: SELF_EXCLUSION,
      detail: [text("Germany's nationwide exclusion system. Any licensed operator must add you when you ask.")],
    },
  },
  france: {
    age: minimumAge(18, 'The minimum age across France.'),
    help: {
      service: 'Joueurs Info Service',
      headline: contact(JOUEURS_INFO_SERVICE.phone, JOUEURS_INFO_SERVICE.tel),
      detail: [text('The national gambling helpline. Call or visit '), contact('joueurs-info-service.fr', JOUEURS_INFO_SERVICE.url), text('.')],
    },
    selfExclusion: {
      service: 'Interdiction volontaire de jeux',
      headline: SELF_EXCLUSION,
      detail: [
        text('Ban yourself from every licensed gambling site and casino in France at '),
        contact('interdictiondejeux.anj.fr', ANJ_SELF_EXCLUSION.url),
        text('.'),
      ],
    },
  },
  spain: {
    age: minimumAge(18, 'The minimum age across Spain.'),
    help: {
      service: 'FEJAR',
      headline: contact(FEJAR.phone, FEJAR.tel),
      detail: [text('A free and anonymous helpline run by gamblers in recovery. Visit '), contact('fejar.org', FEJAR.url), text('.')],
    },
    selfExclusion: {
      service: 'RGIAJ',
      headline: SELF_EXCLUSION,
      detail: [
        text('Bar yourself from every licensed gambling site in Spain through the '),
        contact('DGOJ register', RGIAJ.url),
        text('.'),
      ],
    },
  },
  netherlands: {
    age: minimumAge(18, 'The minimum age across the Netherlands.'),
    help: {
      service: 'OpenOverGokken',
      headline: contact(OPEN_OVER_GOKKEN.phone, OPEN_OVER_GOKKEN.tel),
      detail: [text(`The Kansspelautoriteit's free helpline, ${ALWAYS_OPEN}Visit `), contact('openovergokken.nl', OPEN_OVER_GOKKEN.url), text('.')],
    },
    selfExclusion: {
      service: 'Cruks',
      headline: SELF_EXCLUSION,
      detail: [text('Register with Cruks, the national exclusion register, to be barred from every licensed gambling provider.')],
    },
  },
  sweden: {
    age: minimumAge(18, 'The minimum age across Sweden.'),
    help: {
      service: 'Stödlinjen',
      headline: contact(STODLINJEN.phone, STODLINJEN.tel),
      detail: [text('Free and anonymous. Call or visit '), contact('stodlinjen.se', STODLINJEN.url), text('.')],
    },
    selfExclusion: {
      service: 'Spelpaus',
      headline: SELF_EXCLUSION,
      detail: [text('Block yourself from every gambling company licensed in Sweden at '), contact('spelpaus.se', SPELPAUS.url), text('.')],
    },
  },
  denmark: {
    age: minimumAge(18, 'The minimum age across Denmark.'),
    help: {
      service: 'StopSpillet',
      headline: contact(STOPSPILLET.phone, STOPSPILLET.tel),
      detail: [text("Spillemyndigheden's free helpline. Call or visit "), contact('stopspillet.dk', STOPSPILLET.url), text('.')],
    },
    selfExclusion: {
      service: 'ROFUS',
      headline: SELF_EXCLUSION,
      detail: [
        text('Exclude yourself from online gambling, casinos and betting shops in Denmark at '),
        contact('rofus.nu', ROFUS.url),
        text('.'),
      ],
    },
  },
  brazil: {
    age: minimumAge(18, 'The minimum age, though betting is banned in Brazil for now.'),
    help: {
      service: 'Ouvidoria-Geral do SUS',
      headline: contact(SUS_OMBUDSMAN.phone, SUS_OMBUDSMAN.tel),
      detail: [text('The national health line the Secretaria de Prêmios e Apostas points to for gambling harm.')],
    },
    selfExclusion: {
      service: 'SPA self-exclusion',
      headline: SELF_EXCLUSION,
      detail: [text('The national self-exclusion platform is closed while betting is banned.')],
    },
  },
  mexico: {
    age: minimumAge(18, 'The minimum age across Mexico.'),
    help: {
      service: 'Línea de la Vida',
      headline: contact(LINEA_DE_LA_VIDA.phone, LINEA_DE_LA_VIDA.tel),
      detail: [text(`The national addictions and mental health line. Free, ${ALWAYS_OPEN.trim()}`)],
    },
    selfExclusion: askEachOperator('Mexico has no national self-exclusion register.'),
  },
  colombia: {
    age: minimumAge(18, 'The minimum age, and you must live in Colombia.'),
    help: noNationalHelpline('Colombia', 'Ask your health provider to refer you to support.'),
    selfExclusion: askEachOperator('Colombia has no national self-exclusion register.'),
  },
  portugal: {
    age: minimumAge(18, 'The minimum age across Portugal.'),
    help: {
      service: 'SOS Jogador, Linha 1414',
      headline: contact(LINHA_1414.phone, LINHA_1414.tel),
      detail: [text('Free, anonymous and confidential, weekdays 10am to 6pm.')],
    },
    selfExclusion: {
      service: 'SRIJ self-exclusion',
      headline: SELF_EXCLUSION,
      detail: [
        text('Exclude yourself from every licensed online gambling site in Portugal through the '),
        contact('SRIJ', SRIJ_SELF_EXCLUSION.url),
        text('.'),
      ],
    },
  },
};

function inlineMarkdown(content: readonly NoticeInline[]): string {
  return content
    .map((part) => {
      switch (part.kind) {
        case 'strong':
          return `**${part.text}**`;
        case 'link':
          return `[${part.text}](${part.href})`;
        case 'text':
        case 'contact':
          return part.text;
        default: {
          const unknown: never = part;
          throw new Error(`Unknown notice inline ${JSON.stringify(unknown)}`);
        }
      }
    })
    .join('');
}

function blockMarkdown(block: NoticeBlock): string {
  switch (block.kind) {
    case 'paragraph':
    case 'note':
      return inlineMarkdown(block.content);
    case 'list':
      return [inlineMarkdown(block.lead), ...block.items.map((item) => `- ${inlineMarkdown(item)}`)].join('\n');
    default: {
      const unknown: never = block;
      throw new Error(`Unknown notice block ${JSON.stringify(unknown)}`);
    }
  }
}

/** The notice as the agent's markdown, for the parity check against its footers. */
function noticeMarkdown(blocks: readonly NoticeBlock[]): string {
  return blocks.map(blockMarkdown).join('\n\n');
}

export const AU_FOOTER = noticeMarkdown(FOOTER_NOTICES.au);
export const GLOBAL_FOOTER = noticeMarkdown(FOOTER_NOTICES.global);
