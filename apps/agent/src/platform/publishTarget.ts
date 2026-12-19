// Where one platform's site lives: its origin, its repository and what
// rebuilds it. Its posts and affiliate links are not part of it: every
// platform writes those to the pipeline's own database, tagged with its id
// (tools/contentStore.ts). The platform row only names the environment
// variables that hold these (platform/types.ts); this is the one place they
// are read, at the moment a publish needs them. Nothing falls back to another
// platform's value or to a built-in default - a PeakOdds piece with no
// PeakOdds site configured must fail, not rebuild SleekDrops'.
import { q } from '../db/pool.js';
import { baseUrl } from '../lib/baseUrl.js';
import { platformEnvName } from './envName.js';
import { PEAKODDS_PLATFORM_ID } from './peakodds/index.js';
import { listPlatforms, loadPlatform } from './registry.js';
import { DEVELOPMENT_BRANCH, PRODUCTION_BRANCH, type SiteBranch } from './siteBranches.js';
import type { Platform } from './types.js';

export interface ResolvedPublishTarget {
  /** owner/repo the rebuild dispatch is sent to. */
  githubRepo: string;
  /** Origin the site deploys to, with no trailing slash. */
  siteUrl: string;
  /** A deploy hook to POST, or null to send the repository dispatch instead. */
  rebuildHookUrl: string | null;
  /** The event_type of the repository dispatch that rebuilds the site. */
  dispatchEventType: string;
}

/**
 * The credential a repository-dispatch rebuild is fired with. A platform with
 * no rebuildHookEnv rebuilds by dispatch to its own repo; one that names a
 * variable must hold a deploy-hook URL there.
 */
export const DISPATCH_TOKEN_ENV = 'GITHUB_TOKEN';

export class PublishTargetError extends Error {
  constructor(platformId: string, problem: string) {
    super(`publish target for ${platformId}: ${problem}`);
    this.name = 'PublishTargetError';
  }
}

type TargetSource = Pick<Platform, 'id' | 'publishTarget'>;

function required(platform: TargetSource, envName: string): string {
  const value = process.env[envName]?.trim();
  if (!value) throw new PublishTargetError(platform.id, `${envName} is not set`);
  return value;
}

function httpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

// The part a distribution check against the live site needs on its own, so
// that it does not also demand the rebuild credentials. Throws like
// resolvePublishTarget when its variable is missing.
export function resolveSiteTarget(platform: TargetSource): Pick<ResolvedPublishTarget, 'siteUrl'> {
  const envName = platform.publishTarget.siteUrlEnv;
  const siteUrl = baseUrl(required(platform, envName));
  if (!httpUrl(siteUrl)) throw new PublishTargetError(platform.id, `${envName} must be an http(s) URL`);
  return { siteUrl };
}

/**
 * The site's origin, or null while its variable is unset or not an http(s)
 * URL - for showing links, where a missing site must hide only the links,
 * never the platform.
 */
export function configuredSiteUrl(platform: TargetSource): string | null {
  try {
    return resolveSiteTarget(platform).siteUrl;
  } catch (err) {
    if (err instanceof PublishTargetError) return null;
    throw err;
  }
}

/** The variable holding the platform's development site origin, e.g. PEAKODDS_DEV_SITE_URL. */
export const devSiteUrlEnv = (platformId: string): string => platformEnvName(platformId, 'DEV_SITE_URL');

/**
 * The origin of the platform's development copy (the site's develop deploy),
 * or null while its variable is unset or not an http(s) URL. Only ever shown
 * as a link: nothing publishes through it, and nothing guesses it.
 */
export function configuredDevSiteUrl(platform: Pick<Platform, 'id'>): string | null {
  const value = baseUrl(process.env[devSiteUrlEnv(platform.id)] ?? '');
  return httpUrl(value) ? value : null;
}

export interface SiteLink {
  /** The copy's origin with no trailing slash, or null while it is not configured. */
  url: string | null;
  branch: SiteBranch;
}

/** The platform's production and development copies, each with the branch it deploys from. */
export function siteLinks(platform: TargetSource): { production: SiteLink; development: SiteLink } {
  return {
    production: { url: configuredSiteUrl(platform), branch: PRODUCTION_BRANCH },
    development: { url: configuredDevSiteUrl(platform), branch: DEVELOPMENT_BRANCH },
  };
}

/** Read `platform`'s publish target from the environment. Throws PublishTargetError naming the first variable missing. */
export function resolvePublishTarget(platform: TargetSource): ResolvedPublishTarget {
  const ref = platform.publishTarget;
  const githubRepo = required(platform, ref.githubRepoEnv);
  if (!/^[\w.-]+\/[\w.-]+$/.test(githubRepo)) {
    throw new PublishTargetError(platform.id, `${ref.githubRepoEnv} must be owner/repo`);
  }

  const { siteUrl } = resolveSiteTarget(platform);

  let rebuildHookUrl: string | null = null;
  if (ref.rebuildHookEnv === null) {
    required(platform, DISPATCH_TOKEN_ENV);
  } else {
    const hook = required(platform, ref.rebuildHookEnv);
    // Named in the message by variable only: a deploy hook URL is a credential.
    if (!httpUrl(hook)) {
      throw new PublishTargetError(platform.id, `${ref.rebuildHookEnv} must be an http(s) deploy hook URL`);
    }
    rebuildHookUrl = hook;
  }

  return { githubRepo, siteUrl, rebuildHookUrl, dispatchEventType: ref.dispatchEventType };
}

/** The publish target of the platform `platformId`. */
export async function publishTargetFor(platformId: string): Promise<ResolvedPublishTarget> {
  return resolvePublishTarget(await loadPlatform(platformId));
}

/** Read the edition actually published, including for older distribution items. */
export async function siteTargetFor(platformId: string, slug: string): Promise<{ siteUrl: string; edition?: string }> {
  const platform = await loadPlatform(platformId);
  const site = resolveSiteTarget(platform);
  if (platformId !== PEAKODDS_PLATFORM_ID) return site;
  const [post] = await q<{ edition_id: string }>(
    "SELECT edition_id FROM posts WHERE platform_id = $1 AND slug = $2 AND status = 'published'",
    [platformId, slug],
  );
  if (!post || !platform.editions.some(e => e.id === post.edition_id)) {
    throw new PublishTargetError(platformId, 'cannot resolve the published edition for ' + slug);
  }
  return { ...site, edition: post.edition_id };
}

/**
 * The target, refused when another platform's configuration points at the
 * same site. Two brands sharing one is always a misconfiguration - an env var
 * copied from one platform to the other - and publishing through it would put
 * one brand's piece on the other's site. Sharing the database is not: every
 * platform's rows live in the pipeline's own, keyed by its id, and each site
 * build reads only the rows of its own platform_id.
 */
export async function resolveIsolatedPublishTarget(platform: TargetSource): Promise<ResolvedPublishTarget> {
  const target = resolvePublishTarget(platform);
  for (const other of await listPlatforms()) {
    if (other.id === platform.id) continue;
    const otherRef = other.publishTarget;
    const otherSite = baseUrl(process.env[otherRef.siteUrlEnv] ?? '');
    if (otherSite && otherSite === target.siteUrl) {
      throw new PublishTargetError(
        platform.id,
        `${platform.publishTarget.siteUrlEnv} names the same site as ${other.id}'s ${otherRef.siteUrlEnv}`,
      );
    }
  }
  return target;
}
