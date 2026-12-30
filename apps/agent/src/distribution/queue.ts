// The distribution queue: enqueue on publish, claim on a poll, and the retry
// policy in between.
//
// The problem this exists to solve is that publishing is not a single event.
// `runPublisher` is re-entered by POST /api/articles/:id/republish, by a
// retry-from-stage and by the editorial feedback loop, so an inline social
// post would fire again for the same slug every time. Here, publishing writes
// a row, the row is unique on (slug, channel_connection_id), and every later
// pass is an ON CONFLICT DO NOTHING - however many times the stage runs, a
// channel gets one item.
//
// Nothing here crosses platforms. An article is only ever paired with its own
// platform's channels - and checked again when an item is claimed - and an
// item is only claimed while its platform's `distribution_enabled` gate is on. A
// platform with no gate row is off: distribution is something a platform is
// switched on for, never something it inherits.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getSetting, q } from '../db/pool.js';
import { createLogger } from '../lib/log.js';
import { siteTargetFor, type ResolvedPublishTarget } from '../platform/publishTarget.js';
import { pageShareImage, sharesOwnImage } from '../platform/shareImages.js';
import { activeConnections } from './channels.js';
import { channelSpec } from './render/channels.js';
import { nextPostingSlot, type PostingWindow } from './schedule.js';
import { socialPostingFor, socialPostingSkip, type SocialPostingSkip } from './socialPosting.js';
import { loadPlatform } from '../platform/registry.js';
import {
  isLinkPlacement,
  toDistributionItem,
  type DistributableArticle,
  type DistributionItem,
  type DistributionQueueRow,
  type DistributionStatus,
  type HeroImageSource,
  type HoldReason,
  type InsightSnapshot,
  type LinkPlacement,
  type RenderedPayload,
} from './types.js';

const log = createLogger('distribution');

/** How many times an item may be handed to a provider before it is failed. */
export const MAX_POST_ATTEMPTS = 5;

/** First retry delay. Doubles per spent attempt, up to RETRY_CAP_SECONDS. */
export const RETRY_BASE_SECONDS = 60;
export const RETRY_CAP_SECONDS = 3_600;

/**
 * How long a claim may sit in 'posting' before another worker may take it
 * back. Comfortably longer than any single provider call, so a slow network
 * is not mistaken for a dead worker.
 */
export const POSTING_LEASE_SECONDS = 300;

/**
 * Exponential backoff, in seconds, after `attempts` failed attempts.
 * Deterministic and pure so the policy is a unit test rather than a wait.
 */
export function retryDelaySeconds(attempts: number): number {
  const spent = Math.max(1, Math.floor(attempts));
  const delay = RETRY_BASE_SECONDS * 2 ** (spent - 1);
  return Math.min(delay, RETRY_CAP_SECONDS);
}

/** Whether another attempt is owed, or the item is out of them. */
export function retriesExhausted(attempts: number): boolean {
  return attempts >= MAX_POST_ATTEMPTS;
}

/** The site an article URL is built on: the platform's own publish target. */
export type SiteTarget = Pick<ResolvedPublishTarget, 'siteUrl'> & { edition?: string };

/**
 * The canonical, untagged article URL on `target`'s site.
 * Mirrors apps/admin/src/platform.ts (siteArticleUrl), pinned by the same
 * examples in queue.test.ts and platform.test.ts.
 */
export function articleUrl(target: SiteTarget, slug: string): string {
  return `${target.siteUrl}/${target.edition ?? 'blog'}/${slug}`;
}

/** The settings key of a platform's distribution gate. A missing row means off. */
export const DISTRIBUTION_GATE_SETTING = 'distribution_enabled';

/** What the gate may be saved as: only a boolean true opens it. */
export const distributionGateSchema = z.boolean();

/** Whether `platformId` may distribute at all. Off unless its gate row says true. */
export async function distributionEnabled(platformId: string): Promise<boolean> {
  return (await getSetting<unknown>(platformId, DISTRIBUTION_GATE_SETTING, false)) === true;
}

/** The same gate, as a SQL condition on a row whose platform is `platformColumn`. */
export function gateOpenSql(platformColumn: string): string {
  return `EXISTS (SELECT 1 FROM settings gate
                   WHERE gate.platform_id = ${platformColumn}
                     AND gate.key = '${DISTRIBUTION_GATE_SETTING}'
                     AND gate.value = 'true'::jsonb)`;
}

/**
 * The destination as it is posted: UTM-tagged per provider and per placement.
 *
 * The tagging is what lets first-party analytics corroborate the provider's
 * own click count, which matters because the failure mode a network's API
 * cannot report is a comment link that rendered as unclickable plain text -
 * the comment posts fine and returns an id, and the only symptom is referrals
 * that never arrive.
 */
export function taggedUrl(
  target: SiteTarget,
  slug: string,
  provider: string,
  placement: LinkPlacement,
): string {
  const url = new URL(articleUrl(target, slug));
  url.searchParams.set('utm_source', provider);
  url.searchParams.set('utm_medium', 'social');
  url.searchParams.set('utm_campaign', 'distribution');
  url.searchParams.set('utm_content', placement);
  return url.toString();
}

/**
 * What a network's own page must be serving before we point an audience at
 * it. The og:title the site renders carries the site name; the gate compares
 * on the article's own title, which is the part a rebuild changes. The
 * og:image is the hero, except on a site whose post pages share a picture of
 * their own (platform/shareImages.ts), where it is that picture's address.
 */
export function expectedOpenGraph(
  article: DistributableArticle,
  target: SiteTarget,
): {
  ogTitle: string;
  ogImage: string | null;
} {
  const frontmatter = article.frontmatter ?? {};
  const title = typeof frontmatter.title === 'string' ? frontmatter.title : article.title;
  if (sharesOwnImage(article.platform_id)) {
    return { ogTitle: title, ogImage: article.slug ? pageShareImage(article.platform_id, target, article.slug) : null };
  }
  const heroImage = typeof frontmatter.heroImage === 'string' ? frontmatter.heroImage : null;
  return { ogTitle: title, ogImage: heroImage };
}

/**
 * The article a queued item points at, as it stands now, in the shape the
 * renderer and the readiness gate read. Only an article on the item's channel's
 * own platform counts, the pairing `claimNextItem` requires. Null for an item
 * with no article, or one whose article has since been deleted.
 */
export async function distributableArticle(
  item: Pick<DistributionItem, 'articleId' | 'channelConnectionId'>,
): Promise<DistributableArticle | null> {
  if (!item.articleId) return null;
  const [row] = await q<DistributableArticle>(
    `SELECT article.id, article.platform_id, article.slug, article.title, article.frontmatter,
            article.hero_image_url, article.hero_image_source, article.keyword_plan
       FROM articles article
       JOIN channel_connections channel ON channel.platform_id = article.platform_id
      WHERE article.id = $1 AND channel.id = $2`,
    [item.articleId, item.channelConnectionId],
  );
  return row ?? null;
}

/**
 * The hero, and whether this account may upload it.
 *
 * Only an image we generated may be uploaded natively: a native upload grants
 * the network a sublicensable licence in the file, and that is not ours to
 * grant in a photograph the image agent found on someone else's site. A
 * 'found' or 'operator' hero therefore arrives as a provenance with no URL,
 * and it is the provider's ladder - render a social card, or fall back to a
 * placement that earns the link preview - that decides what to do about it.
 */
function uploadableImage(article: DistributableArticle): {
  imageUrl: string | null;
  imageSource: HeroImageSource | null;
} {
  const frontmatter = article.frontmatter ?? {};
  const heroImage = typeof frontmatter.heroImage === 'string' ? frontmatter.heroImage : null;
  const imageSource = article.hero_image_source;
  return {
    imageUrl: imageSource === 'generated' ? heroImage : null,
    imageSource: heroImage ? imageSource : null,
  };
}

/**
 * The baseline post for an article, network-agnostic: the headline, the dek
 * and the destination. A provider's own renderer composes the caption it
 * actually needs (the link cue, the affiliate disclosure, the house blocks)
 * and writes it back onto the row; this is what an adapter that does none of
 * that would still be able to post.
 */
export function renderPayload(
  article: DistributableArticle,
  target: SiteTarget,
  provider: string,
  placement: LinkPlacement,
): RenderedPayload {
  const slug = article.slug!;
  const frontmatter = article.frontmatter ?? {};
  const title = typeof frontmatter.title === 'string' ? frontmatter.title : article.title;
  const dek = typeof frontmatter.dek === 'string' ? frontmatter.dek : '';
  const url = taggedUrl(target, slug, provider, placement);
  const caption = [title, dek, placement === 'in_body' ? url : '']
    .filter((line) => line !== '')
    .join('\n\n');
  return {
    caption,
    url,
    placement,
    commentText: channelSpec(provider).supportsFirstComment ? url : null,
    ...uploadableImage(article),
    expected: expectedOpenGraph(article, target),
  };
}

/**
 * Keep what the per-channel renderer produced, so every later attempt at this
 * item posts the words an operator already saw rather than a fresh roll of the
 * copy call and a second image bought to go with it.
 *
 * The placement column moves with the payload because the renderer is allowed
 * to resolve one: an item queued for a first comment whose card could not be
 * rendered is posted in the body, and the column is what the panel and the
 * worker's log read.
 */
export async function storeRenderedPayload(id: string, payload: RenderedPayload): Promise<void> {
  await q(
    `UPDATE distribution_queue
     SET payload = $2::jsonb, placement = $3, updated_at = now()
     WHERE id = $1`,
    [id, JSON.stringify(payload), payload.placement],
  );
}

/**
 * The settings key holding one network's default placement:
 * `facebook` → `facebook_link_placement`.
 */
export function placementSettingKey(provider: string): string {
  return `${provider}_link_placement`;
}

/** The network-agnostic default, read when a network has no setting of its own. */
export const DEFAULT_PLACEMENT_SETTING = 'distribution_link_placement';

/**
 * The placement a new item for one of `platformId`'s `provider` channels is
 * queued with, and which of that platform's settings said so. The network's
 * own setting wins, because the body-link budget that makes the choice matter
 * is a per-network rule; the platform's network-agnostic default covers a
 * network nobody has configured yet, and 'first_comment' - which never depends
 * on a budget - covers a value no provider implements.
 */
export async function configuredPlacement(
  platformId: string,
  provider: string,
): Promise<{ placement: LinkPlacement; setting: string }> {
  const key = placementSettingKey(provider);
  const own = await getSetting<unknown>(platformId, key, null);
  if (isLinkPlacement(own)) return { placement: own, setting: key };
  const fallback = await getSetting<unknown>(
    platformId,
    DEFAULT_PLACEMENT_SETTING,
    'first_comment',
  );
  return {
    placement: isLinkPlacement(fallback) ? fallback : 'first_comment',
    setting: DEFAULT_PLACEMENT_SETTING,
  };
}

/** Why a publish pass queued nothing. */
export const ENQUEUE_SKIPS = ['draft', 'no-slug', 'no-channels', 'disabled', 'filtered'] as const;

export type EnqueueSkip = (typeof ENQUEUE_SKIPS)[number];

export function isEnqueueSkip(value: unknown): value is EnqueueSkip {
  return typeof value === 'string' && (ENQUEUE_SKIPS as readonly string[]).includes(value);
}

interface EnqueueCounts {
  created: number;
  alreadyQueued: number;
}

/**
 * What one publish pass did to the queue. `skipped` says why nothing was
 * queued, when nothing was; a 'filtered' skip names the choice the site's
 * social posting setup left unselected.
 */
export type EnqueueOutcome = EnqueueCounts &
  ({ skipped: Exclude<EnqueueSkip, 'filtered'> | null } | { skipped: 'filtered'; filter: SocialPostingSkip });

export interface EnqueueOptions {
  /**
   * What the publisher actually pushed. A draft is not on the site, so there
   * is nothing for a reader to be sent to - the same guard
   * `dispatchContentUpdated` is behind, read off the same value.
   */
  postStatus: 'published' | 'draft';
}

/** The clock a queued item's slot is read against, for a test that fixes it. */
export interface EnqueueDeps {
  now?: () => Date;
}

/**
 * The platform the article's own row belongs to, and the post type and
 * category its site's setup filters on. Read rather than trusted off the object
 * passed in, which a caller builds: the channels an article is paired with are
 * chosen by this, so it has to be the database's answer.
 */
async function articleRow(
  article: DistributableArticle,
): Promise<{ platform_id: string; post_type: string; category: string }> {
  const [row] = await q<{ platform_id: string; post_type: string; category: string }>(
    'SELECT platform_id, post_type, category FROM articles WHERE id = $1',
    [article.id],
  );
  if (!row) throw new Error(`article ${article.id} does not exist, so it has no platform to distribute for`);
  if (row.platform_id !== article.platform_id) {
    throw new Error(
      `article ${article.id} belongs to ${row.platform_id}, not ${article.platform_id} - refusing to distribute it`,
    );
  }
  return row;
}

/** How far back a channel's posts still count against its gap and its local day. */
export const SCHEDULE_LOOKBACK_HOURS = 48;

/**
 * The moments that already hold a channel's time: what it posted lately, and,
 * with `queued`, what is waiting or going out on it. `exceptItemId` leaves out
 * the item being scheduled.
 */
export async function channelPostTimes(
  channelConnectionId: string,
  options: { queued: boolean; exceptItemId?: string },
): Promise<Date[]> {
  const rows = await q<{ at: Date }>(
    `SELECT CASE status WHEN 'posted' THEN posted_at
                        WHEN 'posting' THEN COALESCE(claimed_at, scheduled_at)
                        ELSE scheduled_at END AS at
       FROM distribution_queue
      WHERE channel_connection_id = $1
        AND id IS DISTINCT FROM $2::uuid
        AND ((status = 'posted' AND posted_at > now() - make_interval(hours => $3))
             OR status = 'posting'
             OR ($4 AND status = 'pending'))`,
    [channelConnectionId, options.exceptItemId ?? null, SCHEDULE_LOOKBACK_HOURS, options.queued],
  );
  return rows.map((row) => row.at);
}

/** When a new item on this channel is due: the next slot its site's posting window leaves free. */
async function queuedSlot(window: PostingWindow, channelConnectionId: string, deps: EnqueueDeps): Promise<Date> {
  return nextPostingSlot(window, await channelPostTimes(channelConnectionId, { queued: true }), deps);
}

/**
 * Queue one item per connected channel of the article's own platform.
 *
 * Idempotent by the unique index, not by a read-then-write: two publish passes
 * racing each other both run the INSERT and exactly one of them creates a row.
 */
export async function enqueuePublishedArticle(
  article: DistributableArticle,
  options: EnqueueOptions,
  deps: EnqueueDeps = {},
): Promise<EnqueueOutcome> {
  const none = { created: 0, alreadyQueued: 0 } as const;
  if (options.postStatus !== 'published') return { ...none, skipped: 'draft' };
  if (!article.slug) return { ...none, skipped: 'no-slug' };
  const row = await articleRow(article);
  const platformId = row.platform_id;
  if (!(await distributionEnabled(platformId))) return { ...none, skipped: 'disabled' };

  const setting = await socialPostingFor(await loadPlatform(platformId));
  const filter = socialPostingSkip(setting, row);
  if (filter) {
    const outcome: EnqueueOutcome = { ...none, skipped: 'filtered', filter };
    log.info('not queued for distribution', {
      platform_id: platformId,
      article_id: article.id,
      slug: article.slug,
      reason: describeEnqueue(outcome),
    });
    return outcome;
  }

  const connections = await activeConnections(platformId);
  if (connections.length === 0) return { ...none, skipped: 'no-channels' };

  const target = await siteTargetFor(platformId, article.slug);
  const providers = [...new Set(connections.map((connection) => connection.provider))];
  const placements = new Map(
    await Promise.all(
      providers.map(
        async (provider) =>
          [provider, (await configuredPlacement(platformId, provider)).placement] as const,
      ),
    ),
  );

  let created = 0;
  let disconnected = 0;
  for (const connection of connections) {
    const placement = placements.get(connection.provider)!;
    const payload = renderPayload(article, target, connection.provider, placement);
    const scheduledAt = await queuedSlot(setting, connection.id, deps);
    let rows: Array<{ id: string }>;
    try {
      rows = await q<{ id: string }>(
        `INSERT INTO distribution_queue
           (article_id, slug, channel_connection_id, provider, payload, placement, scheduled_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
         ON CONFLICT (slug, channel_connection_id) DO NOTHING
         RETURNING id`,
        [
          article.id,
          article.slug,
          connection.id,
          connection.provider,
          JSON.stringify(payload),
          placement,
          scheduledAt,
        ],
      );
    } catch (err) {
      // 23503: the channel was disconnected between the read above and this
      // insert. The post is already live on the site, so losing a channel
      // nobody is connected to any more must not fail the publish stage - the
      // remaining channels still get their item.
      if ((err as { code?: string } | null)?.code !== '23503') throw err;
      disconnected += 1;
      log.warn('channel disconnected mid-publish; nothing queued for it', {
        article_id: article.id,
        slug: article.slug,
        channel_connection_id: connection.id,
      });
      continue;
    }
    if (rows.length === 0) continue;
    created += 1;
    log.info('queued for distribution', {
      platform_id: platformId,
      article_id: article.id,
      slug: article.slug,
      provider: connection.provider,
      channel_connection_id: connection.id,
      placement,
      queue_item_id: rows[0].id,
      scheduled_at: scheduledAt.toISOString(),
    });
  }
  return {
    created,
    alreadyQueued: connections.length - created - disconnected,
    skipped: null,
  };
}

/** A one-line summary of an enqueue, for the publish stage's session row. */
export function describeEnqueue(outcome: EnqueueOutcome): string {
  switch (outcome.skipped) {
    case 'draft':
      return 'not distributed (draft)';
    case 'no-slug':
      return 'not distributed (no slug)';
    case 'no-channels':
      return 'no channels connected';
    case 'disabled':
      return 'distribution disabled';
    case 'filtered':
      return outcome.filter.field === 'category'
        ? `not distributed (category ${outcome.filter.value} not selected)`
        : `not distributed (post type ${outcome.filter.value} not selected)`;
    case null:
      break;
    default: {
      const unhandled: never = outcome;
      throw new Error(`no description for enqueue outcome ${JSON.stringify(unhandled)}`);
    }
  }
  const already =
    outcome.alreadyQueued > 0 ? `, ${outcome.alreadyQueued} already queued` : '';
  return `queued for ${outcome.created} channel(s)${already}`;
}

/**
 * Take the next due item for a provider we actually have an adapter for, on a
 * connection that can still post, of a platform whose gate is on. An item whose
 * article is another platform's than its channel's is never taken: nothing
 * should be able to write one, and if something did it stays put rather than
 * post one brand's piece to the other's audience.
 *
 * `attempts` is untouched: it counts provider calls, and an item claimed while
 * the site is still rebuilding has not made one. It is spent by
 * `startPostAttempt`, immediately before the call itself.
 */
export async function claimNextItem(providers: string[]): Promise<DistributionItem | null> {
  if (providers.length === 0) return null;
  const rows = await q<DistributionQueueRow>(
    `UPDATE distribution_queue d
     SET status = 'posting', claimed_by = $2, claimed_at = now(), updated_at = now()
     WHERE d.id = (
       SELECT item.id FROM distribution_queue item
       JOIN channel_connections channel ON channel.id = item.channel_connection_id
       WHERE item.status = 'pending'
         AND item.scheduled_at <= now()
         AND item.provider = ANY($1)
         AND channel.status = 'active'
         AND (channel.expires_at IS NULL OR channel.expires_at > now())
         AND ${gateOpenSql('channel.platform_id')}
         AND (item.article_id IS NULL OR EXISTS (
               SELECT 1 FROM articles article
                WHERE article.id = item.article_id AND article.platform_id = channel.platform_id))
       ORDER BY item.scheduled_at ASC
       LIMIT 1
       FOR UPDATE OF item SKIP LOCKED
     )
     RETURNING *`,
    [providers, `distribution-${randomUUID().slice(0, 8)}`],
  );
  return rows[0] ? toDistributionItem(rows[0]) : null;
}

/**
 * Mark that this item has now been checked against the live page at least
 * once, and return when that clock started. The readiness window runs from
 * here rather than from `created_at` so an item queued while the worker was
 * down still gets the full rebuild wait when the worker comes back.
 */
export async function startReadinessClock(id: string): Promise<string> {
  const [row] = await q<{ readiness_started_at: string }>(
    `UPDATE distribution_queue
     SET readiness_started_at = COALESCE(readiness_started_at, now()), updated_at = now()
     WHERE id = $1
     RETURNING readiness_started_at`,
    [id],
  );
  return row.readiness_started_at;
}

/**
 * Put a claimed item back for the next slot its site's posting window leaves
 * free. Not a retry: no attempt is spent or handed back, nothing failed, and
 * the last error an operator reads is left as it was. The readiness clock
 * starts again at the slot, so an item that was waiting for the site when its
 * hours closed still gets the full rebuild wait.
 */
export async function rescheduleItem(id: string, at: Date): Promise<void> {
  await q(
    `UPDATE distribution_queue
     SET status = 'pending', scheduled_at = $2, claimed_by = NULL, claimed_at = NULL,
         readiness_started_at = NULL, updated_at = now()
     WHERE id = $1`,
    [id, at],
  );
}

/** Put a claimed item back in the queue, due again at `delaySeconds`. */
export async function releaseItem(
  id: string,
  delaySeconds: number,
  lastError: string | null,
): Promise<void> {
  await q(
    `UPDATE distribution_queue
     SET status = 'pending', scheduled_at = now() + make_interval(secs => $2),
         last_error = $3, claimed_by = NULL, claimed_at = NULL, updated_at = now()
     WHERE id = $1`,
    [id, delaySeconds, lastError],
  );
}

/**
 * Put a claimed item back for a wait - the Claude usage hold, or a network
 * allowance that has run out - due again when it ends, and hand back the
 * attempt startPostAttempt spent on it: nothing was posted, and nothing about
 * the item failed. With `refund` false no attempt had been spent.
 */
export async function releaseItemForHold(
  id: string,
  delaySeconds: number,
  message: string,
  refund: boolean,
): Promise<void> {
  await q(
    `UPDATE distribution_queue
     SET status = 'pending', scheduled_at = now() + make_interval(secs => $2),
         last_error = $3, attempts = GREATEST(attempts - $4, 0),
         claimed_by = NULL, claimed_at = NULL, updated_at = now()
     WHERE id = $1`,
    [id, delaySeconds, message, refund ? 1 : 0],
  );
}

/**
 * Spend one attempt, immediately before the provider call it pays for.
 *
 * The readiness clock is cleared with it, so the rebuild window is per post
 * round rather than per item: a page that was live when this attempt started
 * and is answering 502 by the time the backoff expires is a fresh wait, not
 * the original one running out. Without this, a retry hours later would be
 * failed as "the gate never opened" the moment it found the site unwell.
 */
export async function startPostAttempt(id: string): Promise<number> {
  const [row] = await q<{ attempts: number }>(
    `UPDATE distribution_queue
     SET attempts = attempts + 1, readiness_started_at = NULL, updated_at = now()
     WHERE id = $1 RETURNING attempts`,
    [id],
  );
  return row.attempts;
}

export async function markPosted(
  id: string,
  remotePostId: string,
  note?: string,
  remoteUrl?: string,
): Promise<void> {
  await q(
    `UPDATE distribution_queue
     SET status = 'posted', remote_post_id = $2, remote_url = $4, posted_at = now(), last_error = $3,
         claimed_by = NULL, claimed_at = NULL, updated_at = now()
     WHERE id = $1`,
    [id, remotePostId, note ?? null, remoteUrl ?? null],
  );
}

/**
 * Park an item a provider's ladder cannot post as it stands.
 *
 * Not a failure: nothing is broken that time or an operator will not fix - a
 * link budget that refills next month, a hero image dropped in the panel - so
 * the row keeps its remote-post-free state and waits in the panel instead of
 * spending its remaining attempts proving the same thing. The attempt this
 * pass already spent stays spent; a held item is moved by a person, not by a
 * backoff.
 */
export async function holdItem(
  id: string,
  reason: string,
  holdReason: HoldReason | null = null,
): Promise<void> {
  await q(
    `UPDATE distribution_queue
     SET status = 'held', last_error = $2, hold_reason = $3, claimed_by = NULL, claimed_at = NULL,
         updated_at = now()
     WHERE id = $1`,
    [id, reason, holdReason === 'site_not_ready' ? null : holdReason],
  );
}

/** Terminal. Nothing re-queues an item from here except an operator. */
export async function markFailed(id: string, error: string): Promise<void> {
  await q(
    `UPDATE distribution_queue
     SET status = 'failed', last_error = $2, claimed_by = NULL, claimed_at = NULL,
         updated_at = now()
     WHERE id = $1`,
    [id, error],
  );
}

/**
 * Return items stranded in 'posting' by a worker that died mid-claim.
 *
 * Only an item with no `remote_post_id` is taken back, and its attempt is
 * already spent (`startPostAttempt` runs before the call), so recovery cannot
 * double-count. A post that landed on the network after the worker died but
 * before it could record the id would be sent twice - which is why the attempt
 * is spent first and the lease is long: the item runs out of attempts rather
 * than looping, and a duplicate needs both a lost worker and a call that
 * succeeded in the gap.
 */
export async function recoverStrandedItems(): Promise<number> {
  const rows = await q<{ id: string }>(
    `UPDATE distribution_queue
     SET status = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'pending' END,
         scheduled_at = now() + make_interval(secs => $3),
         last_error = 'worker stopped mid-post; the attempt was already spent',
         claimed_by = NULL, claimed_at = NULL, updated_at = now()
     WHERE status = 'posting'
       AND remote_post_id IS NULL
       AND claimed_at < now() - make_interval(secs => $1)
     RETURNING id`,
    [POSTING_LEASE_SECONDS, MAX_POST_ATTEMPTS, RETRY_BASE_SECONDS],
  );
  if (rows.length > 0) log.warn('recovered stranded distribution items', { items: rows.length });
  return rows.length;
}

export async function getItem(id: string): Promise<DistributionItem | null> {
  const [row] = await q<DistributionQueueRow>('SELECT * FROM distribution_queue WHERE id = $1', [
    id,
  ]);
  return row ? toDistributionItem(row) : null;
}

/** The queue for one article, newest first. */
export async function itemsForArticle(articleId: string): Promise<DistributionItem[]> {
  const rows = await q<DistributionQueueRow>(
    'SELECT * FROM distribution_queue WHERE article_id = $1 ORDER BY created_at DESC',
    [articleId],
  );
  return rows.map(toDistributionItem);
}

/**
 * How many of `platformId`'s items sit in each state - the panel's headline
 * figures. Every state is present even at zero, so the panel renders a stable
 * set of tiles instead of one that appears when the first item fails.
 */
export async function queueCounts(platformId: string): Promise<Record<DistributionStatus, number>> {
  const counts: Record<DistributionStatus, number> = {
    pending: 0,
    posting: 0,
    posted: 0,
    failed: 0,
    held: 0,
  };
  const rows = await q<{ status: DistributionStatus; n: string }>(
    `SELECT item.status, count(*) n
       FROM distribution_queue item
       JOIN channel_connections channel ON channel.id = item.channel_connection_id
      WHERE channel.platform_id = $1
      GROUP BY item.status`,
    [platformId],
  );
  for (const row of rows) counts[row.status] = Number(row.n);
  return counts;
}

/** `platformId`'s most recently changed items. */
export async function recentItems(platformId: string, limit = 50): Promise<DistributionItem[]> {
  const rows = await q<DistributionQueueRow>(
    `SELECT item.*
       FROM distribution_queue item
       JOIN channel_connections channel ON channel.id = item.channel_connection_id
      WHERE channel.platform_id = $1
      ORDER BY item.updated_at DESC LIMIT $2`,
    [platformId, limit],
  );
  return rows.map(toDistributionItem);
}

/** Record one aggregate insights reading against a posted item. */
export async function recordMetrics(
  queueItemId: string,
  metrics: Omit<InsightSnapshot, 'fetchedAt'>,
): Promise<void> {
  await q(
    `INSERT INTO distribution_metrics
       (queue_item_id, impressions, clicks, reactions, reach, likes, comments, saves, shares)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      queueItemId,
      metrics.impressions,
      metrics.clicks,
      metrics.reactions,
      metrics.reach ?? null,
      metrics.likes ?? null,
      metrics.comments ?? null,
      metrics.saves ?? null,
      metrics.shares ?? null,
    ],
  );
}
