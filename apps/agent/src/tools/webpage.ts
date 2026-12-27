// Plain-text read of a public web page — the second half of fact checking. A
// search snippet only proves someone said a thing; the page it came from is
// where the number actually lives, so an agent that can search but not read
// can confirm that a claim exists and never that it is true.
//
// The direct read is deliberately small: no headless browser, no JavaScript, no
// cookies. Markup is stripped and the text is capped, because this lands in a
// model prompt and an uncapped page would eat the context window the evidence
// needs.
import { BOT_USER_AGENT } from '../lib/botUserAgent.js';
import { errorText } from '../lib/errorText.js';
import { excerpt } from '../lib/excerpt.js';
import { HttpStatusError } from '../lib/httpStatusError.js';
import { createLogger } from '../lib/log.js';
import { productOffers, type ProductOffer } from './productOffer.js';
import { checkPublicAddress, checkRedirectedTo, fetchPublic, type PublicAddressDeps } from './publicAddress.js';
import { type WebAccess, webAccess } from './webAccess.js';
import { notePage } from './webUse.js';

const FETCH_TIMEOUT_MS = 15_000;
const MAX_HTML_BYTES = 2_000_000;
/** How much of a page is returned to be shown as it is. */
export const PAGE_TEXT_CHARS = 12_000;
/** Practically all of it, for a caller that picks its parts: few pages hold more text. */
const WHOLE_PAGE_CHARS = 60_000;
/** How much of a note on a page is quoted. */
const NOTE_CHARS = 300;
/** A heading's opening tag, with the breaks and tags before its first word. */
const HEADING_OPENS = /<h([1-6])(?=[\s>])[^<>]*>(?:\s|<(?!\/h)[^<>]*>)*/gi;

const log = createLogger('webpage');

export interface PageRead {
  url: string;
  title: string;
  text: string;
  /** The day the page is dated, YYYY-MM-DD, or only its month or year when no more is known. Absent on a direct read. */
  published?: string;
  /** When this text was read, ISO 8601: the moment a price on it was seen. */
  readAt: string;
}

/** A page for a caller that picks its parts (lib/passages.ts). */
export interface WholePage extends PageRead {
  /** What to say of the page whichever parts are picked: that it was cut, or may be incomplete. */
  notes?: string[];
}

/** A product page with the offers its markup states beside its text. */
export interface OfferPage extends PageRead {
  offers: ProductOffer[];
}

export interface PageReadDeps extends PublicAddressDeps {
  webAccess?: WebAccess;
  now?: () => number;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * Decode the entities a text extract actually meets. Named ones are the short
 * list above; numeric ones are decoded generally, because product pages are
 * full of them — &#8212; in a title, &#8203; inside a price — and leaving them
 * raw hands the model a spec sheet peppered with punctuation codes.
 */
function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, token: string) => {
    if (token[0] === '#') {
      const code = Number(
        token[1] === 'x' || token[1] === 'X' ? `0x${token.slice(2)}` : token.slice(1),
      );
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[token.toLowerCase()] ?? match;
  });
}

/**
 * HTML → readable text. Exported for the tests: this is the part with rules in
 * it, and it must never need the network to be checked.
 */
export function htmlToText(html: string): { title: string; text: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  const stripped = html
    // Whole elements whose contents are never prose.
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // A heading keeps its rank, which tells what stands under it from what stands under the next.
    .replace(HEADING_OPENS, (_tag, level: string) => `\n${'#'.repeat(Number(level))} `)
    // Block boundaries become line breaks so headings don't fuse into the body.
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    // Collapse the whitespace the tag strip leaves behind, keeping paragraphs.
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .replace(/^[ \t]+|[ \t]+$/gm, '');
  // Decode last: a page that displays escaped markup (&lt;p&gt;) must end up
  // with that text, not with a tag this function has already stopped stripping.
  return { title: decodeTitle(title), text: decodeEntities(stripped).trim() };
}

function decodeTitle(raw: string): string {
  return decodeEntities(raw).replace(/\s+/g, ' ').trim();
}

/**
 * Fetch one public page and return its text, truncated. Throws with a message
 * the model can act on — a tool that fails silently teaches an agent that the
 * claim checked out.
 */
export async function fetchPageText(url: string, deps: PageReadDeps = {}): Promise<PageRead> {
  const { notes, ...page } = await fetchPage(url, PAGE_TEXT_CHARS, deps);
  return { ...page, text: [page.text, ...inBrackets(notes)].join('\n\n') };
}

/** The same for a caller that picks its parts: practically the whole page, with its notes apart from its text. */
export async function fetchWholePage(url: string, deps: PageReadDeps = {}): Promise<WholePage> {
  return fetchPage(url, WHOLE_PAGE_CHARS, deps);
}

/**
 * Read a product page for its price: its text and the offers its markup
 * states. Always read directly, by the agent itself, now: the offers are in
 * the markup web access does not return, and web access answers from pages it
 * keeps for hours, where a price has to be read today. A page that answers
 * with an HTTP error throws HttpStatusError carrying its status.
 */
export async function fetchOfferPage(url: string, deps: PageReadDeps = {}): Promise<OfferPage> {
  let hasText = false;
  try {
    const parsed = await checkedPageUrl(url, deps);
    const { url: readUrl, html } = await readHtml(parsed, deps);
    const { title, text } = htmlToText(html);
    hasText = text.trim() !== '';
    return {
      url: readUrl.toString(),
      title,
      text: text.slice(0, WHOLE_PAGE_CHARS),
      readAt: new Date((deps.now ?? Date.now)()).toISOString(),
      offers: productOffers(html),
    };
  } finally {
    notePage(hasText);
  }
}

/** A page's notes as they are shown behind its text. */
export function inBrackets(notes: WholePage['notes'] = []): string[] {
  return notes.map((note) => `[${excerpt(note, NOTE_CHARS)}]`);
}

async function fetchPage(url: string, maxChars: number, deps: PageReadDeps): Promise<WholePage> {
  let hasText = false;
  try {
    const page = await readPublicPage(url, maxChars, deps);
    hasText = page.text.trim() !== '';
    return page;
  } finally {
    notePage(hasText);
  }
}

/** The address of a page that may be read: a web URL whose host is public. */
async function checkedPageUrl(url: string, deps: PublicAddressDeps): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`not a URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`only http(s) URLs can be read, got ${parsed.protocol}`);
  }
  await checkPublicAddress(parsed, deps);
  return parsed;
}

async function readPublicPage(url: string, maxChars: number, deps: PageReadDeps): Promise<WholePage> {
  // Before either reader: web access would read an internal address on its own network.
  const parsed = await checkedPageUrl(url, deps);

  const client = deps.webAccess ?? webAccess;
  const fromService = client.ready() ? await readThroughWebAccess(client, parsed, maxChars, deps) : null;
  const page = fromService ?? (await readDirectly(parsed, maxChars, deps));
  return { readAt: new Date((deps.now ?? Date.now)()).toISOString(), ...page };
}

/**
 * What tells the product a page is about, or null while web access is not there
 * to ask. It alone can tell, so there is no direct read to fall back on.
 */
export function productReader(deps: PageReadDeps = {}): WebAccess['readProduct'] | null {
  const client = deps.webAccess ?? webAccess;
  if (!client.ready()) return null;
  return async (url) => {
    await checkPublicAddress(new URL(url), deps);
    return client.readProduct(url);
  };
}

/** A page as one of the two readers returns it: without a time of its own it was read just now. */
type ReadText = Omit<WholePage, 'readAt'> & Partial<Pick<WholePage, 'readAt'>>;

const cutAt = (maxChars: number) => `truncated at ${maxChars} characters`;

async function readThroughWebAccess(
  client: WebAccess,
  url: URL,
  maxChars: number,
  deps: PublicAddressDeps,
): Promise<ReadText | null> {
  const answer = await client.readPage(url.toString(), maxChars).catch((err: unknown) => {
    log.warn('web access page read failed; reading the page directly', { host: url.hostname, error: errorText(err) });
    return null;
  });
  if (!answer) return null;
  if ('unreadable' in answer) throw new Error(answer.unreadable);
  const { content, truncated, warnings, ...page } = answer.page;
  // Web access follows a page's redirects on its own, so where it ended up is checked after.
  if (URL.canParse(page.url)) await checkRedirectedTo(new URL(page.url), deps);
  return { ...page, text: content, notes: truncated ? [...warnings, cutAt(maxChars)] : warnings };
}

async function readDirectly(parsed: URL, maxChars: number, deps: PublicAddressDeps): Promise<ReadText> {
  const { url, html } = await readHtml(parsed, deps);
  const { title, text } = htmlToText(html);
  return {
    url: url.toString(),
    title,
    text: text.slice(0, maxChars),
    notes: text.length > maxChars ? [cutAt(maxChars)] : [],
  };
}

/** A page's markup, read by the agent itself through the public-address guard, and where it came from. */
async function readHtml(parsed: URL, deps: PublicAddressDeps): Promise<{ url: URL; html: string }> {
  const { response: res, url } = await fetchPublic(
    parsed,
    {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        'User-Agent': BOT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
      },
    },
    deps,
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw new HttpStatusError(`HTTP ${res.status} fetching ${parsed.hostname}`, res.status);
  }

  const contentType = (res.headers.get('content-type') ?? '').split(';')[0].trim();
  if (contentType && !/^text\/|\+xml$|^application\/(xhtml|xml|json)$/.test(contentType)) {
    throw new Error(`${parsed.hostname} served ${contentType}, which has no text to read`);
  }

  const body = await res.arrayBuffer();
  const html = Buffer.from(body.byteLength > MAX_HTML_BYTES ? body.slice(0, MAX_HTML_BYTES) : body)
    .toString('utf8');
  return { url, html };
}
