/**
 * The Channels screen's rules: which banner a token earns, what each queue row
 * says it is waiting on, and which rows the bulk bar may touch. The agent is
 * the authority on the state itself (tier, hold reason, status); these pin how
 * the panel words it and what it lets an operator do with it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ADMIN_ALLOW_LIST_REFUSAL_MARKER,
  bulkOutcomeMessage,
  BULK_OUTCOME_TONE,
  candidateBadge,
  candidateCheckboxLabel,
  candidatePickable,
  candidateState,
  captionLength,
  channelBadge,
  channelTitle,
  credentialBadge,
  credentialLine,
  disconnectQueueNote,
  drawerReasonDetail,
  expiryPhrase,
  holdReasonCopy,
  HOLD_REASON_COPY,
  initialPicks,
  insightColumns,
  instagramDeclinedNote,
  linkFact,
  META_CALLBACK_PATH,
  metaMissingNote,
  networkLinkNote,
  NO_LINKED_ACCOUNT,
  offersMetaSignIn,
  placementCell,
  pruneSelection,
  readMetaCallback,
  readOAuthCallback,
  queueStatusBadge,
  recoveryAction,
  recoveryItems,
  rowReason,
  selectableIds,
  SIGN_IN_CANCELLED,
  signInConnectedNotice,
  signInPages,
  stalenessBanner,
  stalenessBanners,
  summariseSelection,
  tokenBadge,
  tokenLeft,
} from './channels.ts';
import type { Channel, ChannelNetwork, QueueItemDetail, SignInCandidate, QueueItem } from './api.ts';

const FACEBOOK_NETWORK: ChannelNetwork = { firstComment: true, linkInBio: false, imageRequired: false, captionLimit: 63_206 };
const INSTAGRAM_NETWORK: ChannelNetwork = { firstComment: false, linkInBio: true, imageRequired: true, captionLimit: 2_200 };

function channel(overrides: Partial<Channel> = {}): Channel {
  return {
    id: 'c1',
    provider: 'facebook',
    externalAccountId: '104857600123',
    displayName: 'SleekDrops',
    tokenRef: 'facebook-page-token',
    status: 'active',
    statusSince: '2026-10-12T03:00:00Z',
    token: { expiresAt: null, expired: false, stale: false, hoursRemaining: null },
    tokenTier: 'ok',
    adapterInstalled: true,
    credential: { stored: true, source: 'panel' },
    placement: { value: 'first_comment', setting: 'facebook_link_placement' },
    linkBudget: { used: 1, cap: 2, exhausted: false },
    counts: { all: 0, pending: 0, held: 0, failed: 0, posted: 0 },
    network: FACEBOOK_NETWORK,
    ...overrides,
  };
}

function expiring(hours: number, tier: Channel['tokenTier']): Channel {
  return channel({
    token: {
      expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
      expired: hours <= 0,
      stale: hours <= 168,
      hoursRemaining: hours,
    },
    tokenTier: tier,
  });
}

function item(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    editionId: 'au',
    id: 'i1',
    articleId: 'a1',
    title: 'The headphones for a quiet commute',
    slug: 'quiet-commute',
    channelConnectionId: 'c1',
    provider: 'facebook',
    placement: 'first_comment',
    status: 'pending',
    holdReason: null,
    attempts: 0,
    lastError: null,
    remotePostId: null,
    remoteUrl: null,
    scheduledAt: '2026-10-12T03:00:00Z',
    postedAt: null,
    updatedAt: '2026-10-12T03:00:00Z',
    payload: {
      caption: 'x',
      url: 'https://sleekdrops.example/blog/quiet-commute',
      placement: 'first_comment',
      imageUrl: null,
      imageSource: null,
    },
    ...overrides,
  };
}

// ── The staleness ladder ───────────────────────────────────────────────────

test('the three expiry tiers keep their colour grammar', () => {
  assert.equal(stalenessBanner(channel()), null, 'a token with no expiry earns no banner');
  assert.equal(stalenessBanner(expiring(24 * 60, 'ok')), null);

  const notice = stalenessBanner(expiring(24 * 30, 'notice'))!;
  assert.equal(notice.tone, 'info', 'a month out is a calm heads-up, never amber');
  assert.match(notice.headline, /expires in 30 days/);

  const week = stalenessBanner(expiring(24 * 5, 'warning'))!;
  assert.equal(week.tone, 'warn');
  assert.match(week.headline, /expires in 5 days/);

  const day = stalenessBanner(expiring(20, 'critical'))!;
  assert.equal(day.tone, 'error', 'the last day reads like expired');
  assert.match(day.headline, /expires in 20 hours/);

  const gone = stalenessBanner(expiring(-30, 'expired'))!;
  assert.equal(gone.tone, 'error');
  assert.match(gone.headline, /Nothing is posting/);

  for (const banner of [notice, week, day, gone]) {
    assert.ok(banner.glyph && banner.word, 'every tier carries a glyph and a word, not colour alone');
  }
});

test('a rejected token is red and says when, and a disconnected channel earns nothing', () => {
  const rejected = stalenessBanner(
    channel({ status: 'needs_reauth', counts: { all: 7, pending: 0, held: 1, failed: 6, posted: 0 } }),
  )!;
  assert.equal(rejected.tone, 'error');
  assert.match(rejected.headline, /rejected on 12 Oct/);
  assert.match(rejected.sub, /7 items are waiting/);
  assert.equal(stalenessBanner(channel({ status: 'disabled', tokenTier: 'expired' })), null);
});

test('the most urgent banner is listed first', () => {
  const order = stalenessBanners([
    { ...expiring(24 * 30, 'notice'), id: 'calm' },
    { ...expiring(-1, 'expired'), id: 'gone' },
    { ...expiring(24 * 3, 'warning'), id: 'week' },
  ]).map(({ channel: c }) => c.id);
  assert.deepEqual(order, ['gone', 'week', 'calm']);
});

test('expiry is phrased in hours for the last two days and whole days before that', () => {
  assert.equal(expiryPhrase(1), 'in 1 hour');
  assert.equal(expiryPhrase(47), 'in 47 hours');
  assert.equal(expiryPhrase(719), 'in 30 days', 'rounded up, so 29d 23h reads as the 30-day rung');
  assert.equal(tokenLeft(expiring(719, 'notice')), '30d left');
  assert.equal(tokenLeft(expiring(20, 'critical')), '20h left');
  assert.equal(tokenLeft(channel()), 'never expires');
  assert.equal(tokenLeft(expiring(-5, 'expired')), 'expired');
});

// ── Badges and the credential line ─────────────────────────────────────────

test('a healthy connection is the same green badge on every expiry tier', () => {
  for (const tier of ['ok', 'notice', 'warning', 'critical'] as const) {
    assert.deepEqual(channelBadge(expiring(100, tier)), { tone: 'green', glyph: '●', label: 'Connected' });
  }
  assert.equal(channelBadge(channel({ status: 'needs_reauth' })).tone, 'red');
  assert.equal(channelBadge(channel({ status: 'disabled' })).label, 'Disconnected');
  assert.equal(channelBadge(channel({ adapterInstalled: false })).label, 'No adapter');
});

test('a stored but rejected token loses the success tick', () => {
  assert.equal(credentialLine(channel()).state, 'set');
  const rejected = credentialLine(channel({ status: 'needs_reauth' }));
  assert.equal(rejected.state, 'stale');
  assert.equal(rejected.label, 'token stored');
  assert.equal(rejected.alert, 'rejected by Facebook since 12 Oct');
  assert.equal(credentialLine(expiring(-2, 'expired')).state, 'stale');
  const missing = credentialLine(channel({ credential: { stored: false, source: null } }));
  assert.equal(missing.state, 'missing');
  assert.equal(
    credentialLine(channel({ credential: { stored: true, source: 'environment' } })).when,
    "from the deployment's secret store",
  );
});

// ── Queue rows ─────────────────────────────────────────────────────────────

test('every hold reason leads with plain language', () => {
  assert.equal(rowReason(item({ status: 'held', holdReason: 'no_safe_image' })).heading, 'No safe image');
  assert.equal(
    rowReason(item({ status: 'held', holdReason: 'link_budget_exhausted' })).heading,
    'Body-link budget exhausted',
  );
  assert.equal(
    rowReason(item({ status: 'pending', holdReason: 'site_not_ready', lastError: 'waiting for the site: HTTP 404' }))
      .heading,
    'Site not yet serving the article',
  );
  assert.equal(
    rowReason(item({ status: 'held', lastError: 'the Page has spent its body links' })).heading,
    'Held for an operator',
    'a hold recorded before reasons existed still says it is waiting on a person',
  );
  const failed = rowReason(item({ status: 'failed', lastError: 'Facebook refused 123/photos: (#200)' }));
  assert.equal(failed.kind, 'error');
  assert.match(failed.detail!, /#200/);
  assert.equal(rowReason(item({ status: 'posted', lastError: 'comment failed; URL appended' })).kind, 'degraded');
  assert.equal(rowReason(item()).kind, 'none');
});

test('a held item says its hold once in the drawer; a self-checking wait keeps what the agent saw', () => {
  const held = item({
    status: 'held',
    holdReason: 'no_safe_image',
    lastError: 'there is no image we may upload for this post, and Instagram has no text-only post',
  });
  assert.equal(drawerReasonDetail(held, rowReason(held)), null);
  const waiting = item({ status: 'pending', holdReason: 'site_not_ready', lastError: 'waiting for the site: HTTP 404' });
  assert.equal(drawerReasonDetail(waiting, rowReason(waiting)), 'waiting for the site: HTTP 404');
  const failed = item({ status: 'failed', lastError: 'Facebook refused 123/photos: (#200)' });
  assert.equal(drawerReasonDetail(failed, rowReason(failed)), 'Facebook refused 123/photos: (#200)');
});

test('status badges pair every tint with a glyph and a word', () => {
  assert.deepEqual(queueStatusBadge(item({ status: 'held' })), { tone: 'amber', glyph: '⏸', label: 'Held' });
  assert.equal(queueStatusBadge(item({ status: 'pending', holdReason: 'site_not_ready' })).label, 'Waiting');
  assert.equal(queueStatusBadge(item({ status: 'posted', lastError: 'degraded' })).label, 'Posted, degraded');
  assert.equal(queueStatusBadge(item({ status: 'failed' })).tone, 'red');
});

// ── Selection and the bulk bar ─────────────────────────────────────────────

const rows = [
  item({ id: 'held-1', status: 'held', holdReason: 'no_safe_image' }),
  item({ id: 'held-2', status: 'held', holdReason: 'link_budget_exhausted' }),
  item({ id: 'gate', status: 'pending', holdReason: 'site_not_ready' }),
  item({ id: 'failed-1', status: 'failed' }),
  item({ id: 'queued', status: 'pending' }),
  item({ id: 'posted', status: 'posted' }),
];

test('select-all ticks the held and failed rows, never the one retrying by itself', () => {
  assert.deepEqual(selectableIds(rows), ['held-1', 'held-2', 'failed-1']);
  assert.equal(recoveryAction(rows[2]), null, 'the readiness gate needs nobody');
  assert.equal(recoveryAction(rows[0]), 'release');
  assert.equal(recoveryAction(rows[3]), 'retry');
});

test('the bulk bar counts what is actually ticked', () => {
  const summary = summariseSelection(rows, new Set(['held-1', 'failed-1', 'queued']));
  assert.equal(summary.total, 2, 'a tick on an ineligible row is not counted');
  assert.deepEqual(summary.failed, ['failed-1']);
  assert.deepEqual(summary.held, ['held-1']);
  assert.equal(summariseSelection(rows, new Set()).total, 0, 'nothing is selected at rest');
});

test('a tick on a row that stopped being eligible is dropped', () => {
  const next = [...rows.slice(0, 3), item({ id: 'failed-1', status: 'pending' })];
  assert.deepEqual([...pruneSelection(next, new Set(['held-1', 'failed-1']))], ['held-1']);
});

test('the outcome toast says how many moved and why any did not', () => {
  assert.deepEqual(bulkOutcomeMessage('retry', { updated: ['a', 'b', 'c'], skipped: [] }), {
    tone: 'ok',
    glyph: '✓',
    text: '3 items retried - back in the queue now.',
  });
  const partial = bulkOutcomeMessage('release', { updated: ['a'], skipped: ['b'] });
  assert.equal(partial.tone, 'partial');
  assert.match(partial.text, /1 item released.*1 item skipped \(no longer held/);
  assert.match(bulkOutcomeMessage('retry', { updated: [], skipped: ['a'] }).text, /^Nothing moved\./);
});

test('the disconnect note does not promise that a held item posts on reconnect', () => {
  assert.equal(
    disconnectQueueNote({ pending: 1, held: 0 }),
    '1 queued item stays in the queue and posts if you reconnect.',
  );
  const both = disconnectQueueNote({ pending: 3, held: 2 });
  assert.match(both, /^3 queued items stay in the queue and post if you reconnect\. /);
  assert.match(both, /2 held items stay in the queue, but reconnecting releases nothing/);
  assert.doesNotMatch(disconnectQueueNote({ pending: 0, held: 1 }), /post/);
  assert.equal(disconnectQueueNote({ pending: 0, held: 0 }), '');
});

const isoDay = (iso: string): string => iso.slice(0, 10);

test('the expiry badge carries the tier in its colour and glyph, calm while there is time', () => {
  const ok = tokenBadge(expiring(2000, 'ok'), isoDay);
  assert.deepEqual({ tone: ok?.tone, glyph: ok?.glyph, label: ok?.label }, { tone: 'neutral', glyph: undefined, label: '84d left' });
  assert.deepEqual(tokenBadge(channel(), isoDay), { tone: 'neutral', label: 'never expires', title: 'no expiry reported' });
  const ladder = (['notice', 'warning', 'critical', 'expired'] as const).map((tier) => {
    const badge = tokenBadge(expiring(tier === 'expired' ? -5 : 100, tier), isoDay);
    return [badge?.tone, badge?.glyph];
  });
  assert.deepEqual(ladder, [
    ['blue', 'ⓘ'],
    ['amber', '▲'],
    ['red', '⏱'],
    ['red', '✕'],
  ]);
});

test('the expiry badge names the exact expiry on hover', () => {
  const soon = expiring(20, 'critical');
  assert.equal(tokenBadge(soon, isoDay)?.title, `expires ${isoDay(soon.token.expiresAt ?? '')}`);
  assert.equal(tokenBadge(soon, isoDay)?.label, '20h left');
});

test('only an active channel shows an expiry badge', () => {
  assert.equal(tokenBadge(channel({ status: 'disabled' }), isoDay), null);
  assert.equal(tokenBadge(channel({ status: 'needs_reauth', tokenTier: 'warning' }), isoDay), null);
});

test('a stored token earns the green tick only while the network accepts it', () => {
  assert.deepEqual(credentialBadge(channel()), { tone: 'green', glyph: '✓', label: 'token stored' });
  assert.deepEqual(credentialBadge(channel({ status: 'needs_reauth' })), { tone: 'gray', label: 'token stored' });
  assert.deepEqual(credentialBadge(expiring(-5, 'expired')), { tone: 'gray', label: 'token stored' });
  assert.deepEqual(credentialBadge(channel({ credential: { stored: false, source: null } })), {
    tone: 'red',
    glyph: '✕',
    label: 'no token stored',
  });
});

test('a partial bulk move reads as a warning, a full one as ok', () => {
  const tone = (skipped: string[]) => BULK_OUTCOME_TONE[bulkOutcomeMessage('retry', { updated: ['a'], skipped }).tone];
  assert.equal(tone([]), 'ok');
  assert.equal(tone(['b']), 'warn');
});

test('a bulk confirmation counts what it moves in the words of the action', () => {
  assert.equal(recoveryItems('retry', 1), '1 failed item');
  assert.equal(recoveryItems('release', 2), '2 held items');
});

test('a channel is named by its network and its account name, or its account id without one', () => {
  assert.equal(channelTitle(channel()), 'Facebook · SleekDrops');
  assert.equal(channelTitle(channel({ displayName: '  ' })), 'Facebook · 104857600123');
});

// ── Continue with Facebook ──────────────────────────────────────────────────

test('the callback path is the one the agent registers with Meta', () => {
  // Mirrors apps/agent/src/distribution/metaSignIn.ts, whose test pins the same literal.
  assert.equal(META_CALLBACK_PATH, '/channels/meta-callback');
  assert.equal(offersMetaSignIn('facebook'), true);
  assert.equal(offersMetaSignIn('x'), false);
});

test('a callback with a code and state is a sign-in to finish', () => {
  assert.deepEqual(readMetaCallback({ pathname: META_CALLBACK_PATH, search: '?code=abc&state=xyz' }), {
    kind: 'code',
    code: 'abc',
    state: 'xyz',
  });
});

test('access_denied is a cancelled sign-in, any other error carries Meta\'s words', () => {
  assert.deepEqual(
    readMetaCallback({ pathname: META_CALLBACK_PATH, search: '?error=access_denied&error_reason=user_denied&state=x' }),
    { kind: 'cancelled' },
  );
  assert.equal(SIGN_IN_CANCELLED, 'Sign-in cancelled');
  assert.deepEqual(
    readMetaCallback({ pathname: META_CALLBACK_PATH, search: '?error=server_error&error_description=Try+later' }),
    { kind: 'failed', message: 'Try later' },
  );
  assert.equal(readMetaCallback({ pathname: META_CALLBACK_PATH, search: '?state=only' })?.kind, 'failed');
});

test('any other page is not a callback, whatever its query says', () => {
  assert.equal(readMetaCallback({ pathname: '/', search: '?code=abc&state=xyz' }), null);
  assert.equal(readMetaCallback({ pathname: '/channels', search: '' }), null);
});

// The one redirect parser, read here at the operator's Google callback path.
const GOOGLE_PATH = '/auth/callback';
const NO_CODE = 'Google sent you back without a sign-in code.';
const readGoogle = (search: string, pathname = GOOGLE_PATH) => readOAuthCallback({ pathname, search }, GOOGLE_PATH, NO_CODE);

test('a provider callback carries the code to exchange, and its state when it sent one', () => {
  assert.deepEqual(readGoogle('?code=abc-123'), { kind: 'code', code: 'abc-123', state: null });
  assert.deepEqual(readGoogle('?code=abc&state=xyz'), { kind: 'code', code: 'abc', state: 'xyz' });
});

test('only the flow\'s own path is its callback, even with a code in the query', () => {
  assert.equal(readGoogle('?code=abc', '/'), null);
  assert.equal(readGoogle('?code=abc&state=xyz', META_CALLBACK_PATH), null);
  assert.equal(readGoogle('?code=abc', `${GOOGLE_PATH}/extra`), null);
});

test('a provider error is cancelled for access_denied and otherwise told in its own words', () => {
  assert.deepEqual(readGoogle('?error=access_denied&error_description=denied'), { kind: 'cancelled' });
  assert.deepEqual(readGoogle('?error=server_error&error_description=Unable+to+exchange+external+code'), {
    kind: 'failed',
    message: 'Unable to exchange external code',
  });
  assert.deepEqual(readGoogle('?error=server_error&error_reason=user_denied'), { kind: 'failed', message: 'user_denied' });
  assert.deepEqual(readGoogle('?error=server_error'), { kind: 'failed', message: 'server_error' });
});

test('the admin sign-up hook\'s refusal is told apart from a cancel, whatever error code carries it', () => {
  // Mirrors the message of hook_before_user_created in apps/agent/src/db/migrations/042_admin_sign_up_hook.sql.
  assert.equal(ADMIN_ALLOW_LIST_REFUSAL_MARKER, 'admin_allow_list_refused');
  const refusal = encodeURIComponent('admin_allow_list_refused: this Google account is not on the admin allow-list');
  for (const error of ['access_denied', 'server_error', 'invalid_request']) {
    assert.deepEqual(readGoogle(`?error=${error}&error_code=422&error_description=${refusal}`), { kind: 'not_allowed' }, error);
  }
  assert.deepEqual(readGoogle('?error=access_denied&error_description=allow-list'), { kind: 'cancelled' });
  assert.deepEqual(
    readMetaCallback({ pathname: META_CALLBACK_PATH, search: `?error=access_denied&error_description=${refusal}` }),
    { kind: 'failed', message: 'Meta sent you back without a sign-in code.' },
    'Meta never sends the marker, so its flow has no allow-list outcome',
  );
});

test('a callback with neither a code nor an error fails with the flow\'s wording instead of signing anyone in', () => {
  assert.deepEqual(readGoogle(''), { kind: 'failed', message: NO_CODE });
});

test('the keys-missing note names exactly what is missing', () => {
  assert.equal(
    metaMissingNote(['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET']),
    'Not set on the agent: FACEBOOK_APP_ID and FACEBOOK_APP_SECRET. Set both, then restart it.',
  );
  assert.equal(metaMissingNote(['FACEBOOK_APP_SECRET']), 'Not set on the agent: FACEBOOK_APP_SECRET. Set it, then restart it.');
});

function candidate(overrides: Partial<SignInCandidate> = {}): SignInCandidate {
  return {
    id: 'facebook:104857600123',
    provider: 'facebook',
    externalAccountId: '104857600123',
    displayName: 'SleekDrops',
    canPost: true,
    linkedPageId: null,
    channel: null,
    ...overrides,
  };
}

test('a listed Page is new, connected, due a new token, back for a reconnect or one the operator cannot post to', () => {
  const fresh = candidate();
  const live = candidate({ channel: { id: 'c1', status: 'active', tokenTier: 'ok' } });
  const expiring = candidate({ channel: { id: 'c5', status: 'active', tokenTier: 'warning' } });
  const stale = candidate({ channel: { id: 'c2', status: 'needs_reauth', tokenTier: 'ok' } });
  const gone = candidate({ channel: { id: 'c3', status: 'disabled', tokenTier: 'ok' } });
  const readOnly = candidate({ canPost: false });
  const readOnlyLive = candidate({ canPost: false, channel: { id: 'c6', status: 'active', tokenTier: 'expired' } });

  assert.deepEqual(
    [fresh, live, expiring, stale, gone, readOnly, readOnlyLive].map(candidateState),
    ['available', 'connected', 'replace', 'reconnect', 'reconnect', 'cannot_post', 'connected'],
  );
  assert.deepEqual(
    [fresh, live, expiring, stale, gone, readOnly, readOnlyLive].map(candidatePickable),
    [true, true, true, true, true, false, false],
  );
  assert.equal(candidateBadge(fresh), null);
  assert.equal(candidateBadge(live)?.label, 'Connected');
  assert.equal(candidateBadge(expiring)?.label, 'Replace token');
  assert.equal(candidateBadge(stale)?.label, 'Needs new token');
  assert.equal(candidateBadge(gone)?.label, 'Disconnected');
  assert.equal(candidateBadge(readOnly)?.label, 'Cannot post');
  assert.equal(candidateCheckboxLabel(expiring), 'Facebook Page SleekDrops, replace token');
});

test('the picker opens with the Pages whose token Meta stopped accepting or is running out already ticked', () => {
  const picks = initialPicks([
    candidate({ id: 'a' }),
    candidate({ id: 'b', channel: { id: 'c2', status: 'needs_reauth', tokenTier: 'ok' } }),
    candidate({ id: 'c', canPost: false, channel: { id: 'c3', status: 'needs_reauth', tokenTier: 'ok' } }),
    candidate({ id: 'd', channel: { id: 'c4', status: 'active', tokenTier: 'ok' } }),
    candidate({ id: 'e', channel: { id: 'c5', status: 'active', tokenTier: 'critical' } }),
    candidate({ id: 'f', canPost: false, channel: { id: 'c6', status: 'active', tokenTier: 'expired' } }),
  ]);
  assert.deepEqual([...picks], ['b', 'e']);
});

test('the connected notice warns when some Pages did not connect', () => {
  assert.deepEqual(signInConnectedNotice({ id: 's1', channels: [channel()], failures: [] }), {
    tone: 'ok',
    text: `Connected ${channelTitle(channel())}.`,
  });
  const partial = signInConnectedNotice({
    id: 's1',
    channels: [],
    failures: [{ id: 'facebook:1', displayName: 'Deals', error: 'Meta refused the token.' }],
  });
  assert.equal(partial.tone, 'warn');
  assert.equal(partial.text, 'Nothing was connected. Not connected - Deals: Meta refused the token.');
});


const instagramAccount = (overrides: Partial<SignInCandidate> = {}): SignInCandidate =>
  candidate({
    id: 'instagram:17841405822304914',
    provider: 'instagram',
    externalAccountId: '17841405822304914',
    displayName: 'sleekdrops.au',
    linkedPageId: '104857600123',
    ...overrides,
  });

test('the picker lists each Page with the Instagram account linked to it, and says when there is none', () => {
  const tech = candidate();
  const deals = candidate({ id: 'facebook:104388217750126', externalAccountId: '104388217750126', displayName: 'Deals' });
  const linked = instagramAccount();
  const orphan = instagramAccount({ id: 'instagram:1784', externalAccountId: '1784', linkedPageId: '999' });

  assert.deepEqual(signInPages([tech, linked, deals, orphan]), [
    { page: tech, linked: [linked] },
    { page: deals, linked: [] },
    { page: orphan, linked: [] },
  ]);
  assert.equal(NO_LINKED_ACCOUNT, 'No Instagram professional account linked');
  assert.equal(candidateCheckboxLabel(linked), 'Instagram account sleekdrops.au');
  assert.equal(candidateCheckboxLabel(tech), 'Facebook Page SleekDrops');
  assert.match(candidateBadge(instagramAccount({ canPost: false }))?.title ?? '', /the Page this account is linked to/);
  assert.ok(offersMetaSignIn('instagram'), 'an Instagram account is reconnected through the same sign-in');
  assert.equal(instagramDeclinedNote([]), null);
  assert.equal(
    instagramDeclinedNote(['instagram_basic', 'instagram_content_publish']),
    'No Instagram accounts are listed because Meta was not allowed instagram_basic and instagram_content_publish. To connect one, continue with Facebook again and allow them.',
  );
});

test('an Instagram item is held for its image with no budget to wait out, and its link goes in the caption', () => {
  const instagram = channel({ provider: 'instagram', network: INSTAGRAM_NETWORK, linkBudget: null });
  assert.deepEqual(holdReasonCopy('no_safe_image', instagram), {
    ...HOLD_REASON_COPY.no_safe_image,
    detail:
      'There is no image we may upload for this post, and Instagram has no text-only post. Release it to try making an image again.',
  });
  assert.equal(holdReasonCopy('no_safe_image', channel()), HOLD_REASON_COPY.no_safe_image, 'Facebook keeps its own wording');
  assert.equal(holdReasonCopy('site_not_ready', instagram), HOLD_REASON_COPY.site_not_ready);

  assert.equal(linkFact(INSTAGRAM_NETWORK), 'In the caption as text, with a link in bio cue');
  assert.equal(
    networkLinkNote('instagram', INSTAGRAM_NETWORK),
    'Instagram has no first comment and its captions carry no clickable link, so there is no placement to choose: the article address goes in the caption as text under a link in bio line. A post needs an image we may upload; one without is held for you.',
  );
  assert.equal(placementCell(item({ placement: 'first_comment' }), INSTAGRAM_NETWORK), 'Link in bio');
  assert.equal(placementCell(item({ placement: 'first_comment' }), FACEBOOK_NETWORK), 'First comment');
  assert.equal(captionLength('a'.repeat(262), INSTAGRAM_NETWORK.captionLimit), '262 of 2,200');
  assert.equal(captionLength('👍 ok', 2_200), '4 of 2,200', 'characters, not UTF-16 units');
});

test('the insights table shows the counters the readings carry, or the network\'s before the first one', () => {
  const reading = (counts: Partial<QueueItemDetail['metrics'][number]>): QueueItemDetail['metrics'][number] => ({
    fetched_at: '2026-12-21T08:00:00Z',
    impressions: null,
    clicks: null,
    reactions: null,
    reach: null,
    likes: null,
    comments: null,
    saves: null,
    shares: null,
    ...counts,
  });
  const keys = (columns: ReturnType<typeof insightColumns>) => columns.map((column) => column.label);

  assert.deepEqual(keys(insightColumns([], INSTAGRAM_NETWORK)), ['Reach', 'Likes', 'Comments', 'Saves', 'Shares']);
  assert.deepEqual(keys(insightColumns([], FACEBOOK_NETWORK)), ['Impressions', 'Clicks', 'Reactions']);
  assert.deepEqual(
    keys(insightColumns([reading({ reach: 812, likes: 64, comments: 0, saves: 19, shares: 5 })], INSTAGRAM_NETWORK)),
    ['Reach', 'Likes', 'Comments', 'Saves', 'Shares'],
  );
  assert.deepEqual(
    keys(insightColumns([reading({ impressions: 1200, clicks: 14 }), reading({ reactions: 3 })], FACEBOOK_NETWORK)),
    ['Impressions', 'Clicks', 'Reactions'],
  );
});
