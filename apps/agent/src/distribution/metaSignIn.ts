// Connecting social channels by signing in with Meta instead of pasting a token.
//
// A sign-in is three steps, each its own request from the Channels tab:
//
//   1. start - a row in channel_sign_ins with a random state, bound to the site
//      that asked and the redirect address on the panel's own origin, and the
//      Meta dialog address the panel sends the operator to.
//   2. exchange - the panel hands back the code and state Meta returned. The
//      state is used up whatever happens next, the code becomes a long-lived
//      user token and that becomes the Page tokens, which stay on the row as
//      the sign-in's candidates. The reply lists the candidates without them.
//   3. connect - the ticked candidates go through connectChannel exactly as a
//      pasted token does, and the row, tokens included, is deleted.
//
// Every expiry is decided by the database clock, and a row past it is purged.
// A candidate is a provider, an account id, a name and a token: each Page the
// operator manages, and the Instagram professional account linked to it, which
// posts with the Page's token. Another network that Meta's sign-in reaches adds
// candidates in metaCandidates and needs nothing else here or in the routes.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { q } from '../db/pool.js';
import { errorText } from '../lib/errorText.js';
import { createLogger } from '../lib/log.js';
import { ChannelAdminError, connectChannel, isUuid, type ChannelView } from './admin.js';
import { listConnections, redactToken, tokenTier, type TokenTier } from './channels.js';
import {
  createMetaSignInGraph,
  FACEBOOK_PROVIDER,
  type MetaApp,
  type MetaSignInGraph,
} from './providers/facebook.js';
import { INSTAGRAM_PROVIDER } from './providers/instagram.js';
import { PermanentProviderError, type ChannelStatus } from './types.js';

const log = createLogger('distribution');

/** Who an operator signs in with: the values of channel_sign_ins.identity_provider. */
export const SIGN_IN_IDENTITY_PROVIDERS = ['meta'] as const;

export type SignInIdentityProvider = (typeof SIGN_IN_IDENTITY_PROVIDERS)[number];

export function isSignInIdentityProvider(value: unknown): value is SignInIdentityProvider {
  return typeof value === 'string' && (SIGN_IN_IDENTITY_PROVIDERS as readonly string[]).includes(value);
}

const META: SignInIdentityProvider = 'meta';

/** How long a sign-in works for, from the moment it is started. */
export const SIGN_IN_TTL_SECONDS = 600;

/**
 * The fixed path on the panel's origin that Meta sends the operator back to.
 * Mirrors apps/admin/src/channels.ts (META_CALLBACK_PATH).
 */
export const META_CALLBACK_PATH = '/channels/meta-callback';

/**
 * What the Meta dialog asks for. pages_manage_engagement is what puts the link
 * in the first comment, the default placement, so it is asked for with the rest.
 * The instagram_ three read, post to and read the numbers of the Instagram
 * professional account linked to each Page, through that Page's token.
 */
export const META_SIGN_IN_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_manage_engagement',
  'read_insights',
  'business_management',
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_insights',
] as const;

export type MetaSignInScope = (typeof META_SIGN_IN_SCOPES)[number];

/**
 * What posting to the Instagram account linked to a Page takes. Declining any
 * of them still connects Pages: the sign-in just lists no Instagram account.
 */
export const INSTAGRAM_SIGN_IN_SCOPES: readonly MetaSignInScope[] = [
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_insights',
];

/**
 * The permissions a sign-in is refused without. business_management only
 * matters for a Page a business portfolio owns, and the Instagram ones only for
 * an operator connecting an Instagram account, so declining those is allowed.
 */
export const META_REQUIRED_SCOPES: readonly MetaSignInScope[] = META_SIGN_IN_SCOPES.filter(
  (scope) => scope !== 'business_management' && !INSTAGRAM_SIGN_IN_SCOPES.includes(scope),
);

/** The agent settings a Meta sign-in needs, by their environment names. */
export const META_APP_SETTINGS = ['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET'] as const;

export type MetaAppSetting = (typeof META_APP_SETTINGS)[number];

/** The one refusal for a state or sign-in that is unknown, used, expired or another site's. */
export const SIGN_IN_GONE_ERROR =
  'This sign-in has expired, was already used or was started for another site - continue with Facebook again.';

export const SIGN_IN_CANDIDATE_ERROR = 'Choose accounts this sign-in listed and that you can post to.';

/** Why Continue with Facebook cannot start: the settings it is missing. */
export function metaAppMissingMessage(missing: readonly MetaAppSetting[]): string {
  return `Continue with Facebook needs ${missing.join(' and ')} set on the agent.`;
}

/** Why a sign-in that came back without some permission connects nothing. */
export function declinedScopesMessage(declined: readonly string[]): string {
  return (
    `Meta did not grant ${declined.join(', ')}, so nothing was connected. ` +
    'Continue with Facebook again and allow every permission it asks for.'
  );
}

/** An origin the panel is served from, such as https://admin.example.com. */
const originSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  }, 'must be an origin such as https://admin.example.com');

export const metaSignInQuerySchema = z.object({ origin: originSchema });

export const startSignInSchema = z.object({ origin: originSchema }).strict();

export const exchangeSignInSchema = z
  .object({ code: z.string().trim().min(1).max(4096), state: z.string().trim().min(1).max(200) })
  .strict();

export const connectSignInSchema = z
  .object({ candidateIds: z.array(z.string().min(1).max(200)).min(1).max(100) })
  .strict();

export type StartSignInInput = z.infer<typeof startSignInSchema>;
export type ExchangeSignInInput = z.infer<typeof exchangeSignInSchema>;
export type ConnectSignInInput = z.infer<typeof connectSignInSchema>;

/** The Meta app's settings, as config.facebook holds them. */
export type MetaAppConfig = Pick<typeof config.facebook, 'appId' | 'appSecret' | 'graphVersion'>;

/** What a sign-in reaches past this module, for a test to stand in for. */
export interface MetaSignInDeps {
  graph?: MetaSignInGraph;
  app?: MetaAppConfig;
}

/** Whether Continue with Facebook can be offered, and the address to register with Meta. */
export interface MetaSignInStatus {
  available: boolean;
  /** The settings it waits for. Never their values. */
  missing: MetaAppSetting[];
  redirectUri: string;
}

/** A started sign-in: where to send the operator, and until when it works. */
export interface SignInStart {
  id: string;
  authorizeUrl: string;
  expiresAt: string;
}

/**
 * An account a sign-in can connect. Kept on the sign-in row only: `token` is
 * the account's own access token and never leaves the agent.
 */
interface SignInCandidate {
  provider: string;
  externalAccountId: string;
  displayName: string;
  canPost: boolean;
  token: string;
  /** For an account reached through a Page (Instagram), that Page's id. */
  pageId?: string;
}

/** A candidate as the panel's picker shows it. No token. */
export interface CandidateView {
  id: string;
  provider: string;
  externalAccountId: string;
  displayName: string;
  canPost: boolean;
  /** The Facebook Page an Instagram account is linked to; null for a Page itself. */
  linkedPageId: string | null;
  /** This site's channel for the account, when it has one, with how near its token is to expiring. */
  channel: { id: string; status: ChannelStatus; tokenTier: TokenTier } | null;
}

export interface SignInExchange {
  id: string;
  expiresAt: string;
  candidates: CandidateView[];
  /**
   * The Instagram permissions the operator turned down in Meta's dialog. When
   * any is, no Instagram account is listed - which says nothing about whether
   * a Page has one linked.
   */
  instagramDeclined: MetaSignInScope[];
}

/** What a code turned into: the accounts it can connect, and the Instagram permissions it was refused. */
interface MetaListing {
  candidates: SignInCandidate[];
  instagramDeclined: MetaSignInScope[];
}

export interface SignInConnection {
  /** The finished sign-in, whose row and stored tokens are gone. */
  id: string;
  channels: ChannelView[];
  /** Ticked accounts that could not be connected, with the refusal. */
  failures: Array<{ id: string; displayName: string; error: string }>;
}

const metaGraph = createMetaSignInGraph();

function metaApp(deps: MetaSignInDeps): MetaAppConfig {
  return deps.app ?? config.facebook;
}

function missingSettings(app: MetaAppConfig): MetaAppSetting[] {
  return META_APP_SETTINGS.filter((setting) =>
    setting === 'FACEBOOK_APP_ID' ? app.appId.trim() === '' : app.appSecret.trim() === '',
  );
}

/** The redirect address Meta must have registered for a panel served from `origin`. */
export function metaRedirectUri(origin: string): string {
  return `${origin}${META_CALLBACK_PATH}`;
}

export function metaSignInStatus(origin: string, deps: MetaSignInDeps = {}): MetaSignInStatus {
  const missing = missingSettings(metaApp(deps));
  return { available: missing.length === 0, missing, redirectUri: metaRedirectUri(origin) };
}

function authorizeUrl(app: MetaAppConfig, redirectUri: string, state: string): string {
  const url = new URL(`https://www.facebook.com/${app.graphVersion}/dialog/oauth`);
  url.searchParams.set('client_id', app.appId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', META_SIGN_IN_SCOPES.join(','));
  // Asks again for a permission declined last time, which a reconnect needs.
  url.searchParams.set('auth_type', 'rerequest');
  return url.toString();
}

/** Delete every sign-in past its expiry, tokens and all. */
export async function purgeExpiredSignIns(): Promise<number> {
  const rows = await q<{ id: string }>('DELETE FROM channel_sign_ins WHERE expires_at <= now() RETURNING id');
  return rows.length;
}

/** Start a Meta sign-in for `platformId`'s Channels tab. */
export async function startSignIn(
  platformId: string,
  input: StartSignInInput,
  deps: MetaSignInDeps = {},
): Promise<SignInStart> {
  const app = metaApp(deps);
  const missing = missingSettings(app);
  if (missing.length > 0) throw new ChannelAdminError(409, metaAppMissingMessage(missing));
  await purgeExpiredSignIns();

  const state = randomBytes(32).toString('base64url');
  const redirectUri = metaRedirectUri(input.origin);
  const [row] = await q<{ id: string; expires_at: Date }>(
    `INSERT INTO channel_sign_ins (platform_id, identity_provider, state, redirect_uri, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
     RETURNING id, expires_at`,
    [platformId, META, state, redirectUri, SIGN_IN_TTL_SECONDS],
  );
  log.info('meta sign-in started', { platform_id: platformId, channel_sign_in_id: row.id });
  return { id: row.id, authorizeUrl: authorizeUrl(app, redirectUri, state), expiresAt: row.expires_at.toISOString() };
}

/**
 * Turn the code Meta sent back into the accounts it can connect. The state is
 * used up before anything else, so a second exchange of the same one - a
 * replay, a double submit - is refused whatever the first one's outcome.
 */
export async function exchangeSignIn(
  platformId: string,
  input: ExchangeSignInInput,
  deps: MetaSignInDeps = {},
): Promise<SignInExchange> {
  const [signIn] = await q<{ id: string; redirect_uri: string; expires_at: Date }>(
    `UPDATE channel_sign_ins SET exchanged_at = now()
      WHERE state = $1 AND platform_id = $2 AND identity_provider = $3
        AND exchanged_at IS NULL AND expires_at > now()
      RETURNING id, redirect_uri, expires_at`,
    [input.state, platformId, META],
  );
  if (!signIn) throw new ChannelAdminError(409, SIGN_IN_GONE_ERROR);

  let listing: MetaListing;
  try {
    listing = await metaCandidates(input.code, signIn.redirect_uri, deps);
  } catch (err) {
    await q('DELETE FROM channel_sign_ins WHERE id = $1', [signIn.id]);
    log.warn('meta sign-in refused', {
      platform_id: platformId,
      channel_sign_in_id: signIn.id,
      error: err,
    });
    throw err;
  }
  const { candidates, instagramDeclined } = listing;
  await q('UPDATE channel_sign_ins SET candidates = $2::jsonb WHERE id = $1', [
    signIn.id,
    JSON.stringify(candidates),
  ]);
  log.info('meta sign-in exchanged', {
    platform_id: platformId,
    channel_sign_in_id: signIn.id,
    candidates: candidates.length,
  });
  return {
    id: signIn.id,
    expiresAt: signIn.expires_at.toISOString(),
    candidates: await candidateViews(platformId, candidates),
    instagramDeclined,
  };
}

/**
 * The code, then a long-lived user token, then the Pages it manages. Every
 * refusal on the way is the operator's to see, scrubbed of the code, the app
 * secret and every token.
 */
async function metaCandidates(code: string, redirectUri: string, deps: MetaSignInDeps): Promise<MetaListing> {
  const app = metaApp(deps);
  const missing = missingSettings(app);
  if (missing.length > 0) throw new ChannelAdminError(409, metaAppMissingMessage(missing));
  const credentials: MetaApp = { appId: app.appId, appSecret: app.appSecret };
  const graph = deps.graph ?? metaGraph;
  let userToken: string | null = null;
  try {
    userToken = await graph.userToken(code, redirectUri, credentials);
    const granted = new Set(await graph.grantedScopes(userToken));
    const declined = META_REQUIRED_SCOPES.filter((scope) => !granted.has(scope));
    if (declined.length > 0) throw new ChannelAdminError(400, declinedScopesMessage(declined));
    const instagramDeclined = INSTAGRAM_SIGN_IN_SCOPES.filter((scope) => !granted.has(scope));
    const pages = await graph.managedPages(userToken);
    const candidates = pages.flatMap((page) => {
      const pageCandidate: SignInCandidate = {
        provider: FACEBOOK_PROVIDER,
        externalAccountId: page.id,
        displayName: page.name,
        canPost: page.canPost,
        token: page.accessToken,
      };
      if (!page.instagramAccount || instagramDeclined.length > 0) return [pageCandidate];
      // Posted to with the Page's own token, so it can post where the Page can.
      const linkedAccount: SignInCandidate = {
        provider: INSTAGRAM_PROVIDER,
        externalAccountId: page.instagramAccount.id,
        displayName: page.instagramAccount.username,
        canPost: page.canPost,
        token: page.accessToken,
        pageId: page.id,
      };
      return [pageCandidate, linkedAccount];
    });
    return { candidates, instagramDeclined };
  } catch (err) {
    if (err instanceof ChannelAdminError) throw err;
    const message = redactToken(errorText(err), code, app.appSecret, userToken);
    if (err instanceof PermanentProviderError) throw new ChannelAdminError(400, message);
    throw new ChannelAdminError(502, `Meta could not be reached to finish the sign-in: ${message}`);
  }
}

function candidateId(candidate: Pick<SignInCandidate, 'provider' | 'externalAccountId'>): string {
  return `${candidate.provider}:${candidate.externalAccountId}`;
}

async function candidateViews(platformId: string, candidates: SignInCandidate[]): Promise<CandidateView[]> {
  const connections = await listConnections(platformId);
  return candidates.map((candidate) => {
    const channel = connections.find(
      (connection) =>
        connection.provider === candidate.provider &&
        connection.external_account_id === candidate.externalAccountId,
    );
    return {
      id: candidateId(candidate),
      provider: candidate.provider,
      externalAccountId: candidate.externalAccountId,
      displayName: candidate.displayName,
      canPost: candidate.canPost,
      linkedPageId: candidate.pageId ?? null,
      channel: channel ? { id: channel.id, status: channel.status, tokenTier: tokenTier(channel.expires_at) } : null,
    };
  });
}

/**
 * Connect the candidates the operator ticked, each exactly as a pasted token
 * would be: a new channel, or an existing one - a needs_reauth channel among
 * them - brought back with its credential replaced.
 *
 * The sign-in is claimed by deleting it before the first connect, so two
 * submits cannot both connect, and no token is kept whatever the outcome. An
 * account the network or another site refuses is reported beside the ones
 * that connected rather than undoing them.
 */
export async function connectSignIn(
  platformId: string,
  signInId: string,
  input: ConnectSignInInput,
): Promise<SignInConnection> {
  if (!isUuid(signInId)) throw new ChannelAdminError(409, SIGN_IN_GONE_ERROR);
  const live = `id = $1 AND platform_id = $2 AND candidates IS NOT NULL AND expires_at > now()`;
  const [row] = await q<{ candidates: SignInCandidate[] }>(
    `SELECT candidates FROM channel_sign_ins WHERE ${live}`,
    [signInId, platformId],
  );
  if (!row) throw new ChannelAdminError(409, SIGN_IN_GONE_ERROR);

  const wanted = new Set(input.candidateIds);
  const chosen = row.candidates.filter((candidate) => wanted.has(candidateId(candidate)));
  if (chosen.length !== wanted.size || chosen.some((candidate) => !candidate.canPost)) {
    throw new ChannelAdminError(400, SIGN_IN_CANDIDATE_ERROR);
  }
  const claimed = await q(`DELETE FROM channel_sign_ins WHERE ${live} RETURNING id`, [signInId, platformId]);
  if (claimed.length === 0) throw new ChannelAdminError(409, SIGN_IN_GONE_ERROR);

  const outcome: SignInConnection = { id: signInId, channels: [], failures: [] };
  for (const candidate of chosen) {
    try {
      outcome.channels.push(await connectChannel(platformId, { provider: candidate.provider, token: candidate.token }));
    } catch (err) {
      if (!(err instanceof ChannelAdminError)) throw err;
      outcome.failures.push({
        id: candidateId(candidate),
        displayName: candidate.displayName,
        error: redactToken(err.message, candidate.token),
      });
    }
  }
  log.info('meta sign-in accounts connected', {
    platform_id: platformId,
    channel_sign_in_id: signInId,
    connected: outcome.channels.length,
    failed: outcome.failures.length,
  });
  return outcome;
}
