/// <reference path="../.astro/types.d.ts" />

interface ImportMetaEnv {
  /** Which deployment this build is. Only 'production' may be indexed; empty, unset or anything else builds a noindexed preview. */
  readonly PUBLIC_SITE_ENV?: string;
  /** The DevTeam analytics ingest key. Empty or unset: no analytics, and no consent banner. */
  readonly PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY?: string;
  /** The DevTeam analytics ingest origin. Empty or unset: no analytics, and no consent banner. */
  readonly PUBLIC_DEVTEAM_ANALYTICS_HOST?: string;
}
