// Compliance the assembler enforces, not the model: blocked link domains,
// per-platform phrase rules, the preview picks table, and the edition footer.
//
// Every rule here is data the platform or edition carries. SleekDrops blocks no
// domain, has no phrase rules and an empty footer, so its articles pass through
// byte for byte; PeakOdds blocks every bookmaker host, rejects certainty,
// inducement, income and staking language and bookmaker names, and gets its edition's
// responsible-gambling footer appended to every article. The one bookmaker name
// it lets through is the link text of a /go/ link editors attached to that
// bookmaker, and never one that sends the reader offshore.
import { type AffiliateLink, isWebUrl, parseOffsetTimestamp } from './contract.js';
import type { PriceObservation } from '../pipeline/types.js';
import { excerpt } from '../lib/excerpt.js';
import { isOnDomain } from '../lib/hostLabel.js';
import { MINUTE_MS } from '../lib/timeUnits.js';
import { OFFSHORE_BOOKMAKER_DOMAINS, PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';
import { PICKS_TABLE_COLUMNS } from '../platform/peakodds/formats.js';
import { bookmakerDomainsForName, PEAKODDS_PHRASE_RULES } from '../platform/peakodds/phrases.js';
import type { PhraseRule, PhraseRules } from '../platform/peakodds/phrases.js';
import type { Edition, Platform } from '../platform/types.js';

/** The slice of a PromptContext the checks read. A full PromptContext satisfies it. */
export interface ComplianceContext {
  platform: Pick<Platform, 'id' | 'name' | 'blockedLinkDomains'>;
  edition: Pick<Edition, 'complianceFooter' | 'currency'>;
}

export interface ComplianceOptions {
  /** The article's post type. A `preview` must carry a valid picks table. */
  postType?: string;
  /** When assembling a researched preview, check every price against its own observation. */
  priceObservations?: readonly PriceObservation[];
  /** URLs in the article's sources list; a bookmaker page is no source either. */
  sourceUrls?: readonly string[];
  /** The clock an "As at" time is judged against. */
  now?: Date;
  /**
   * The article's resolved affiliate rows. A bookmaker named in a /go/ link
   * whose row editors attached to that same bookmaker is the link, not copy.
   */
  links?: readonly AffiliateLinkDestination[];
}

type AffiliateLinkDestination = Pick<AffiliateLink, 'slug' | 'default_url' | 'manual'>;

const PHRASE_RULES: Readonly<Record<string, PhraseRules>> = {
  [PEAKODDS_PLATFORM_ID]: PEAKODDS_PHRASE_RULES,
};

/** What tells a bookmaker link editors attached from a bookmaker named in copy. */
interface BookmakerLinkRules {
  /** Operators no link may send a reader to, attached or not. */
  offshoreDomains: readonly string[];
  /** The blocked hostnames of the bookmaker a brand names. */
  domainsForName: (name: string) => readonly string[];
}

const BOOKMAKER_LINK_RULES: Readonly<Record<string, BookmakerLinkRules>> = {
  [PEAKODDS_PLATFORM_ID]: { offshoreDomains: OFFSHORE_BOOKMAKER_DOMAINS, domainsForName: bookmakerDomainsForName },
};

export const BOOKMAKER_NAMED_MESSAGE = 'names a bookmaker';
export const OFFSHORE_LINK_MESSAGE = 'links an offshore operator';

const FOOTER_START = '<!-- compliance-footer -->';
const FOOTER_END = '<!-- /compliance-footer -->';

// ------------------------------------------------------------------ domains

const HOSTNAME = /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9])\b/gi;

function isBlockedHost(host: string, blocked: readonly string[]): string | null {
  const bare = host.toLowerCase().replace(/^www\./, '');
  return blocked.find((domain) => isOnDomain(bare, domain)) ?? null;
}

/** Every blocked domain the text links or names, each once, in order of appearance. */
export function blockedDomainsIn(text: string, blocked: readonly string[]): string[] {
  return [...new Set(blockedDomainHits(text, blocked).map((hit) => hit.rule))];
}

/** Every place the text links or names a blocked domain; each hit's rule is the domain. */
function blockedDomainHits(text: string, blocked: readonly string[]): ComplianceHit[] {
  if (blocked.length === 0) return [];
  return [...text.matchAll(HOSTNAME)].flatMap((match) => {
    const domain = isBlockedHost(match[1], blocked);
    return domain ? [hitAt(text, match.index, match[0], domain)] : [];
  });
}

// ------------------------------------------------------------------ phrases

/**
 * A negation that governs the phrase right after it: "not a sure thing", "no
 * bet is ever a sure thing", "nothing is guaranteed to win", "nobody can make
 * money from betting", "there is never such a thing as a lock", "don't bet the house".
 * Only filler words may sit between, so a negation earlier in the clause
 * ("No doubt about it: a sure thing", "Nothing can stop them - a lock") does
 * not excuse the phrase.
 */
const GOVERNING_NEGATION = new RegExp(
  "\\b(?:no|not|never|nor|neither|without|nothing|none|nobody|no\\s+one|little|hardly|" +
    "(?:isn|aren|wasn|won|can|don|doesn|didn|shouldn|wouldn)['’]t|cannot)\\s+" +
    '(?:such\\s+(?:a\\s+)?thing\\s+as\\s+)?' +
    '(?:(?:a|an|the|any|is|are|was|were|be|can|could|will|would|should|ever|always|really|necessarily|quite|truly|say|said|know|tell|predict|with|bet|bets|pick|picks|tip|tips|result|results|outcome|price|selection)\\s+){0,5}$',
  'i',
);

function isNegated(text: string, index: number): boolean {
  return GOVERNING_NEGATION.test(text.slice(Math.max(0, index - 60), index));
}

/**
 * A contrast straight after the phrase that takes the hedge back: "not a sure
 * thing, but close", "not a lock - but it's as near as you'll get". Not "but
 * close games ..." or "but nearly every metric ...", where the word describes
 * something else.
 */
const RESTORED_CERTAINTY = new RegExp(
  "^[\\s,;:–—-]*(?:but|yet|though)\\s+" +
    "(?:(?:it|it['’]s|it\\s+is|they['’]re|they\\s+are|this\\s+is|that['’]s|is|are|pretty|very|damn|mighty|about|as|a)\\s+){0,3}" +
    '(?:clos(?:e|er|est)|near(?:ly|er|est)?|almost|virtually|practically|as\\s+good\\s+as|next\\s+best|not\\s+far\\s+off)\\b' +
    '(?=\\s*(?:[.!?,;:)]|\\s[-–—]|$)|\\s+(?:enough|to|as|one|it)\\b)',
  'i',
);

function isRestored(text: string, end: number): boolean {
  return RESTORED_CERTAINTY.test(text.slice(end, end + 60));
}

/** True when a match at this index is not a breach after all. */
type HitExcuse = (index: number, matched: string) => boolean;

/** One place a check fired: what matched, under which rule, and the sentence around it. */
export interface ComplianceHit {
  /** The words that broke the rule, as the text has them. */
  matched: string;
  /** The phrase rule's label, or what kind of thing a domain or amount hit is. */
  rule: string;
  /** Where the match starts in the checked text. */
  index: number;
  /** The sentence the match sits in, verbatim from the checked text: what a rewording replaces. */
  sentence: string;
}

/** Characters of the surrounding sentence a phrase hit quotes in its problem. */
export const COMPLIANCE_SENTENCE_CHARS = 160;

/** A sentence's closing mark and any citation markers after it: ".", "![2]", "?[1][4]". */
const SENTENCE_CLOSE = /^[.!?](?:\[\d{1,3}\])*/;
const ENDS_A_SENTENCE = /[.!?](?:\[\d{1,3}\])*$/;
const BLOCK_MARKER = /^(?:#{1,6}|[-*+>]|\d{1,3}[.)])\s+/;

/**
 * The sentence around text[start, end): back to the previous sentence end, line
 * break or table cell edge, forward to the next, with the citation markers that
 * follow its full stop and without the list, heading or quote marker that opens
 * a line. Always a verbatim slice of `text`.
 */
export function sentenceAround(text: string, start: number, end: number): string {
  let from = start;
  while (from > 0) {
    const before = text[from - 1];
    if (before === '\n' || before === '|') break;
    if (/\s/.test(text[from]) && ENDS_A_SENTENCE.test(text.slice(Math.max(0, from - 20), from))) break;
    from--;
  }
  let to = end;
  while (to < text.length) {
    const at = text[to];
    if (at === '\n' || at === '|') break;
    const close = SENTENCE_CLOSE.exec(text.slice(to, to + 20));
    if (close) {
      const after = to + close[0].length;
      if (after === text.length || /\s/.test(text[after])) {
        to = after;
        break;
      }
    }
    to++;
  }
  return text.slice(from, to).trim().replace(BLOCK_MARKER, '');
}

function hitAt(text: string, index: number, matched: string, rule: string): ComplianceHit {
  return { matched, rule, index, sentence: sentenceAround(text, index, index + matched.length) };
}

function phraseHits(text: string, rules: readonly PhraseRule[], isExcused: HitExcuse = () => false): ComplianceHit[] {
  const hits: ComplianceHit[] = [];
  for (const rule of rules) {
    for (const match of text.matchAll(rule.pattern)) {
      if (rule.negatable && isNegated(text, match.index) && !isRestored(text, match.index + match[0].length)) {
        continue;
      }
      if (isExcused(match.index, match[0])) continue;
      hits.push(hitAt(text, match.index, match[0], rule.label));
    }
  }
  return hits;
}

/** Each hit once per sentence, as `label` names it, with the sentence it sits in. */
function describeHits(hits: readonly ComplianceHit[], label: (hit: ComplianceHit) => string): string {
  const described = hits.map((hit) => `${label(hit)} in "${excerpt(hit.sentence, COMPLIANCE_SENTENCE_CHARS)}"`);
  return [...new Set(described)].join(', ');
}

/** A money amount: "$20", "A$1.5m", "£500", "20 dollars", "USD 100". Not "pounds": that is a fighter's weight as often as a price. */
export const CURRENCY_AMOUNT =
  /(?:\b(?:A|AU|US|NZ|C)\$|[$£€¥])\s?\d(?:[\d,.]*\d)?(?:\s?(?:m|bn|k|million|billion)\b)?|\b\d[\d,.]*\s?(?:m|bn|k|million|billion)?\s?(?:AUD|USD|GBP|EUR|NZD|dollars?|euros?)\b|\b(?:AUD|USD|GBP|EUR|NZD)\s?\d(?:[\d,.]*\d)?/gi;

// ------------------------------------------------------------------ attached bookmaker links

function destinationHost(link: AffiliateLinkDestination): string | null {
  try {
    return new URL(link.default_url).hostname;
  } catch {
    return null;
  }
}

/** Every offshore operator an affiliate row sends readers to, each once. */
function offshoreDestinations(
  links: readonly AffiliateLinkDestination[],
  rules: BookmakerLinkRules,
): string[] {
  const found = new Set<string>();
  for (const link of links) {
    const host = destinationHost(link);
    const domain = host ? isBlockedHost(host, rules.offshoreDomains) : null;
    if (domain) found.add(domain);
  }
  return [...found];
}

/**
 * A `[text](/go/<slug>)` link as a reader sees it. The text holds no '[' or line
 * break, so an earlier unclosed '[' cannot stretch it over running prose, and
 * no '!' precedes it, so an image is not taken for a link.
 */
const RENDERED_GO_LINK = /(?<!!)\[([^[\]\n]+)\]\(\/go\/([a-z0-9]+(?:-[a-z0-9]+)*)\)/g;

/** A `[text](/go/<slug>)` link in the text whose row editors attached to a licensed bookmaker. */
interface AttachedBookmakerLink {
  start: number;
  end: number;
  /** The blocked domain the row sends readers to. */
  domain: string;
}

function attachedBookmakerLinks(
  text: string,
  links: readonly AffiliateLinkDestination[],
  blocked: readonly string[],
  rules: BookmakerLinkRules,
): AttachedBookmakerLink[] {
  const domainBySlug = new Map<string, string>();
  for (const link of links) {
    const host = link.manual ? destinationHost(link) : null;
    if (!host || isBlockedHost(host, rules.offshoreDomains)) continue;
    const domain = isBlockedHost(host, blocked);
    if (domain) domainBySlug.set(link.slug, domain);
  }
  if (domainBySlug.size === 0) return [];
  return [...text.matchAll(RENDERED_GO_LINK)].flatMap((match) => {
    const domain = domainBySlug.get(match[2]);
    return domain ? [{ start: match.index, end: match.index + match[0].length, domain }] : [];
  });
}

/**
 * A bookmaker name is excused only inside an attached link - its text or its
 * /go/ target - and only when it names the bookmaker that link sends readers to.
 */
function attachedLinkExcuse(attached: readonly AttachedBookmakerLink[], rules: BookmakerLinkRules): HitExcuse {
  return (index, name) =>
    attached.some(
      (link) =>
        index >= link.start &&
        index + name.length <= link.end &&
        rules.domainsForName(name).includes(link.domain),
    );
}

// ------------------------------------------------------------------ picks table

interface MarkdownTable {
  header: string[];
  rows: string[][];
}

/** Consume escaped pipes and backslashes in pairs, as in apps/peakodds/src/lib/picks.ts. */
function cells(line: string): string[] {
  const row = line.trim().replace(/^\|/, '');
  const result: string[] = [];
  let cell = '';
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '\\' && (row[i + 1] === '|' || row[i + 1] === '\\')) {
      cell += row[++i];
    } else if (row[i] === '|') {
      result.push(cell.trim());
      cell = '';
    } else {
      cell += row[i];
    }
  }
  if (cell) result.push(cell.trim());
  return result;
}

const SEPARATOR_ROW = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;

function tablesIn(body: string): MarkdownTable[] {
  const lines = body.split('\n');
  const tables: MarkdownTable[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i].trim().startsWith('|') || !SEPARATOR_ROW.test(lines[i + 1].trim())) continue;
    const header = cells(lines[i]);
    const rows: string[][] = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith('|'); j++) rows.push(cells(lines[j]));
    tables.push({ header, rows });
    i = j - 1;
  }
  return tables;
}

const PICKS_HEADER = PICKS_TABLE_COLUMNS.map((column) => column.toLowerCase());

function isPicksTable(table: MarkdownTable): boolean {
  const header = table.header.map((cell) => cell.toLowerCase());
  return header.includes('market') && header.includes('selection');
}

function hasPicksHeader(table: MarkdownTable): boolean {
  const header = table.header.map((cell) => cell.toLowerCase());
  return header.length === PICKS_HEADER.length && header.every((cell, i) => cell === PICKS_HEADER[i]);
}

const FORBIDDEN_COLUMN = /bookmaker|bookie|\bbook\b|operator|stake|units?\b|wager|bet size|where to bet/i;

/** A bare decimal price: 1.85, 2.10, 15. Never fractional, American or with a currency sign. */
const DECIMAL_ODDS = /^\d{1,4}(?:\.\d{1,2})?$/;

export function isDecimalOdds(value: string): boolean {
  return DECIMAL_ODDS.test(value) && Number(value) >= 1.01;
}

const ZONE_OFFSETS_MINUTES: Readonly<Record<string, number>> = {
  Z: 0,
  AEST: 600,
  AEDT: 660,
  ACST: 570,
  ACDT: 630,
  AWST: 480,
};

const AS_AT = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})\s*(?:(UTC|GMT)\s*(?:([+-]\d{1,2})(?::?(\d{2}))?)?|([+-]\d{2}):?(\d{2})|([A-Z]{1,4}))$/;

/**
 * An "As at" cell as an instant, or null when it does not name a date, a time
 * and an explicit zone: "2026-10-03 14:00 AEST", "2026-10-03 04:00 UTC",
 * "2026-10-03 14:00 UTC+10".
 */
export function parseAsAt(cell: string): Date | null {
  const m = AS_AT.exec(cell.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, utcName, utcHours, utcMinutes, isoHours, isoMinutes, abbreviation] = m;
  let offset: number;
  if (utcName) {
    const sign = utcHours?.startsWith('-') ? -1 : 1;
    offset = utcHours ? sign * (Math.abs(Number(utcHours)) * 60 + Number(utcMinutes ?? 0)) : 0;
  } else if (isoHours) {
    const sign = isoHours.startsWith('-') ? -1 : 1;
    offset = sign * (Math.abs(Number(isoHours)) * 60 + Number(isoMinutes));
  } else {
    const known = ZONE_OFFSETS_MINUTES[abbreviation];
    if (known === undefined) return null;
    offset = known;
  }
  const [year, month, day, hour, minute] = [y, mo, d, h, mi].map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const local = Date.UTC(year, month - 1, day, hour, minute);
  const instant = new Date(local - offset * 60_000);
  // Date.UTC rolls 31 February into March; a calendar day that does not exist is not a time.
  if (new Date(local).getUTCDate() !== day) return null;
  return instant;
}

/** Allowance for a clock that runs a little ahead of the source that stamped the price. */
export const FUTURE_TOLERANCE_MS = 10 * MINUTE_MS;

/** Whether the research read these decimal odds on a web page in the same minute as `seen`. */
export function researchSawOddsAt(prices: readonly PriceObservation[], odds: number, seen: Date): boolean {
  const minute = Math.floor(seen.getTime() / MINUTE_MS);
  return prices.some((price) => {
    if (price.value !== odds || !isWebUrl(price.sourceUrl)) return false;
    const at = parseOffsetTimestamp(price.observedAt);
    return at !== null && Math.floor(at.getTime() / MINUTE_MS) === minute;
  });
}

function picksTableProblems(body: string, now: Date, prices?: readonly PriceObservation[]): string[] {
  // Older dossiers only recorded dateChecked. Never fall back to a date-only
  // match when the dossier has timed observations, even on another row.
  const datedOnly = prices?.every((price) => !price.observedAt);
  const tables = tablesIn(body);
  const problems: string[] = [];
  for (const table of tables) {
    const forbidden = table.header.filter((cell) => FORBIDDEN_COLUMN.test(cell));
    if (forbidden.length > 0) {
      problems.push(`a table carries a forbidden column: ${forbidden.map((c) => `"${c}"`).join(', ')}`);
    }
  }
  const picks = tables.filter(isPicksTable);
  if (picks.length === 0) {
    return [
      ...problems,
      `a preview needs a picks table with exactly the columns ${PICKS_TABLE_COLUMNS.join(' | ')}`,
    ];
  }
  for (const table of picks) {
    if (!hasPicksHeader(table)) {
      problems.push(
        `the picks table has the columns ${table.header.join(' | ')}; it must have exactly ${PICKS_TABLE_COLUMNS.join(' | ')}`,
      );
      continue;
    }
    if (table.rows.length === 0) problems.push('the picks table has no picks');
    for (const [i, row] of table.rows.entries()) {
      const n = i + 1;
      if (row.length !== PICKS_HEADER.length) {
        problems.push(`picks table row ${n} has ${row.length} cells, not ${PICKS_HEADER.length}`);
        continue;
      }
      const [market, selection, odds, asAt] = row;
      if (!market || !selection) problems.push(`picks table row ${n} is missing its market or selection`);
      if (!isDecimalOdds(odds)) {
        problems.push(`picks table row ${n}: "${odds}" is not a decimal price (e.g. 1.85)`);
      }
      const seen = parseAsAt(asAt);
      if (!seen) {
        problems.push(
          `picks table row ${n}: "${asAt}" is not an As at time with an explicit zone (e.g. 2026-10-03 14:00 AEST)`,
        );
      } else if (seen.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
        problems.push(`picks table row ${n}: the As at time "${asAt}" is in the future`);
      } else if (prices && isDecimalOdds(odds)) {
        const matched = datedOnly
          ? prices.some(
              (price) =>
                price.value === Number(odds) && isWebUrl(price.sourceUrl) && price.dateChecked === asAt.slice(0, 10),
            )
          : researchSawOddsAt(prices, Number(odds), seen);
        if (!matched) problems.push(`picks table row ${n}: no matching price and observation time in the research`);
      }
    }
  }
  return problems;
}

/**
 * The oldest "As at" in a preview's picks table, as an ISO instant - the time
 * the stalest price on the page was seen, which is what `odds_as_at` records.
 * Null when there is no valid picks table.
 */
export function previewOddsAsAt(body: string): string | null {
  const times = tablesIn(body)
    .filter(hasPicksHeader)
    .flatMap((table) => table.rows.map((row) => parseAsAt(row[3] ?? '')))
    .filter((time): time is Date => time !== null);
  if (times.length === 0) return null;
  return new Date(Math.min(...times.map((time) => time.getTime()))).toISOString();
}

// ------------------------------------------------------------------ footer

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The body without this edition's footer: the marked block, or the footer text
 * verbatim if an edit pass dropped the markers. For any stage that re-reads an
 * assembled body and should not treat the footer as the writer's copy.
 */
export function stripComplianceFooter(body: string, edition: Pick<Edition, 'complianceFooter'>): string {
  const footer = edition.complianceFooter.trim();
  let bare = body.replace(
    new RegExp(`\\n*${escapeRegExp(FOOTER_START)}[\\s\\S]*?${escapeRegExp(FOOTER_END)}\\n*`, 'g'),
    '\n\n',
  );
  if (footer) bare = bare.split(footer).join('');
  return bare;
}

/**
 * Append the edition's compliance footer from data. Idempotent: the runner
 * writes the assembled body back over the draft, so a re-assembly meets the
 * footer it appended last time and replaces it rather than stacking a second.
 * An edition with no footer gets its body back untouched.
 */
export function appendComplianceFooter(body: string, edition: Pick<Edition, 'complianceFooter'>): string {
  const footer = edition.complianceFooter.trim();
  if (!footer) return body;
  return `${stripComplianceFooter(body, edition).trimEnd()}\n\n${FOOTER_START}\n${footer}\n${FOOTER_END}\n`;
}

// ------------------------------------------------------------------ the check

/**
 * One thing that stops the article being published. `repairable` problems are
 * wording in the checked text - rewriting the sentences in `hits` fixes them
 * without touching anything else; the rest need the sources, the affiliate
 * rows or the picks table changed, which no rewording can do.
 */
export interface ComplianceProblem {
  /** The rule's name as an operator or a model reads it: "certainty language", "blocked domain". */
  rule: string;
  /** The reader-safe sentence an operator reads. */
  message: string;
  repairable: boolean;
  /** The places in the checked text it fired; empty for a problem with no one place. */
  hits: ComplianceHit[];
}

const PHRASE_CATEGORIES: ReadonlyArray<[keyof PhraseRules, string]> = [
  ['certainty', 'certainty language'],
  ['inducement', 'inducement terms'],
  ['income', 'betting framed as income'],
  ['staking', 'staking advice'],
  ['bookmaker', BOOKMAKER_NAMED_MESSAGE],
];

/**
 * Everything that stops this article being published on this platform, as
 * reader-safe sentences; empty when it passes. The footer this code appends is
 * not checked - it is ours, and its "nothing here is a guarantee" is the point.
 */
export function complianceProblems(
  body: string,
  ctx: ComplianceContext,
  options: ComplianceOptions = {},
): string[] {
  return complianceReport(body, ctx, options).map((problem) => problem.message);
}

/** complianceProblems with each problem's rule, hits and whether rewording can fix it. */
export function complianceReport(
  body: string,
  ctx: ComplianceContext,
  options: ComplianceOptions = {},
): ComplianceProblem[] {
  const text = stripComplianceFooter(body, ctx.edition);
  const problems: ComplianceProblem[] = [];

  const blocked = ctx.platform.blockedLinkDomains;
  const inBody = blockedDomainHits(text, blocked);
  if (inBody.length > 0) {
    problems.push({
      rule: 'blocked domain',
      message: `links or names a blocked domain on ${ctx.platform.name}: ${describeHits(inBody, (hit) => hit.rule)}`,
      repairable: true,
      hits: inBody,
    });
  }
  const inSources = blockedDomainsIn((options.sourceUrls ?? []).join('\n'), blocked);
  if (inSources.length > 0) {
    problems.push({
      rule: 'blocked source',
      message: `cites a blocked domain as a source: ${inSources.join(', ')}`,
      repairable: false,
      hits: [],
    });
  }

  const links = options.links ?? [];
  const linkRules = BOOKMAKER_LINK_RULES[ctx.platform.id];
  const offshore = linkRules ? offshoreDestinations(links, linkRules) : [];
  if (offshore.length > 0) {
    problems.push({
      rule: 'offshore operator',
      message: `${OFFSHORE_LINK_MESSAGE}: ${offshore.join(', ')}`,
      repairable: false,
      hits: [],
    });
  }
  const bookmakerExcuse: HitExcuse | undefined = linkRules
    ? attachedLinkExcuse(attachedBookmakerLinks(text, links, blocked, linkRules), linkRules)
    : undefined;

  // An edition with no currency serves readers in many, so it quotes none.
  if (ctx.edition.currency === null) {
    const amounts = [...text.matchAll(CURRENCY_AMOUNT)].map((m) => hitAt(text, m.index, m[0], 'currency amount'));
    if (amounts.length > 0) {
      problems.push({
        rule: 'currency amount in an edition with no currency',
        message: `quotes a currency amount in an edition with no currency: ${describeHits(amounts, (hit) => `"${hit.matched.trim()}"`)}`,
        repairable: true,
        hits: amounts,
      });
    }
  }

  const rules = PHRASE_RULES[ctx.platform.id];
  if (rules) {
    for (const [key, name] of PHRASE_CATEGORIES) {
      const hits = phraseHits(text, rules[key], key === 'bookmaker' ? bookmakerExcuse : undefined);
      if (hits.length > 0) {
        problems.push({
          rule: name,
          message: `${name}: ${describeHits(hits, (hit) => `"${hit.matched}" (${hit.rule})`)}`,
          repairable: true,
          hits,
        });
      }
    }
  }

  if (options.postType === 'preview') {
    problems.push(
      ...picksTableProblems(text, options.now ?? new Date(), options.priceObservations).map((message): ComplianceProblem => ({
        rule: 'picks table',
        message,
        repairable: false,
        hits: [],
      })),
    );
  }
  return problems;
}
