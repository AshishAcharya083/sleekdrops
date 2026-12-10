// Which deployment this build is, and whether search engines may index it.
// The develop deploy renders the same pages from the same live content as
// production, so an indexable dev copy would compete with the real site.
//
// Only the exact value 'production' is indexable: an unset, empty or
// misspelled PUBLIC_SITE_ENV builds a preview, so a missing setting fails safe.
//
// Mirrors apps/sleekdrops/src/lib/site-env.ts (deploymentOf). Both sibling
// tests assert the same literal examples.

export type SiteDeployment = 'production' | 'preview';

export interface SiteEnvVars {
  readonly PUBLIC_SITE_ENV?: string;
}

const PRODUCTION = 'production';

/** This build's deployment, from the raw variable. Anything but 'production' is a preview. */
export function deploymentOf(raw: string | undefined): SiteDeployment {
  return (raw ?? '').trim() === PRODUCTION ? 'production' : 'preview';
}

/** Whether crawlers may index what this build publishes: only a production build. */
export function isIndexable(env: SiteEnvVars): boolean {
  return deploymentOf(env.PUBLIC_SITE_ENV) === 'production';
}
