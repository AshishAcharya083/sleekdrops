/// <reference path="../.astro/types.d.ts" />

interface ImportMetaEnv {
  /** Which deployment this build is. Only 'production' may be indexed; empty, unset or anything else builds a noindexed preview. */
  readonly PUBLIC_SITE_ENV?: string;
  /** Optional Google Analytics measurement ID for the public site. */
  readonly PUBLIC_GA4_ID?: string;
  /** The DevTeam analytics ingest key. Empty or unset disables the DevTeam SDK. */
  readonly PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY?: string;
  /** The DevTeam analytics ingest origin. Empty or unset disables the DevTeam SDK. */
  readonly PUBLIC_DEVTEAM_ANALYTICS_HOST?: string;
  /** Where the analytics feedback control reads who may see it. Empty or unset: no feedback control; page views, errors and events still run. Set but not an absolute URL: the build fails. */
  readonly PUBLIC_DEVTEAM_FLAGS_HOST?: string;
  /** The release version analytics reports, the built commit's `git describe --tags`. Empty or unset: no version is sent. */
  readonly PUBLIC_DEVTEAM_RELEASE_VERSION?: string;
  /** The commit analytics reports. Empty or unset: no commit is sent. */
  readonly PUBLIC_DEVTEAM_COMMIT_SHA?: string;
}
