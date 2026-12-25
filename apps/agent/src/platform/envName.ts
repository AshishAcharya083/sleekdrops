// The one naming scheme for a platform's per-deployment environment variables
// ([agent.platform-env-names]): <PLATFORM_ID>_<PURPOSE>, upper snake case, as
// migration 020 builds PEAKODDS_CONTENT_DATABASE_URL in SQL.

/** `platformEnvName('peakodds', 'DEV_SITE_URL')` is `PEAKODDS_DEV_SITE_URL`. */
export function platformEnvName(platformId: string, purpose: string): string {
  return `${platformId.replace(/-/g, '_').toUpperCase()}_${purpose}`;
}
