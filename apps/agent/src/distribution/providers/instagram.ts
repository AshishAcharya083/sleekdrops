// The Instagram adapter: posts to an Instagram professional account linked to
// a Facebook Page, through the same Meta Graph client and the same Page token
// the Page's own channel uses.
//
// Four things shape it, none of them visible in the interface it implements.
//
//   * Instagram has no text-only post and no clickable link in a caption. So
//     the renderer composes a JPEG photo and a link-in-bio caption for it
//     (distribution/render), and an item with no image we may upload is held
//     for an operator rather than posted as something it cannot be.
//   * Publishing is two writes: a media container is created from the image's
//     public URL and the caption, Instagram fetches and processes the image,
//     and only a container that reached FINISHED may be published. The wait is
//     a bounded number of polls, well inside one posting lease.
//   * An account may publish a limited number of posts through the API in any
//     24 hours. The allowance is read before anything is created, and an
//     account at its limit waits for it without spending an attempt.
//   * A media id is not an address. The permalink is read once the post is
//     live and kept on the row; nothing after the publish call may throw,
//     because a retry would put the same article on the account twice.
import { createLogger } from '../../lib/log.js';
import { HOUR_MS, SECOND_MS } from '../../lib/timeUnits.js';
import { findConnection, getConnection, redactToken, setConnectionStatus } from '../channels.js';
import {
  PermanentProviderError,
  ProviderHoldError,
  ProviderWaitError,
  type AuthenticateParams,
  type AuthTokenDetails,
  type ChannelConnectionRow,
  type ChannelStatus,
  type InsightSnapshot,
  type PostReceipt,
  type ProviderInsightsContext,
  type ProviderPostContext,
  type RenderedPayload,
  type SocialProvider,
} from '../types.js';
import {
  graph,
  GraphCallError,
  inspectToken,
  isPermissionRefusal,
  isTokenRejection,
  type GraphCall,
} from './metaGraph.js';
import { databaseRenderer, type PayloadRenderer } from './payloadRenderer.js';

const log = createLogger('distribution');

/** The `provider` value this adapter's connections and queue items carry. */
export const INSTAGRAM_PROVIDER = 'instagram';

const SERVICE = 'Instagram';

/** The permissions every call below needs, named wherever one is refused. */
export const INSTAGRAM_REQUIRED_SCOPES = 'instagram_basic, instagram_content_publish and instagram_manage_insights';

/** How many times a new media container's status is read before the attempt gives up, and how far apart. */
export const CONTAINER_STATUS_POLLS = 10;
export const CONTAINER_POLL_INTERVAL_MS = 3_000;

/**
 * Aggregate counters, and deliberately only those: no commenter identities, no
 * comment text, no audience breakdowns. `saved` is Instagram's name for saves.
 */
const INSIGHT_METRICS = ['reach', 'likes', 'comments', 'saved', 'shares'] as const;

/** What the panel and the worker are told when an item has no image Instagram may take. */
export const NO_INSTAGRAM_IMAGE_MESSAGE =
  'there is no image we may upload for this post, and Instagram has no text-only post - held rather than posted ' +
  'without one. Add a hero image to the article in the panel, then release it.';

/**
 * How long an account at its publishing limit waits before its allowance is
 * read again. The limit is a rolling 24 hours, so a slot frees whenever the
 * oldest post in the window ages out - Instagram does not say when.
 */
export const PUBLISHING_LIMIT_RETRY_SECONDS = HOUR_MS / SECOND_MS;

/**
 * The account has published as many posts through the API as Instagram allows
 * in 24 hours. Nothing is wrong and nothing was created: the item waits for
 * the allowance without spending an attempt.
 */
export class InstagramPublishingLimitError extends ProviderWaitError {
  constructor(used: number, total: number) {
    super(
      `the Instagram account has published ${used} of the ${total} posts Instagram allows through the API in 24 hours; ` +
        'waiting for its allowance and checking again in an hour',
      PUBLISHING_LIMIT_RETRY_SECONDS,
    );
    this.name = 'InstagramPublishingLimitError';
  }
}

/**
 * The media container did not reach FINISHED within the polls this attempt may
 * spend. Nothing was published, so the next attempt starts over.
 */
export class InstagramContainerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstagramContainerError';
  }
}

/** Just the connection fields the failure mapping needs. */
interface ConnectionRef {
  id: string;
  status: ChannelStatus;
}

function connectionOf(row: ChannelConnectionRow | null): ConnectionRef | null {
  return row ? { id: row.id, status: row.status } : null;
}

function instagramCall(call: Omit<GraphCall, 'service'>, rt: Runtime): <T>() => Promise<T> {
  return <T>() => graph<T>({ ...call, service: SERVICE }, rt);
}

/**
 * The error the worker gets: actionable, never carrying the token, and
 * permanent only where repeating the call cannot change the answer. A rejected
 * token also takes the channel out of the rotation, as a Facebook Page's does,
 * and the way back is the same sign-in that connected it.
 */
async function providerFailure(err: unknown, connection: ConnectionRef | null, token: string): Promise<Error> {
  if (!(err instanceof GraphCallError)) return err instanceof Error ? err : new Error(String(err));
  const detail = redactToken(err.detail, token);
  if (isTokenRejection(err)) {
    if (connection?.status === 'active') await setConnectionStatus(connection.id, 'needs_reauth');
    return new PermanentProviderError(
      `Instagram rejected the access token (${detail}). Continue with Facebook in Channels to reconnect this ` +
        'account, then retry its failed items.',
    );
  }
  if (isPermissionRefusal(err)) {
    return new PermanentProviderError(
      `Instagram refused the call because the token is not scoped for it (${detail}). Continue with Facebook in ` +
        `Channels and allow ${INSTAGRAM_REQUIRED_SCOPES}.`,
    );
  }
  return new Error(redactToken(err.message, token));
}

// ── Posting ─────────────────────────────────────────────────────────────────

interface PublishingLimit {
  data?: Array<{ quota_usage?: number; config?: { quota_total?: number } }>;
}

/** Refuse to start a post the account has no allowance left for. */
async function checkPublishingLimit(ctx: ProviderPostContext, rt: Runtime): Promise<void> {
  const body = await instagramCall(
    {
      path: `${ctx.externalAccountId}/content_publishing_limit`,
      token: ctx.accessToken,
      params: { fields: 'quota_usage,config' },
    },
    rt,
  )<PublishingLimit>();
  const reading = body.data?.[0];
  const used = reading?.quota_usage;
  const total = reading?.config?.quota_total;
  if (typeof used === 'number' && typeof total === 'number' && used >= total) {
    throw new InstagramPublishingLimitError(used, total);
  }
}

/** Wait for Instagram to finish fetching and processing the container's image. */
async function waitForContainer(containerId: string, ctx: ProviderPostContext, rt: Runtime): Promise<void> {
  let status = 'unknown';
  for (let poll = 1; poll <= CONTAINER_STATUS_POLLS; poll++) {
    const body = await instagramCall(
      { path: containerId, token: ctx.accessToken, params: { fields: 'status_code' } },
      rt,
    )<{ status_code?: string }>();
    status = body.status_code ?? 'unknown';
    if (status === 'FINISHED') return;
    if (status === 'ERROR' || status === 'EXPIRED') {
      throw new InstagramContainerError(
        `Instagram could not prepare the photo for posting (container status ${status}); nothing was published`,
      );
    }
    if (poll < CONTAINER_STATUS_POLLS) await rt.sleep(CONTAINER_POLL_INTERVAL_MS);
  }
  throw new InstagramContainerError(
    `Instagram had not finished preparing the photo after ${CONTAINER_STATUS_POLLS} checks ` +
      `(last status ${status}); nothing was published`,
  );
}

/**
 * The payload to post, re-composed once when an earlier attempt found no image:
 * the release an operator makes after adding a hero has to see that hero, not
 * the empty image the stored payload kept.
 */
async function postablePayload(ctx: ProviderPostContext, rt: Runtime): Promise<RenderedPayload> {
  const { item } = ctx;
  const composedEarlier = Boolean(item.payload?.renderedAt);
  let payload = await rt.renderer.forItem(item);
  if (!payload.imageUrl && composedEarlier) payload = (await rt.renderer.forPlacement(item, 'in_body')) ?? payload;
  if (!payload.renderedAt) {
    throw new PermanentProviderError(
      'the article behind this item has been deleted, so there is no Instagram photo or caption to post',
    );
  }
  if (!payload.imageUrl) throw new ProviderHoldError(NO_INSTAGRAM_IMAGE_MESSAGE, 'no_safe_image');
  return payload;
}

/** The post's permalink, or nothing: the post is live by now and this read must not fail it. */
async function permalink(mediaId: string, ctx: ProviderPostContext, rt: Runtime): Promise<string | undefined> {
  try {
    const body = await instagramCall(
      { path: mediaId, token: ctx.accessToken, params: { fields: 'permalink' } },
      rt,
    )<{ permalink?: string }>();
    return typeof body.permalink === 'string' && body.permalink.startsWith('https://') ? body.permalink : undefined;
  } catch (err) {
    log.warn('instagram permalink could not be read; the post is live', {
      queue_item_id: ctx.item.id,
      remote_post_id: mediaId,
      reason: redactToken(err instanceof GraphCallError ? err.detail : String(err), ctx.accessToken),
    });
    return undefined;
  }
}

async function post(ctx: ProviderPostContext, rt: Runtime): Promise<PostReceipt> {
  const connection = connectionOf(await getConnection(ctx.item.channelConnectionId));
  let mediaId: string;
  try {
    await checkPublishingLimit(ctx, rt);
    const payload = await postablePayload(ctx, rt);
    const container = await instagramCall(
      {
        path: `${ctx.externalAccountId}/media`,
        method: 'POST',
        token: ctx.accessToken,
        params: { image_url: payload.imageUrl!, caption: payload.caption },
      },
      rt,
    )<{ id?: string }>();
    if (!container.id) throw new Error('Instagram answered the media container request without an id');
    await waitForContainer(container.id, ctx, rt);
    const published = await instagramCall(
      {
        path: `${ctx.externalAccountId}/media_publish`,
        method: 'POST',
        token: ctx.accessToken,
        params: { creation_id: container.id },
      },
      rt,
    )<{ id?: string }>();
    if (!published.id) throw new Error('Instagram answered the publish request without a media id');
    mediaId = published.id;
  } catch (err) {
    throw await providerFailure(err, connection, ctx.accessToken);
  }
  return { remotePostId: mediaId, remoteUrl: await permalink(mediaId, ctx, rt) };
}

// ── Insights ────────────────────────────────────────────────────────────────

interface InsightRow {
  name?: string;
  values?: Array<{ value?: unknown }>;
  total_value?: { value?: unknown };
}

function insightValue(rows: InsightRow[], metric: string): number | null {
  const row = rows.find((entry) => entry.name === metric);
  const value = row?.total_value?.value ?? row?.values?.[0]?.value;
  return typeof value === 'number' ? value : null;
}

async function fetchInsights(ctx: ProviderInsightsContext, rt: Runtime): Promise<InsightSnapshot> {
  let body: { data?: InsightRow[] };
  try {
    body = await instagramCall(
      { path: `${ctx.remotePostId}/insights`, token: ctx.accessToken, params: { metric: INSIGHT_METRICS.join(',') } },
      rt,
    )();
  } catch (err) {
    const connection = connectionOf(await findConnection(INSTAGRAM_PROVIDER, ctx.externalAccountId));
    throw await providerFailure(err, connection, ctx.accessToken);
  }
  const rows = body.data ?? [];
  return {
    // Facebook's counters: Instagram reports none of them, and a stand-in would
    // skew the placement comparison they feed.
    impressions: null,
    clicks: null,
    reactions: null,
    reach: insightValue(rows, 'reach'),
    likes: insightValue(rows, 'likes'),
    comments: insightValue(rows, 'comments'),
    saves: insightValue(rows, 'saved'),
    shares: insightValue(rows, 'shares'),
    fetchedAt: rt.now().toISOString(),
  };
}

// ── Connecting an account ───────────────────────────────────────────────────

interface LinkedAccount {
  id?: string;
  username?: string;
}

interface PageWithAccount {
  id: string;
  name?: string;
  access_token?: string;
  instagram_business_account?: LinkedAccount;
}

/** The fields a Page is read with to find the Instagram account linked to it. */
export const LINKED_ACCOUNT_FIELD = 'instagram_business_account{id,username}';

interface ResolvedAccount {
  id: string;
  username: string;
  pageToken: string;
}

function accountOf(page: PageWithAccount, token: string): ResolvedAccount | null {
  const account = page.instagram_business_account;
  if (!account?.id) return null;
  return { id: account.id, username: account.username ?? account.id, pageToken: page.access_token ?? token };
}

/**
 * The Instagram account a token posts to: the one linked to the Page the token
 * belongs to. A Page token answers `/me` as the Page; a user token is refused
 * the field and is resolved through the Pages it manages instead, which works
 * only when exactly one of them has an account linked.
 */
async function resolveAccount(token: string, rt: Runtime): Promise<ResolvedAccount> {
  try {
    const me = await instagramCall(
      { path: 'me', token, params: { fields: `id,name,${LINKED_ACCOUNT_FIELD}` } },
      rt,
    )<PageWithAccount>();
    const account = accountOf(me, token);
    if (account) return account;
    throw new PermanentProviderError(
      `the Facebook Page ${me.name ?? me.id} has no Instagram professional account linked. Link one to the Page in ` +
        'Instagram or Meta Business Suite, then continue with Facebook again.',
    );
  } catch (err) {
    if (err instanceof PermanentProviderError) throw err;
    if (!(err instanceof GraphCallError) || err.code !== 100) throw await providerFailure(err, null, token);
  }

  let pages: { data?: PageWithAccount[] };
  try {
    pages = await instagramCall(
      { path: 'me/accounts', token, params: { fields: `id,name,access_token,${LINKED_ACCOUNT_FIELD}` } },
      rt,
    )();
  } catch (err) {
    throw await providerFailure(err, null, token);
  }
  const linked = (pages.data ?? []).flatMap((page) => accountOf(page, token) ?? []);
  if (linked.length === 1) return linked[0];
  throw new PermanentProviderError(
    linked.length === 0
      ? 'none of the Pages that token manages has an Instagram professional account linked.'
      : `that token reaches ${linked.length} Instagram accounts (${linked.map((account) => account.username).join(', ')}). ` +
        'Continue with Facebook and tick the one to connect.',
  );
}

async function authenticate(params: AuthenticateParams, rt: Runtime): Promise<AuthTokenDetails> {
  const token = params.token?.trim();
  if (!token) {
    throw new PermanentProviderError(
      'connecting an Instagram account takes the access token of the Facebook Page it is linked to: continue with ' +
        `Facebook, or paste a Page token scoped for ${INSTAGRAM_REQUIRED_SCOPES}.`,
    );
  }
  const account = await resolveAccount(token, rt);
  return {
    externalAccountId: account.id,
    displayName: account.username,
    accessToken: account.pageToken,
    expiresIn: (await inspectToken(account.pageToken, rt)).expiresIn,
  };
}

// ── The adapter ─────────────────────────────────────────────────────────────

/** Everything the adapter touches that a test needs to stand in for. */
export interface InstagramDeps {
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  renderer?: PayloadRenderer;
}

interface Runtime {
  fetch: typeof globalThis.fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  renderer: PayloadRenderer;
}

function runtimeOf(deps: InstagramDeps): Runtime {
  return {
    fetch: deps.fetch ?? globalThis.fetch,
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: deps.now ?? (() => new Date()),
    renderer: deps.renderer ?? databaseRenderer,
  };
}

export function createInstagramProvider(deps: InstagramDeps = {}): SocialProvider {
  const rt = runtimeOf(deps);
  return {
    name: INSTAGRAM_PROVIDER,
    authenticate: (params) => authenticate(params, rt),
    // A Page token has no refresh grant: re-reading it is the honest refresh,
    // and one a sign-in produced never expires.
    refreshToken: (token) => authenticate({ token }, rt),
    post: (ctx) => post(ctx, rt),
    fetchInsights: (ctx) => fetchInsights(ctx, rt),
    // Resolves to INSTAGRAM_ACCOUNT_TOKEN when the deployment mounts it.
    defaultTokenRef: 'instagram-account-token',
  };
}

/** The adapter the platform registers at boot. */
export const instagramProvider = createInstagramProvider();
