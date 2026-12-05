// Publisher — writes the finished article into its platform's content
// database (the posts and affiliate_links tables that platform's website
// builds from - for SleekDrops, in the pipeline's own Supabase database; for
// any other platform, a database of its own that db/contentSchema.ts sets up)
// and fires that platform's rebuild. No LLM involved: this stage is
// deterministic.
//
// Re-entrant by design: a retry-forward run passes through here again, as does
// a republish and the admin-feedback loop. The content writes are upserts on
// (platform_id, slug) and were always safe to repeat; what was not safe is
// everything that is only true the first time - the publication date the site
// prints, and the rebuild dispatch. Both are keyed on the article now:
// `pub_date` is stamped once and reused, and the dispatch fires only when the
// content that reaches the site is actually different from what was pushed
// last time.
import { createHash } from 'node:crypto';
import { todayInSydney } from '../content/contract.js';
import { ensureContentSchema } from '../db/contentSchema.js';
import { getSetting, q } from '../db/pool.js';
import { createLogger } from '../lib/log.js';
import { contentQuery } from '../tools/contentStore.js';
import { dispatchContentUpdated } from '../tools/github.js';
import { claimHeld, LeaseLostError, updateClaimed } from '../pipeline/lease.js';
import { isReviewStale, PUBLISHER_REVIEW_STALE_ERROR } from '../pipeline/retry.js';
import type { ArticleRow } from '../pipeline/types.js';
import { resolveIsolatedPublishTarget } from '../platform/publishTarget.js';
import { loadPlatform } from '../platform/registry.js';

const log = createLogger('publisher');

export interface PublishOptions {
  /**
   * The publish mode this pass runs under, instead of reading the admin
   * setting. Only a test passes it: `publish_mode` is one global settings row,
   * so a suite that flipped it to drive the draft path would be flipping it
   * under every other suite running against the same database at the time.
   */
  publishMode?: string;
  /** The clock the kick-off check reads. Only a test passes it. */
  now?: () => Date;
}

export interface PublishResult {
  slug: string;
  /** The status the post row was written with. */
  postStatus: 'published' | 'draft';
  /** Whether *this* pass rebuilt the site. A repeat pass over unchanged
   *  content returns false. */
  dispatched: boolean;
}

/**
 * What the last pass pushed live, as one comparable value. The post's status
 * is part of it as well as the content: a piece parked as a draft and later
 * published again is unchanged text that still has to rebuild the site.
 */
function publishedDigest(
  slug: string,
  postStatus: string,
  frontmatter: unknown,
  body: string,
  event: EventFields | null,
): string {
  const hash = createHash('sha256').update(
    `${slug}\n${postStatus}\n${JSON.stringify(frontmatter)}\n${body}`,
  );
  // Only an event-bound piece hashes its event, so every other piece keeps the
  // digest it was last pushed under. A corrected kick-off time is a change the
  // site shows ("This preview has expired") and has to rebuild for.
  if (event) hash.update(`\n${event.event_starts_at}\n${event.odds_as_at}`);
  return hash.digest('hex');
}

interface PublishState {
  pub_date: string | null;
  published_digest: string | null;
  event_starts_at: Date | null;
  odds_as_at: Date | null;
}

/**
 * The publish receipt for this article - the date it was first published (null
 * until then) and the digest of the last version pushed live - plus the event
 * it is bound to, read fresh rather than off the claimed row so a kick-off
 * time corrected since the claim is the one the check below sees.
 */
async function publishState(articleId: string): Promise<PublishState> {
  // Formatted in SQL: `pg` reads a DATE back as a Date at *local* midnight, so
  // formatting it here would move the published date a day in any timezone
  // ahead of UTC.
  const [row] = await q<PublishState>(
    `SELECT to_char(pub_date, 'YYYY-MM-DD') pub_date, published_digest, event_starts_at, odds_as_at
       FROM articles WHERE id = $1`,
    [articleId],
  );
  return {
    pub_date: row?.pub_date ?? null,
    published_digest: row?.published_digest ?? null,
    event_starts_at: row?.event_starts_at ?? null,
    odds_as_at: row?.odds_as_at ?? null,
  };
}

/**
 * Why an event-bound piece may not go out at `now`, or null when it may. A
 * preview read after kick-off is advice about a game that is already being
 * played, so it is refused here however it reached the publish stage.
 */
export function kickOffRefusal(eventStartsAt: Date | null, now: Date): string | null {
  if (!eventStartsAt || now.getTime() < eventStartsAt.getTime()) return null;
  return `refusing to publish: the event this piece previews started at ${eventStartsAt.toISOString()}`;
}

/** The event columns of an event-bound post, as ISO 8601 UTC text. */
interface EventFields {
  event_starts_at: string;
  odds_as_at: string | null;
}

/**
 * What an event-bound piece writes to its post's event columns, or null for a
 * piece tied to no event. Those columns are written only when there is an
 * event: a platform that never publishes one (SleekDrops) has no such columns
 * on its posts table, and its statement stays what it always was.
 */
function eventFields(state: PublishState): EventFields | null {
  if (!state.event_starts_at) return null;
  return {
    event_starts_at: state.event_starts_at.toISOString(),
    odds_as_at: state.odds_as_at?.toISOString() ?? null,
  };
}

/** The columns a posts row is found by: each platform owns its own slugs. */
const POST_KEY = ['platform_id', 'slug'];

/** The (platform_id, slug) upsert for a posts row with these columns. */
function upsertPostSql(columns: string[]): string {
  const placeholders = columns.map((column, i) =>
    column === 'frontmatter_json' ? `$${i + 1}::jsonb` : `$${i + 1}`,
  );
  const updates = columns
    .filter((column) => !POST_KEY.includes(column))
    .map((column) => `${column} = excluded.${column}`);
  return `INSERT INTO posts (${columns.join(', ')}, created_at, updated_at)
     VALUES (${placeholders.join(', ')}, now(), now())
     ON CONFLICT (${POST_KEY.join(', ')}) DO UPDATE SET
       ${[...updates, 'updated_at = now()'].join(',\n       ')}`;
}

/**
 * The publish receipt, written the way every other stage writes to its
 * article: only while this run still holds the claim it started under. The
 * push to the site has already happened by the time these run, so a lost claim
 * is noted rather than thrown - the live post stands, and the article row now
 * belongs to whatever replaced this run.
 */
async function stamp(article: ArticleRow, fields: Record<string, unknown>): Promise<void> {
  if (await updateClaimed(article, fields)) return;
  log.warn('publish receipt dropped: the article moved on while the publish ran', {
    article_id: article.id,
    columns: Object.keys(fields),
  });
}

export async function runPublisher(
  article: ArticleRow,
  options: PublishOptions = {},
): Promise<PublishResult> {
  const slug = article.slug!;
  const frontmatter = article.frontmatter!;
  const body = article.draft_md!;
  const links = article.affiliate_links ?? [];

  // Resolved before anything is written: a platform whose database, site or
  // rebuild is not configured fails here, naming the variable, and nothing
  // falls back to another platform's.
  const platform = await loadPlatform(article.platform_id);
  const target = await resolveIsolatedPublishTarget(platform);

  const state = await publishState(article.id);
  const refusal = kickOffRefusal(state.event_starts_at, (options.now ?? (() => new Date()))());
  if (refusal) throw new Error(refusal);

  // The API refuses to queue a publish whose review is stale, but a publish
  // can already be queued when a retry regenerates the draft behind it. This
  // site's promise is that every review-branded piece was reviewed, so the
  // last word on that is here, where the push actually happens.
  if (await isReviewStale(article.id)) throw new Error(PUBLISHER_REVIEW_STALE_ERROR);

  // Before the claim check below, so that check also covers a content
  // database slow to answer here.
  await ensureContentSchema(platform.id, target);

  // Nothing below this line is an article write the claim guard can drop: it
  // pushes a post to the live site and asks GitHub to rebuild it. So the claim
  // is read directly, where the run can still stop for free. Publish is the
  // stage that hangs on an external service, which is exactly when an operator
  // reaches for cancel - and a cancelled article that is live on the site with
  // no published_at is the state that lever exists to prevent.
  const abandonIfTaken = async () => {
    if (!(await claimHeld(article))) throw new LeaseLostError();
  };
  await abandonIfTaken();

  const publishMode =
    options.publishMode ?? (await getSetting<string>(platform.id, 'publish_mode', 'approval'));
  // "draft" mode parks the row unpublished; anything else goes live.
  const postStatus = publishMode === 'draft' ? 'draft' : 'published';

  // Affiliate links first — fetch-content.mjs fails the site build if a
  // /go/ slug in a published body has no matching row.
  //
  // `affiliate_links` is one slug → destination map per platform, and a
  // product slug is deterministic, so two of its articles covering the same
  // product write the same row. Another platform's row of the same slug is
  // its own, and never touched here. Every link serves all of the platform's
  // editions, so none is written with an edition_id. A dossier-backed row
  // wins that collision: it may carry an ASIN verified against the live
  // marketplace, and a healed row is a search term rebuilt from one draft's
  // own words. So a healed row only ever fills a slug nothing has claimed yet
  // - it must not send the readers of an already-published article to a
  // search page instead of the product page they had.
  for (const link of links) {
    const onSlugTaken = link.healed
      ? 'DO NOTHING'
      : `DO UPDATE SET
           default_url = excluded.default_url,
           regions_json = excluded.regions_json,
           note = excluded.note,
           updated_at = now()`;
    await contentQuery(
      target,
      `INSERT INTO affiliate_links (platform_id, slug, default_url, regions_json, note, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, now(), now())
       ON CONFLICT (platform_id, slug) ${onSlugTaken}`,
      [
        platform.id,
        link.slug,
        link.default_url,
        link.regions_json ? JSON.stringify(link.regions_json) : null,
        link.note ?? null,
      ],
    );
  }

  // Stamped on the first pass and reused verbatim after it: a reader must not
  // see the publication date move because a stage was re-run.
  const pubDate =
    state.pub_date ??
    (typeof frontmatter.pubDate === 'string'
      ? frontmatter.pubDate
      : todayInSydney());

  // Asked again on the doorstep of the push itself: every affiliate write
  // above is a database round trip, and the cancel worth honouring is the one
  // that arrives while one of them is hanging.
  await abandonIfTaken();

  const event = eventFields(state);
  const post: Record<string, unknown> = {
    platform_id: platform.id,
    slug,
    edition_id: article.edition_id,
    status: postStatus,
    title: String(frontmatter.title ?? article.title),
    category: article.category,
    post_type: article.post_type,
    author: String(frontmatter.author ?? 'desk'),
    pub_date: pubDate,
    frontmatter_json: JSON.stringify(frontmatter),
    body_md: body,
    ...event,
  };
  await contentQuery(target, upsertPostSql(Object.keys(post)), Object.values(post));

  // One dispatch per published version. Re-entering publish with the same
  // content (a retry that reached here again, a republish after a no-op edit)
  // upserts the same row and must not queue another site rebuild.
  //
  // Deviation from the agreed contract, which pins the digest as stored "in
  // the same statement that stamps pub_date": stamping both at once would
  // record a version as delivered before the dispatch that delivers it, so a
  // dispatch that failed would never be retried - the rebuild would be lost
  // with nothing left to say it is owed. The date is stamped here, the digest
  // only after the dispatch has actually been asked for. Raised with the
  // contract owner on SLE-104 rather than settled here: no counterpart card
  // reads published_digest, so the pin can be amended without a re-pin of the
  // payload, but the amendment is theirs to make.
  const digest = publishedDigest(slug, postStatus, frontmatter, body, event);
  await stamp(article, { pub_date: pubDate });

  const dispatched = postStatus === 'published' && digest !== state.published_digest;
  if (dispatched) await dispatchContentUpdated(target);
  // Recorded only once the rebuild has actually been asked for, so a failed
  // dispatch is retried by the next pass rather than silently marked as
  // delivered.
  await stamp(article, { published_digest: digest });

  return { slug, postStatus, dispatched };
}
