// The responsible-gambling notice for each edition. Mirrors
// apps/agent/src/platform/peakodds/footers.ts (AU_FOOTER, GLOBAL_FOOTER): the
// agent appends that copy to every PeakOdds post, and the site shows the same
// words in its footer. Here the copy is structured so the site can link the
// phone numbers; AU_FOOTER and GLOBAL_FOOTER below rebuild the agent's
// markdown from it, and footers.test.ts and the agent's footers.test.ts
// assert the same literals, so a change to one copy fails until the other
// matches. A wrong helpline number on a gambling page is worse than none:
// change a number only after checking it with the service itself.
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

/** The responsible-gambling page of each edition. Site copy, built from the same helplines. */
export const RESPONSIBLE_GAMBLING_HELP: Readonly<Record<EditionId, ResponsibleGamblingHelp>> = {
  au: {
    now: [
      {
        service: 'Gambling Help Online',
        headline: contact(GAMBLING_HELP_ONLINE.phone, GAMBLING_HELP_ONLINE.tel),
        detail: [
          text(`${ALWAYS_OPEN}Call or chat online at `),
          contact('gamblinghelponline.org.au', GAMBLING_HELP_ONLINE.url),
          text('.'),
        ],
      },
      {
        service: 'BetStop',
        headline: text('Self-exclusion'),
        detail: [
          text('Block yourself from every licensed Australian online and phone gambling provider at '),
          contact('betstop.gov.au', BETSTOP.url),
          text('.'),
        ],
      },
    ],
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
    now: [
      {
        service: 'GamCare',
        headline: contact(GAMCARE.phone, GAMCARE.tel),
        detail: [text(`United Kingdom. ${ALWAYS_OPEN}Call or chat online at `), contact('gamcare.org.uk', GAMCARE.url), text('.')],
      },
      {
        service: 'GAMSTOP',
        headline: text('Self-exclusion'),
        detail: [
          text('Block yourself from every gambling website and app licensed in Great Britain at '),
          contact('gamstop.co.uk', GAMSTOP.url),
          text('.'),
        ],
      },
    ],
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
