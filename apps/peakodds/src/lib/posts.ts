// The site's one reader of posts. scripts/fetch-content.mjs copies PeakOdds'
// published `posts` rows from Supabase into CONTENT_CACHE_FILE before a build;
// every page reads them through loadPosts, getEditionPosts and getPost, which
// turn each row into a typed PeakOddsPost or fail the build naming the post.
// Listings read every post with loadPosts, since each edition lists both
// editions' posts; a post's own page is built only in its edition
// (getEditionPosts).
import { readFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { isEditionId, type EditionId } from '../data/editions.ts';
import { parsePostArtManifest, POST_ART_MANIFEST_FILE, postArtAlt, postArtKey, type PostArt, type PostArtManifest } from './post-art.ts';
import { isPostType, type PeakOddsPostType } from './post-types.ts';

export type { PeakOddsPostType };

/**
 * One entry of a post's frontmatter `sources`, as the agent's assembler
 * writes it. Its position in the list is the number the body's citation
 * markers use, so the list is kept whole and in order.
 */
export interface PostSource {
  /** An http or https address. */
  readonly url: string;
  /** Who published it; the hostname when the agent stored none. */
  readonly publisher: string;
  /** 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD', as precise as the source itself; null when it gives none. */
  readonly date: string | null;
}

export interface PeakOddsPost {
  readonly slug: string;
  readonly title: string;
  /** Frontmatter dek, or '' when the post has none. */
  readonly description: string;
  /** The post's category display name, e.g. 'AFL', 'Rugby Union'. */
  readonly sport: string;
  readonly postType: PeakOddsPostType;
  readonly editionId: EditionId;
  /** Frontmatter tags, or [] when the post has none. */
  readonly tags: readonly string[];
  /** Frontmatter sources in citation order, or [] when the post has none. */
  readonly sources: readonly PostSource[];
  /** 'YYYY-MM-DD', the published calendar day. */
  readonly pubDate: string;
  /** 'YYYY-MM-DD', or null when the post was never revised. */
  readonly updatedDate: string | null;
  /** When the event the post previews starts; null for a post with no event. */
  readonly eventStartsAt: Date | null;
  /** When the post's prices were seen; null when no price was recorded. */
  readonly oddsAsAt: Date | null;
  /** Raw markdown, with the edition footer already appended by the agent. */
  readonly body: string;
  /** Frontmatter heroImage: where the agent stored the post's AI art, or null when it has none. Pages draw `art` instead. */
  readonly heroImage: string | null;
  /** The post's art as copied onto the site; null when it has none or the copy failed, and its pages draw the sport glyph. */
  readonly art: PostArt | null;
}

/** The `posts` columns a PeakOddsPost is built from, in Supabase Data API `select` form. */
export const POST_ROW_COLUMNS =
  'slug,title,category,post_type,pub_date,updated_date,edition_id,event_starts_at,odds_as_at,frontmatter_json,body_md';

/** Where fetch-content.mjs leaves the rows, relative to the app root (the build's working directory). */
export const CONTENT_CACHE_FILE = '.content-cache/posts.json';

const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE_DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const WEB_PROTOCOLS = new Set(['http:', 'https:']);

/** Published posts of one edition, newest pubDate first, then slug ascending: the posts that have a page in it. */
export async function getEditionPosts(editionId: EditionId): Promise<PeakOddsPost[]> {
  const posts = await loadPosts();
  return posts.filter((post) => post.editionId === editionId);
}

export async function getPost(editionId: EditionId, slug: string): Promise<PeakOddsPost | undefined> {
  const posts = await getEditionPosts(editionId);
  return posts.find((post) => post.slug === slug);
}

/**
 * Every cached post, in listing order, with the art fetch-content.mjs copied
 * beside the cache. Fails when the cache is missing or any row is malformed;
 * no art manifest means no post has art.
 */
export async function loadPosts(cacheFile: string = resolve(CONTENT_CACHE_FILE)): Promise<PeakOddsPost[]> {
  let text: string;
  try {
    text = await readFile(cacheFile, 'utf8');
  } catch (error) {
    throw new Error(
      `No PeakOdds content at ${cacheFile}. Run \`pnpm --filter @hulaki/peakodds fetch-content\` first.`,
      { cause: error },
    );
  }
  const manifestFile = resolve(dirname(cacheFile), basename(POST_ART_MANIFEST_FILE));
  const manifest = await readFile(manifestFile, 'utf8').then(
    (manifestText) => parsePostArtManifest(JSON.parse(manifestText)),
    () => ({}),
  );
  return parsePostRows(JSON.parse(text), manifest);
}

/**
 * Supabase `posts` rows as typed posts, newest pubDate first, then slug, each
 * given the art `manifest` holds for it. Throws on the first malformed row,
 * naming its slug: a post with no edition or an unknown one has nowhere on the
 * site to go, and guessing one would show it to the wrong audience.
 */
export function parsePostRows(rows: unknown, manifest: PostArtManifest = {}): PeakOddsPost[] {
  if (!Array.isArray(rows)) throw new Error('PeakOdds posts must be a JSON array of rows');
  return rows.map((row, index) => parsePostRow(row, index, manifest)).sort(byListingOrder);
}

function byListingOrder(a: PeakOddsPost, b: PeakOddsPost): number {
  if (a.pubDate !== b.pubDate) return a.pubDate < b.pubDate ? 1 : -1;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

function parsePostRow(row: unknown, index: number, manifest: PostArtManifest): PeakOddsPost {
  if (!isRecord(row)) throw new Error(`PeakOdds post row ${index} is not an object`);
  const slug = row.slug;
  if (typeof slug !== 'string' || slug === '') throw new Error(`PeakOdds post row ${index} has no slug`);
  const field = rowReader(slug, row);

  const editionId = row.edition_id;
  if (editionId === null || editionId === undefined || editionId === '') {
    throw new Error(`PeakOdds post '${slug}' has no edition_id`);
  }
  if (typeof editionId !== 'string' || !isEditionId(editionId)) {
    throw new Error(`PeakOdds post '${slug}' has an unknown edition_id '${String(editionId)}'`);
  }

  const postType = field.string('post_type');
  if (!isPostType(postType)) throw new Error(`PeakOdds post '${slug}' has an unknown post_type '${postType}'`);

  const frontmatter = field.frontmatter();
  const sport = field.string('category');
  const artKey = postArtKey({ editionId, slug });
  const copiedArt = Object.hasOwn(manifest, artKey) ? manifest[artKey] : undefined;
  return {
    slug,
    title: field.string('title'),
    description: optionalString(frontmatter.dek) ?? '',
    sport,
    postType,
    editionId,
    tags: Array.isArray(frontmatter.tags) ? frontmatter.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    sources: parseSources(slug, frontmatter.sources),
    pubDate: field.calendarDay('pub_date'),
    updatedDate: field.optionalCalendarDay('updated_date'),
    eventStartsAt: field.optionalInstant('event_starts_at'),
    oddsAsAt: field.optionalInstant('odds_as_at'),
    body: field.string('body_md'),
    heroImage: optionalString(frontmatter.heroImage)?.trim() || null,
    art: copiedArt ? { ...copiedArt, alt: postArtAlt(optionalString(frontmatter.heroAlt) ?? '', sport) } : null,
  };
}

/** Reads one row's columns, naming the post and the column in every refusal. */
function rowReader(slug: string, row: Record<string, unknown>) {
  const invalid = (column: string, expected: string): Error =>
    new Error(`PeakOdds post '${slug}' has an invalid ${column}: expected ${expected}`);

  const string = (column: string): string => {
    const value = row[column];
    if (typeof value !== 'string') throw invalid(column, 'text');
    return value;
  };

  const calendarDay = (column: string): string => {
    const value = row[column];
    if (typeof value !== 'string' || !CALENDAR_DAY.test(value)) throw invalid(column, 'a YYYY-MM-DD date');
    return value;
  };

  const isAbsent = (column: string): boolean => row[column] === null || row[column] === undefined;

  return {
    string,
    calendarDay,
    optionalCalendarDay: (column: string): string | null => (isAbsent(column) ? null : calendarDay(column)),
    optionalInstant: (column: string): Date | null => {
      if (isAbsent(column)) return null;
      const value = row[column];
      const instant = typeof value === 'string' ? new Date(value) : null;
      if (!instant || Number.isNaN(instant.getTime())) throw invalid(column, 'a timestamp');
      return instant;
    },
    /** frontmatter_json: an object from the Data API (JSONB), or JSON text. */
    frontmatter: (): Record<string, unknown> => {
      const value = row.frontmatter_json;
      let parsed: unknown = value;
      if (typeof value === 'string') {
        try {
          parsed = JSON.parse(value);
        } catch {
          throw invalid('frontmatter_json', 'valid JSON');
        }
      }
      if (!isRecord(parsed)) throw invalid('frontmatter_json', 'a JSON object');
      return parsed;
    },
  };
}

/**
 * Frontmatter `sources` as typed sources. A malformed entry fails the build
 * rather than being dropped: dropping one would renumber every source after
 * it, and the body's citation markers would then point at the wrong rows.
 */
function parseSources(slug: string, value: unknown): PostSource[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`PeakOdds post '${slug}' has invalid frontmatter sources: expected a list`);
  return value.map((entry, index) => {
    const invalid = (expected: string): Error =>
      new Error(`PeakOdds post '${slug}' has an invalid source ${index + 1}: expected ${expected}`);
    if (!isRecord(entry)) throw invalid('an object');
    const url = typeof entry.url === 'string' && URL.canParse(entry.url) ? new URL(entry.url) : null;
    if (!url || !WEB_PROTOCOLS.has(url.protocol) || url.hostname === '') throw invalid('an http or https url');
    const date = entry.date ?? null;
    if (date !== null && !isSourceDate(date)) throw invalid('a YYYY, YYYY-MM or YYYY-MM-DD date');
    const publisher = optionalString(entry.publisher)?.trim() || url.hostname.replace(/^www\./, '');
    return { url: url.href, publisher, date };
  });
}

function isSourceDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = SOURCE_DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [match[1], match[2] ?? '01', match[3] ?? '01'].map(Number);
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
