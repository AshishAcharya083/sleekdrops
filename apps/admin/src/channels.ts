/**
 * The Channels screen's rules and wording: which banner a token earns, what a
 * queue row is waiting on, and which rows a bulk action may touch.
 *
 * Pure and dependency-free, the same way stages.ts and offers.ts are, so every
 * sentence an operator reads here is pinned by channels.test.ts rather than by
 * a screenshot. Nothing in this file names a network: a second provider gets
 * the same banners, badges and hold reasons by existing.
 */
import type {
  Channel,
  ChannelNetwork,
  DistributionStatus,
  HoldReason,
  LinkPlacement,
  QueueFilter,
  QueueItem,
  QueueItemDetail,
  QueueRecovery,
  MetaSignInConnection,
  RecoveryOutcome,
  SignInCandidate,
  TokenTier,
} from './api';
import type { NoticeTone, ToneBadgeValue } from './components.tsx';
import { plural } from './format.ts';

/** 'facebook' → 'Facebook'. The provider string is the only name the agent sends. */
export function providerLabel(provider: string): string {
  return provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : provider;
}

export function channelName(channel: Pick<Channel, 'displayName' | 'externalAccountId'>): string {
  return channel.displayName?.trim() || channel.externalAccountId;
}

/** "Facebook · SleekDrops Deals AU" - how every control and sentence names a channel. */
export function channelTitle(channel: Pick<Channel, 'provider' | 'displayName' | 'externalAccountId'>): string {
  return `${providerLabel(channel.provider)} · ${channelName(channel)}`;
}

export const PLACEMENT_LABEL: Record<LinkPlacement, string> = {
  first_comment: 'First comment',
  in_body: 'In body',
};

export const PLACEMENT_HINT: Record<LinkPlacement, string> = {
  first_comment:
    'The caption carries no link and says it is in the first comment. Needs an image we may upload; costs no body-link budget.',
  in_body:
    'The link goes in the caption and earns the link preview card. Spends one unit of the monthly body-link budget where the network rations it.',
};

/** "in 30 days", "in 20 hours" - whole days once there are two or more of them. */
export function expiryPhrase(hoursRemaining: number): string {
  if (hoursRemaining < 48) {
    const hours = Math.max(1, hoursRemaining);
    return `in ${hours} hour${hours === 1 ? '' : 's'}`;
  }
  return `in ${Math.ceil(hoursRemaining / 24)} days`;
}

/** The expiry badge's words: "30d left", "20h left", "expired", "never expires". */
export function tokenLeft(channel: Pick<Channel, 'token' | 'tokenTier'>): string {
  const hours = channel.token.hoursRemaining;
  if (channel.tokenTier === 'expired') return 'expired';
  if (!channel.token.expiresAt || hours === null) return 'never expires';
  return hours < 48 ? `${Math.max(1, hours)}h left` : `${Math.ceil(hours / 24)}d left`;
}

/** "12 Oct" - the day a state began, for "rejected since" and "expired" lines. */
export function shortDate(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
}

export type Tone = 'info' | 'warn' | 'error';

export interface StalenessBanner {
  tone: Tone;
  /** Text-default glyph, so the tier never rests on its colour. */
  glyph: string;
  /** The tier's word, read before the sentence. */
  word: string;
  headline: string;
  sub: string;
}

/**
 * The banner a channel's token earns, or null for none.
 *
 * Three tiers, and the colour grammar is fixed: the 30-day heads-up is info
 * blue so it never reads as urgent, the seven-day warning is amber, and the
 * last day reads red like an expired or rejected token, because one missed
 * working day turns it into one. A disconnected channel earns nothing - it is
 * off because someone chose that.
 */
export function stalenessBanner(channel: Channel): StalenessBanner | null {
  if (channel.status === 'disabled') return null;
  const who = channelTitle(channel);
  const waiting = channel.counts.pending + channel.counts.held + channel.counts.failed;
  const stuck =
    waiting > 0
      ? ` ${waiting} item${waiting === 1 ? ' is' : 's are'} waiting in its queue.`
      : '';

  if (channel.status === 'needs_reauth') {
    return {
      tone: 'error',
      glyph: '✕',
      word: 'Rejected',
      headline: `${who}: the token was rejected on ${shortDate(channel.statusSince)}. Nothing is posting to this channel.`,
      sub: `Replace the token below, then retry the failed items from the queue.${stuck}`,
    };
  }
  const hours = channel.token.hoursRemaining;
  switch (channel.tokenTier) {
    case 'expired':
      return {
        tone: 'error',
        glyph: '✕',
        word: 'Expired',
        headline: `${who}: the token expired on ${shortDate(channel.token.expiresAt)}. Nothing is posting to this channel.`,
        sub: `Replace the token below; queued items post again once it is accepted.${stuck}`,
      };
    case 'critical':
      return {
        tone: 'error',
        glyph: '⏱',
        word: 'Expires today',
        headline: `${who}: the token expires ${expiryPhrase(hours ?? 0)}.`,
        sub: 'After that nothing posts to this channel until the token is replaced.',
      };
    case 'warning':
      return {
        tone: 'warn',
        glyph: '▲',
        word: 'Expires this week',
        headline: `${who}: the token expires ${expiryPhrase(hours ?? 0)}.`,
        sub: 'After that nothing posts to this channel until the token is replaced.',
      };
    case 'notice':
      return {
        tone: 'info',
        glyph: 'ⓘ',
        word: 'Heads-up',
        headline: `${who}: the token expires ${expiryPhrase(hours ?? 0)}.`,
        sub: 'Posting is unaffected until then. Replace it from the channel row below before it lapses.',
      };
    default:
      return null;
  }
}

/** Most urgent first, so the banner an operator reads first is the one that matters. */
export function stalenessBanners(channels: Channel[]): Array<{ channel: Channel; banner: StalenessBanner }> {
  const rank: Record<Tone, number> = { error: 0, warn: 1, info: 2 };
  return channels
    .map((channel) => ({ channel, banner: stalenessBanner(channel) }))
    .filter((entry): entry is { channel: Channel; banner: StalenessBanner } => entry.banner !== null)
    .sort((a, b) => rank[a.banner.tone] - rank[b.banner.tone]);
}

/**
 * The connection badge. A healthy connection is the same green whatever its
 * token's expiry tier - the tier lives in the separate expiry badge, so two
 * channels in the same state never differ by colour alone.
 */
export function channelBadge(channel: Channel): ToneBadgeValue {
  if (channel.status === 'disabled') return { tone: 'gray', glyph: '⊘', label: 'Disconnected' };
  if (channel.status === 'needs_reauth') return { tone: 'red', glyph: '✕', label: 'Needs new token' };
  if (channel.tokenTier === 'expired') return { tone: 'red', glyph: '✕', label: 'Token expired' };
  if (!channel.adapterInstalled) return { tone: 'amber', glyph: '▲', label: 'No adapter' };
  return { tone: 'green', glyph: '●', label: 'Connected' };
}

/** The colour and glyph of each expiry tier; a token with time to spare stays a plain pill. */
const TOKEN_TIER_BADGE: Record<TokenTier, Pick<ToneBadgeValue, 'tone' | 'glyph'>> = {
  ok: { tone: 'neutral' },
  notice: { tone: 'blue', glyph: 'ⓘ' },
  warning: { tone: 'amber', glyph: '▲' },
  critical: { tone: 'red', glyph: '⏱' },
  expired: { tone: 'red', glyph: '✕' },
};

/**
 * The expiry badge beside an active channel: how long its token has left, in
 * the tier's colour and glyph, with the exact expiry on hover. A disconnected
 * or rejected channel shows none - its connection badge already says why.
 */
export function tokenBadge(
  channel: Pick<Channel, 'status' | 'token' | 'tokenTier'>,
  formatTime: (iso: string) => string,
): ToneBadgeValue | null {
  if (channel.status !== 'active') return null;
  const expiresAt = channel.token.expiresAt;
  return {
    ...TOKEN_TIER_BADGE[channel.tokenTier],
    label: tokenLeft(channel),
    title: expiresAt ? `expires ${formatTime(expiresAt)}` : 'no expiry reported',
  };
}

export interface CredentialLine {
  /** set: stored and working. stale: stored but refused. missing: nothing stored. */
  state: 'set' | 'stale' | 'missing';
  label: string;
  /** Where it came from, or what is wrong with it. */
  when: string;
  /** The part of `when` that is a failure, set in red. */
  alert: string | null;
}

/**
 * Presence-only credential readback. A token the network has refused keeps
 * its "stored" wording but loses the green tick, so a stored-and-rejected
 * credential never reads as a success beside the notice that it failed.
 */
export function credentialLine(channel: Channel): CredentialLine {
  const source =
    channel.credential.source === 'environment'
      ? "from the deployment's secret store"
      : 'pasted in this panel';
  if (!channel.credential.stored) {
    return {
      state: 'missing',
      label: 'no token stored',
      when: channel.status === 'disabled' ? 'removed when disconnected' : '',
      alert: channel.status === 'disabled' ? null : 'nothing can post until one is added',
    };
  }
  if (channel.status === 'needs_reauth') {
    return {
      state: 'stale',
      label: 'token stored',
      when: source,
      alert: `rejected by ${providerLabel(channel.provider)} since ${shortDate(channel.statusSince)}`,
    };
  }
  if (channel.tokenTier === 'expired') {
    return {
      state: 'stale',
      label: 'token stored',
      when: source,
      alert: `expired ${shortDate(channel.token.expiresAt)}`,
    };
  }
  return { state: 'set', label: 'token stored', when: source, alert: null };
}

/** Only a stored token the network still accepts earns the green tick. */
const CREDENTIAL_BADGE: Record<CredentialLine['state'], Pick<ToneBadgeValue, 'tone' | 'glyph'>> = {
  set: { tone: 'green', glyph: '✓' },
  stale: { tone: 'gray' },
  missing: { tone: 'red', glyph: '✕' },
};

/** The credential readback as a badge: stored, stored but refused, or missing. */
export function credentialBadge(channel: Channel): ToneBadgeValue {
  const { state, label } = credentialLine(channel);
  return { ...CREDENTIAL_BADGE[state], label };
}

/** The status column. Every tint carries a glyph and a word as well. */
export function queueStatusBadge(item: Pick<QueueItem, 'status' | 'holdReason' | 'lastError'>): ToneBadgeValue {
  const byStatus: Record<DistributionStatus, ToneBadgeValue> = {
    pending: { tone: 'blue', glyph: '◷', label: 'Queued' },
    posting: { tone: 'blue', glyph: '↻', label: 'Posting' },
    posted: { tone: 'green', glyph: '✓', label: 'Posted' },
    failed: { tone: 'red', glyph: '✕', label: 'Failed' },
    held: { tone: 'amber', glyph: '⏸', label: 'Held' },
  };
  if (item.status === 'pending' && item.holdReason === 'site_not_ready') {
    return { tone: 'amber', glyph: '◷', label: 'Waiting' };
  }
  if (item.status === 'posted' && item.lastError) {
    return { tone: 'amber', glyph: '!', label: 'Posted, degraded' };
  }
  return byStatus[item.status];
}

export interface ReasonCopy {
  glyph: string;
  heading: string;
  detail: string;
}

/**
 * Why a held item is held, in the operator's terms. The provider's own
 * sentence still renders underneath, but the heading is what says whether the
 * fix is an image, next month, or nothing at all.
 */
export const HOLD_REASON_COPY: Record<HoldReason, ReasonCopy> = {
  no_safe_image: {
    glyph: '▨',
    heading: 'No safe image',
    detail:
      'There is no image we may upload for this post, and the link could not go in the body instead because this month’s body-link budget is spent. Add a hero image to the article, or release it next month.',
  },
  link_budget_exhausted: {
    glyph: '⊘',
    heading: 'Body-link budget exhausted',
    detail:
      'This account has used its body links for the month, and there is no safe image to post with the link in a comment instead. Release it next month, or add a hero image to the article.',
  },
  site_not_ready: {
    glyph: '◷',
    heading: 'Site not yet serving the article',
    detail:
      'The live page is not serving this article yet - the site rebuild is usually still running. It is checked again automatically and fails if the page never appears.',
  },
};

/**
 * The hold copy for this channel. A network with no text-only post cannot fall
 * back to a post without the image, so its missing image is the whole story -
 * no budget to wait out, only an image to add.
 */
export function holdReasonCopy(reason: HoldReason, channel: Pick<Channel, 'provider' | 'network'>): ReasonCopy {
  const copy = HOLD_REASON_COPY[reason];
  if (reason !== 'no_safe_image' || !channel.network.imageRequired) return copy;
  return {
    ...copy,
    detail: `There is no image we may upload for this post, and ${providerLabel(channel.provider)} has no text-only post. Release it to try making an image again.`,
  };
}

/** How a network that takes no first comment carries the link: the drawer's Link fact. */
export function linkFact(network: Pick<ChannelNetwork, 'linkInBio'>): string {
  return network.linkInBio ? 'In the caption as text, with a link in bio cue' : 'In the caption';
}

/**
 * The settings note for a network that takes no first comment: why there is no
 * placement to pick, and what becomes of a post with no image where the network
 * has no text-only post.
 */
export function networkLinkNote(
  provider: string,
  network: Pick<ChannelNetwork, 'linkInBio' | 'imageRequired'>,
): string {
  const label = providerLabel(provider);
  const where = network.linkInBio
    ? `${label} has no first comment and its captions carry no clickable link, so there is no placement to choose: the article address goes in the caption as text under a link in bio line.`
    : `${label} has no first comment, so there is no placement to choose: the link goes in the caption.`;
  return network.imageRequired ? `${where} A post needs an image we may upload; one without is held for you.` : where;
}

/**
 * The queue row's placement cell. A network with no first comment has nothing
 * to choose between, so the row says where the link goes instead of naming a
 * placement the operator could never pick.
 */
export function placementCell(item: Pick<QueueItem, 'placement'>, network: Pick<ChannelNetwork, 'firstComment' | 'linkInBio'>): string {
  if (network.firstComment) return PLACEMENT_LABEL[item.placement];
  return network.linkInBio ? 'Link in bio' : PLACEMENT_LABEL.in_body;
}

/** "262 of 2,200" - a caption's length against the network's limit, in characters as the network counts them. */
export function captionLength(caption: string, limit: number): string {
  const count = [...caption].length;
  return `${count.toLocaleString('en-AU')} of ${limit.toLocaleString('en-AU')}`;
}

type Reading = QueueItemDetail['metrics'][number];
export type InsightCounter = Exclude<keyof Reading, 'fetched_at'>;

/** Every counter a reading can carry, in the order the insights table shows them. */
const INSIGHT_COUNTERS: ReadonlyArray<{ key: InsightCounter; label: string }> = [
  { key: 'impressions', label: 'Impressions' },
  { key: 'reach', label: 'Reach' },
  { key: 'clicks', label: 'Clicks' },
  { key: 'reactions', label: 'Reactions' },
  { key: 'likes', label: 'Likes' },
  { key: 'comments', label: 'Comments' },
  { key: 'saves', label: 'Saves' },
  { key: 'shares', label: 'Shares' },
];

/** The counters a network that sends readers through a link in bio reports in place of clicks. */
const LINK_IN_BIO_COUNTERS: ReadonlySet<InsightCounter> = new Set(['reach', 'likes', 'comments', 'saves', 'shares']);
const LINKED_POST_COUNTERS: ReadonlySet<InsightCounter> = new Set(['impressions', 'clicks', 'reactions']);

/**
 * The insights table's columns: the counters this post's readings carry, or,
 * before the first reading, the ones its network reports. A counter the
 * network never sends would only be a column of dashes.
 */
export function insightColumns(
  metrics: readonly Reading[],
  network: Pick<ChannelNetwork, 'linkInBio'>,
): Array<{ key: InsightCounter; label: string }> {
  const reported = INSIGHT_COUNTERS.filter(({ key }) => metrics.some((reading) => reading[key] !== null && reading[key] !== undefined));
  if (reported.length > 0) return reported;
  const expected = network.linkInBio ? LINK_IN_BIO_COUNTERS : LINKED_POST_COUNTERS;
  return INSIGHT_COUNTERS.filter(({ key }) => expected.has(key));
}

export interface RowReason {
  kind: 'hold' | 'error' | 'degraded' | 'none';
  glyph: string | null;
  heading: string | null;
  /** The agent's own words, when there are any worth showing. */
  detail: string | null;
}

/**
 * The agent's own sentence under the drawer's reason heading. A held item's
 * hold copy already says what its provider's fixed sentence says, so only a
 * wait that is still checked by itself keeps what the agent last saw.
 */
export function drawerReasonDetail(item: Pick<QueueItem, 'status' | 'holdReason'>, reason: RowReason): string | null {
  return item.holdReason && item.status === 'held' ? null : reason.detail;
}

export function rowReason(item: Pick<QueueItem, 'status' | 'holdReason' | 'lastError'>): RowReason {
  if (item.holdReason) {
    const copy = HOLD_REASON_COPY[item.holdReason];
    return { kind: 'hold', glyph: copy.glyph, heading: copy.heading, detail: item.lastError };
  }
  if (item.status === 'held') {
    // Held before reasons were recorded: the provider's sentence is all there is.
    return { kind: 'hold', glyph: '⏸', heading: 'Held for an operator', detail: item.lastError };
  }
  if (item.status === 'failed') {
    return { kind: 'error', glyph: '✕', heading: null, detail: item.lastError ?? 'failed with no error recorded' };
  }
  if (item.status === 'posted' && item.lastError) {
    return { kind: 'degraded', glyph: '!', heading: 'Posted in a reduced form', detail: item.lastError };
  }
  if (item.status === 'pending' && item.lastError) {
    // Backing off after a failed attempt: the retry is automatic.
    return { kind: 'error', glyph: '↻', heading: 'Retrying automatically', detail: item.lastError };
  }
  return { kind: 'none', glyph: null, heading: null, detail: null };
}

/**
 * The manual move a row offers, which is also whether its checkbox is live:
 * retry for a failed item, release for a held one. An item waiting on the site
 * offers neither - it moves by itself.
 */
export function recoveryAction(item: Pick<QueueItem, 'status'>): QueueRecovery | null {
  if (item.status === 'failed') return 'retry';
  if (item.status === 'held') return 'release';
  return null;
}

/** The button word for each recovery, on a row, in the bulk confirmation and in the item drawer. */
export const RECOVERY_LABEL: Record<QueueRecovery, string> = { retry: 'Retry', release: 'Release' };

/** A row's recovery button while its request is in flight. */
export const RECOVERY_BUSY_LABEL: Record<QueueRecovery, string> = { retry: 'retrying…', release: 'releasing…' };

/** "2 failed items", "1 held item" - what a bulk recovery moves. */
export function recoveryItems(action: QueueRecovery, count: number): string {
  return plural(count, `${action === 'retry' ? 'failed' : 'held'} item`);
}

/** Whether a row's placement may still be changed: anything not posted or mid-post. */
export function placementEditable(item: Pick<QueueItem, 'status'>): boolean {
  return item.status === 'pending' || item.status === 'held' || item.status === 'failed';
}

/** The rows a header select-all ticks: every held or failed item the filter shows. */
export function selectableIds(items: QueueItem[]): string[] {
  return items.filter((item) => recoveryAction(item) !== null).map((item) => item.id);
}

export interface SelectionSummary {
  total: number;
  failed: string[];
  held: string[];
}

/** The live count the bulk bar prints, from the rows actually ticked. */
export function summariseSelection(items: QueueItem[], selected: ReadonlySet<string>): SelectionSummary {
  const failed: string[] = [];
  const held: string[] = [];
  for (const item of items) {
    if (!selected.has(item.id)) continue;
    if (item.status === 'failed') failed.push(item.id);
    else if (item.status === 'held') held.push(item.id);
  }
  return { total: failed.length + held.length, failed, held };
}

/** Drop ticks for rows the latest poll no longer shows as eligible. */
export function pruneSelection(items: QueueItem[], selected: ReadonlySet<string>): Set<string> {
  const eligible = new Set(selectableIds(items));
  return new Set([...selected].filter((id) => eligible.has(id)));
}

export const FILTERS: ReadonlyArray<{ value: QueueFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Queued' },
  { value: 'held', label: 'Held' },
  { value: 'failed', label: 'Failed' },
  { value: 'posted', label: 'Posted' },
];

/** The toast after a bulk move - how many moved, and why any did not. */
export function bulkOutcomeMessage(
  action: QueueRecovery,
  outcome: RecoveryOutcome,
): { tone: 'ok' | 'partial'; glyph: string; text: string } {
  const verb = action === 'retry' ? 'retried' : 'released';
  const moved = `${plural(outcome.updated.length, 'item')} ${verb} - back in the queue now.`;
  if (outcome.skipped.length === 0) return { tone: 'ok', glyph: '✓', text: moved };
  const why = action === 'retry' ? 'no longer failed' : 'no longer held';
  return {
    tone: 'partial',
    glyph: '▲',
    text: `${outcome.updated.length === 0 ? 'Nothing moved.' : moved} ${plural(outcome.skipped.length, 'item')} skipped (${why} by the time you confirmed).`,
  };
}

/** The shared notice tone a bulk outcome renders in: a partial move is a warning. */
export const BULK_OUTCOME_TONE: Record<ReturnType<typeof bulkOutcomeMessage>['tone'], NoticeTone> = {
  ok: 'ok',
  partial: 'warn',
};

/**
 * What the disconnect modal says becomes of a channel's queue. A queued item
 * posts once the channel is back; a held one does not, because only a release
 * moves it out of held - reconnecting is not one.
 */
export function disconnectQueueNote(counts: { pending: number; held: number }): string {
  const notes: string[] = [];
  if (counts.pending > 0) {
    const one = counts.pending === 1;
    notes.push(
      `${plural(counts.pending, 'queued item')} ${one ? 'stays' : 'stay'} in the queue and ${one ? 'posts' : 'post'} if you reconnect.`,
    );
  }
  if (counts.held > 0) {
    notes.push(
      `${plural(counts.held, 'held item')} ${counts.held === 1 ? 'stays' : 'stay'} in the queue, but reconnecting releases nothing: an item held for you still needs its own release.`,
    );
  }
  return notes.join(' ');
}

// ── Continue with Facebook ──────────────────────────────────────────────────

/**
 * Where Meta sends the operator back to, on the panel's own origin.
 * Mirrors apps/agent/src/distribution/metaSignIn.ts (META_CALLBACK_PATH);
 * both copies are pinned to the same literal by their tests.
 */
export const META_CALLBACK_PATH = '/channels/meta-callback';

/** The networks a Meta sign-in connects: a Page, and the Instagram account linked to it. */
const META_SIGN_IN_PROVIDERS: ReadonlySet<string> = new Set(['facebook', 'instagram']);

export function offersMetaSignIn(provider: string): boolean {
  return META_SIGN_IN_PROVIDERS.has(provider);
}

/**
 * What an identity provider sent the operator back with. `not_allowed` is the
 * admin sign-up hook refusing a Google account that is not on the allow-list.
 */
export type OAuthCallback<Code extends { kind: 'code' } = { kind: 'code'; code: string; state: string | null }> =
  | Code
  | { kind: 'cancelled' }
  | { kind: 'not_allowed' }
  | { kind: 'failed'; message: string };

/** Every provider's answer (Meta's, and Google's through Supabase) when the operator closed the dialog or said no. */
const CANCELLED_ERROR = 'access_denied';

/**
 * The marker in the admin sign-up hook's refusal, which Supabase passes on as
 * the redirect's error_description under whatever error code it chooses.
 * Mirrors apps/agent/src/db/migrations/042_admin_sign_up_hook.sql
 * (hook_before_user_created); adminSignUpHook.db.test.ts pins the hook's
 * message and channels.test.ts this marker.
 */
export const ADMIN_ALLOW_LIST_REFUSAL_MARKER = 'admin_allow_list_refused';

/**
 * The redirect an identity provider sent this page load back with, or null
 * when the page is not at that provider's callback path. The one parser for
 * every sign-in the panel starts: each flow passes its own path and the
 * sentence for a redirect with no code.
 */
export function readOAuthCallback(
  location: Pick<Location, 'pathname' | 'search'>,
  callbackPath: string,
  noCodeMessage: string,
): OAuthCallback | null {
  if (location.pathname !== callbackPath) return null;
  const params = new URLSearchParams(location.search);
  const error = params.get('error');
  const description = params.get('error_description');
  if (description?.includes(ADMIN_ALLOW_LIST_REFUSAL_MARKER)) return { kind: 'not_allowed' };
  if (error === CANCELLED_ERROR) return { kind: 'cancelled' };
  if (error) return { kind: 'failed', message: description || params.get('error_reason') || error };
  const code = params.get('code');
  if (code) return { kind: 'code', code, state: params.get('state') };
  return { kind: 'failed', message: noCodeMessage };
}

/** What Meta sent the operator back with: its code always comes with the agent's state. */
export type MetaCallback = Exclude<OAuthCallback<{ kind: 'code'; code: string; state: string }>, { kind: 'not_allowed' }>;

export const SIGN_IN_CANCELLED = 'Sign-in cancelled';

const META_NO_CODE_MESSAGE = 'Meta sent you back without a sign-in code.';

/** The sign-in Meta sent the operator back with, or null when this page is not its callback. */
export function readMetaCallback(location: Pick<Location, 'pathname' | 'search'>): MetaCallback | null {
  const callback = readOAuthCallback(location, META_CALLBACK_PATH, META_NO_CODE_MESSAGE);
  // Only the Supabase admin sign-up hook sends the allow-list marker; Meta never does.
  if (callback?.kind === 'not_allowed') return { kind: 'failed', message: META_NO_CODE_MESSAGE };
  if (callback?.kind !== 'code') return callback;
  const { code, state } = callback;
  return state ? { kind: 'code', code, state } : { kind: 'failed', message: META_NO_CODE_MESSAGE };
}

/** "Not set on the agent: FACEBOOK_APP_ID and FACEBOOK_APP_SECRET. Set both, then restart it." */
export function metaMissingNote(missing: readonly string[]): string {
  return `Not set on the agent: ${missing.join(' and ')}. Set ${missing.length > 1 ? 'both' : 'it'}, then restart it.`;
}

/**
 * Where a listed account stands: posting with a token that needs nothing,
 * posting with one running out (worth swapping for the sign-in's), back for
 * a reconnect, new, or not one the operator may post to.
 */
export type CandidateState = 'connected' | 'replace' | 'reconnect' | 'available' | 'cannot_post';

export function candidateState(candidate: SignInCandidate): CandidateState {
  const channel = candidate.channel;
  if (channel?.status === 'active') return candidate.canPost && channel.tokenTier !== 'ok' ? 'replace' : 'connected';
  if (!candidate.canPost) return 'cannot_post';
  return channel ? 'reconnect' : 'available';
}

/** Whether the picker lets the operator tick this account; ticking a connected one replaces its token. */
export function candidatePickable(candidate: SignInCandidate): boolean {
  return candidate.canPost;
}

/** The pill beside a listed account; a new one has none. */
export function candidateBadge(candidate: SignInCandidate): ToneBadgeValue | null {
  switch (candidateState(candidate)) {
    case 'connected':
      return { tone: 'green', glyph: '✓', label: 'Connected' };
    case 'replace':
      return { tone: 'amber', glyph: '▲', label: 'Replace token' };
    case 'reconnect':
      return candidate.channel?.status === 'needs_reauth'
        ? { tone: 'amber', glyph: '▲', label: 'Needs new token' }
        : { tone: 'gray', glyph: '⊘', label: 'Disconnected' };
    case 'cannot_post':
      return {
        tone: 'gray',
        label: 'Cannot post',
        title: candidate.linkedPageId
          ? 'You do not have the task that creates content on the Page this account is linked to'
          : 'You do not have the task that creates content on this Page',
      };
    case 'available':
      return null;
  }
}

/** What a screen reader hears for a listed account's checkbox. */
export function candidateCheckboxLabel(candidate: SignInCandidate): string {
  const kind = candidate.linkedPageId ? 'account' : 'Page';
  const name = `${providerLabel(candidate.provider)} ${kind} ${candidate.displayName}`;
  switch (candidateState(candidate)) {
    case 'connected':
      return `${name}, already connected`;
    case 'replace':
      return `${name}, replace token`;
    case 'reconnect':
    case 'available':
      return name;
    case 'cannot_post':
      return `${name}, you cannot post to it`;
  }
}

/** The accounts ticked when the picker opens: the ones whose token Meta stopped accepting or is running out. */
export function initialPicks(candidates: readonly SignInCandidate[]): Set<string> {
  return new Set(
    candidates
      .filter((candidate) => {
        const state = candidateState(candidate);
        return state === 'replace' || (state === 'reconnect' && candidate.channel?.status === 'needs_reauth');
      })
      .map((candidate) => candidate.id),
  );
}

/** One Page in the picker, with the accounts linked to it beneath. */
export interface SignInPage {
  page: SignInCandidate;
  linked: SignInCandidate[];
}

/**
 * The picker's rows: each Page in the order Meta listed them, carrying the
 * Instagram account linked to it. An account whose Page the sign-in did not
 * list stands on a row of its own rather than going missing.
 */
export function signInPages(candidates: readonly SignInCandidate[]): SignInPage[] {
  const pages = candidates.filter((candidate) => !candidate.linkedPageId);
  const listedPages = new Set(pages.map((page) => page.externalAccountId));
  const rows: SignInPage[] = [];
  for (const candidate of candidates) {
    if (!candidate.linkedPageId) {
      rows.push({
        page: candidate,
        linked: candidates.filter((linked) => linked.linkedPageId === candidate.externalAccountId),
      });
    } else if (!listedPages.has(candidate.linkedPageId)) {
      rows.push({ page: candidate, linked: [] });
    }
  }
  return rows;
}

/** The line under a Page that has no Instagram account linked to it. */
export const NO_LINKED_ACCOUNT = 'No Instagram professional account linked';

/**
 * Why the picker lists no Instagram account at all, when the operator declined
 * what posting to one takes; null when nothing was declined. Said once, in
 * place of a "none linked" line under every Page that would not be true.
 */
export function instagramDeclinedNote(declined: readonly string[]): string | null {
  if (declined.length === 0) return null;
  return `No Instagram accounts are listed because Meta was not allowed ${listed(declined)}. To connect one, continue with Facebook again and allow ${declined.length === 1 ? 'it' : 'them'}.`;
}

/** "A, B and C". */
function listed(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The notice after connecting what a sign-in listed: what connected, and what did not and why. */
export function signInConnectedNotice(outcome: MetaSignInConnection): { tone: NoticeTone; text: string } {
  const connected = outcome.channels.length > 0 ? `Connected ${listed(outcome.channels.map(channelTitle))}.` : 'Nothing was connected.';
  if (outcome.failures.length === 0) return { tone: 'ok', text: connected };
  const failed = outcome.failures.map((failure) => `${failure.displayName}: ${failure.error}`).join(' ');
  return { tone: 'warn', text: `${connected} Not connected - ${failed}` };
}
