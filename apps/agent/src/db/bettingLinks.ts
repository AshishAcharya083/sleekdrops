// Betting-app links: the affiliate_links rows staff manage by hand for a site
// that earns through betting links (PeakOdds). A row is one of them when it
// carries a partner_name; the pipeline's and Amazon's rows never do, so they
// are neither listed nor editable here.
//
// Every statement names the platform: affiliate_links is shared by every site
// and keyed by (platform_id, slug), and another site's row of the same slug
// must answer exactly like a missing one.
import { z } from 'zod';
import { isWebUrl, manualDestinationProblems } from '../content/contract.js';
import { GO_SLUG } from '../content/offers.js';
import { describeIssue } from '../lib/inputIssue.js';
import type { Platform } from '../platform/types.js';
import { publishedPostsLinking } from '../tools/contentStore.js';
import { q } from './pool.js';

/** The columns a betting-link reply carries. */
export const BETTING_LINK_COLUMNS = 'slug, partner_name, default_url, edition_id, created_at, updated_at';

export interface BettingLink {
  slug: string;
  partner_name: string;
  default_url: string;
  /** NULL only on a row edited outside the panel to serve every edition. */
  edition_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export const BETTING_LINKS_UNAVAILABLE_ERROR = 'this site does not earn through betting links';
export const BETTING_LINK_SLUG_TAKEN_ERROR = 'this site already has a /go/ link with that slug';
export const BETTING_LINK_IN_USE_ERROR = 'published posts still link to it';
export const BETTING_LINK_GO_DESTINATION_ERROR = 'must not point at a /go/ link';
export const BETTING_LINK_HTTPS_ERROR = 'must be an https address';
export const BETTING_LINK_TAGGED_DESTINATION_ERROR = 'must not carry an Amazon Associates tag';

/** A betting-link request the operator can correct, with the status it answers. */
export class BettingLinkError extends Error {
  readonly status: 400 | 409;

  constructor(status: 400 | 409, message: string) {
    super(message);
    this.name = 'BettingLinkError';
    this.status = status;
  }
}

/**
 * Whether an affiliate_links row (by its `alias`) is a link staff manage here
 * rather than one the pipeline or the Amazon flow wrote.
 */
export const bettingLinkRowSql = (alias = 'affiliate_links'): string => `${alias}.partner_name IS NOT NULL`;

export const managesBettingLinks = (platform: Pick<Platform, 'monetisation'>): boolean =>
  platform.monetisation === 'betting';

/** Refuse a betting-link request from a site that earns some other way. */
export function requireBettingLinks(platform: Pick<Platform, 'monetisation'>): void {
  if (!managesBettingLinks(platform)) throw new BettingLinkError(409, BETTING_LINKS_UNAVAILABLE_ERROR);
}

// Mirrors apps/peakodds/src/lib/go-redirect.ts (the slug the redirect resolves)
// and apps/admin/src/betting-links.ts (bettingLinkErrors). Each side's sibling
// test pins the same valid and invalid slug examples.
const slugSchema = z
  .string()
  .min(2)
  .max(80)
  .regex(GO_SLUG, 'must be lowercase letters and digits joined by hyphens');

/** The fields a create and an edit both set; the slug never changes after create. */
function linkFieldsSchema(platform: Pick<Platform, 'editions'>) {
  const editionIds = platform.editions.map((edition) => edition.id);
  return z.object({
    partner_name: z.string().trim().min(1).max(80),
    default_url: z
      .string()
      .trim()
      .refine(isWebUrl, 'must be a web address')
      .refine((url) => !isWebUrl(url) || new URL(url).protocol === 'https:', BETTING_LINK_HTTPS_ERROR)
      // With https settled, the only other manual-destination problem is a tag.
      .refine(
        (url) => !isWebUrl(url) || manualDestinationProblems('', url).length === 0,
        BETTING_LINK_TAGGED_DESTINATION_ERROR,
      )
      .refine((url) => !isWebUrl(url) || !new URL(url).pathname.startsWith('/go/'), BETTING_LINK_GO_DESTINATION_ERROR),
    edition_id: z.string().refine((id) => editionIds.includes(id), `must be one of ${editionIds.join(', ')}`),
  });
}

export type BettingLinkFields = z.infer<ReturnType<typeof linkFieldsSchema>>;
export type BettingLinkInput = BettingLinkFields & { slug: string };

function parsed<T>(result: z.SafeParseReturnType<unknown, T>): T {
  if (!result.success) throw new BettingLinkError(400, describeIssue('', result.error.issues[0]));
  return result.data;
}

/** A POST body, checked against the editions of the site it is for. */
export function parseBettingLinkCreate(body: unknown, platform: Pick<Platform, 'editions'>): BettingLinkInput {
  return parsed(linkFieldsSchema(platform).extend({ slug: slugSchema }).strict().safeParse(body));
}

/** A PUT body; a body that tries to rename the link is refused. */
export function parseBettingLinkUpdate(body: unknown, platform: Pick<Platform, 'editions'>): BettingLinkFields {
  return parsed(linkFieldsSchema(platform).strict().safeParse(body));
}

/** The site's betting links by edition, then partner, then slug. */
export async function listBettingLinks(platformId: string): Promise<BettingLink[]> {
  return q<BettingLink>(
    `SELECT ${BETTING_LINK_COLUMNS} FROM affiliate_links
      WHERE platform_id = $1 AND ${bettingLinkRowSql()}
      ORDER BY edition_id, partner_name, slug`,
    [platformId],
  );
}

/** Add a link; a slug the site already uses for any /go/ link is refused. */
export async function createBettingLink(platformId: string, input: BettingLinkInput): Promise<BettingLink> {
  const [link] = await q<BettingLink>(
    `INSERT INTO affiliate_links (platform_id, slug, partner_name, default_url, edition_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (platform_id, slug) DO NOTHING
     RETURNING ${BETTING_LINK_COLUMNS}`,
    [platformId, input.slug, input.partner_name, input.default_url, input.edition_id],
  );
  if (!link) throw new BettingLinkError(409, BETTING_LINK_SLUG_TAKEN_ERROR);
  return link;
}

/** Rewrite a link's partner, destination and edition; null when the site has no such link. */
export async function updateBettingLink(
  platformId: string,
  slug: string,
  fields: BettingLinkFields,
): Promise<BettingLink | null> {
  const [link] = await q<BettingLink>(
    `UPDATE affiliate_links
        SET partner_name = $3, default_url = $4, edition_id = $5
      WHERE platform_id = $1 AND slug = $2 AND ${bettingLinkRowSql()}
      RETURNING ${BETTING_LINK_COLUMNS}`,
    [platformId, slug, fields.partner_name, fields.default_url, fields.edition_id],
  );
  return link ?? null;
}

/**
 * Delete a link unless a published post of the site still links it, which
 * would break that post's live /go/ redirect. False when there is no such link.
 */
export async function removeBettingLink(platformId: string, slug: string): Promise<boolean> {
  const [link] = await q<{ slug: string }>(
    `SELECT slug FROM affiliate_links WHERE platform_id = $1 AND slug = $2 AND ${bettingLinkRowSql()}`,
    [platformId, slug],
  );
  if (!link) return false;
  const usedBy = await publishedPostsLinking(platformId, slug);
  if (usedBy.length > 0) {
    throw new BettingLinkError(409, `${BETTING_LINK_IN_USE_ERROR}: ${usedBy.join(', ')}`);
  }
  const deleted = await q(
    `DELETE FROM affiliate_links WHERE platform_id = $1 AND slug = $2 AND ${bettingLinkRowSql()} RETURNING slug`,
    [platformId, slug],
  );
  return deleted.length > 0;
}
