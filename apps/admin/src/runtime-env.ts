/**
 * The deploy values the panel runs with, read from the window.__DEVTEAM_ENV__
 * object the agent writes into index.html from its own environment when it
 * serves the page (apps/agent/src/api/panelHtml.ts). The panel is built inside
 * the agent's image with no deploy values, so nothing here may come from
 * import.meta.env: a value baked in at build time would be empty on every
 * hosted environment.
 *
 * This is the only module that reads window.__DEVTEAM_ENV__
 * (architecture.test.ts holds it to that).
 */

/** The panel's deploy values: each '' when the agent was given none. */
export interface RuntimeEnv {
  analyticsIngestKey: string;
  analyticsHost: string;
  /** DEVTEAM_RELEASE_VERSION, or the commit's first 7 characters when that is empty. */
  releaseVersion: string;
  /** The full commit SHA. */
  commitSha: string;
  flagsHost: string;
  /** SUPABASE_URL: the Supabase project operators sign in through. */
  supabaseUrl: string;
  /** SUPABASE_PUBLISHABLE_KEY: that project's public key, never a secret one. */
  supabasePublishableKey: string;
}

const SHORT_SHA_LENGTH = 7;

/** A value of the injected object, or '' when it is missing or not a string. */
function stringAt(source: unknown, key: string): string {
  if (typeof source !== 'object' || source === null) return '';
  const value: unknown = (source as Record<string, unknown>)[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** What the agent injected into this page; undefined on a page it did not serve, such as Vite's dev server. */
function injectedEnv(): unknown {
  return (globalThis as { __DEVTEAM_ENV__?: unknown }).__DEVTEAM_ENV__;
}

export function runtimeEnv(source: unknown = injectedEnv()): RuntimeEnv {
  const commitSha = stringAt(source, 'DEVTEAM_COMMIT_SHA');
  return {
    analyticsIngestKey: stringAt(source, 'DEVTEAM_ANALYTICS_INGEST_KEY'),
    analyticsHost: stringAt(source, 'DEVTEAM_ANALYTICS_HOST'),
    releaseVersion: stringAt(source, 'DEVTEAM_RELEASE_VERSION') || commitSha.slice(0, SHORT_SHA_LENGTH),
    commitSha,
    flagsHost: stringAt(source, 'DEVTEAM_FLAGS_HOST'),
    supabaseUrl: stringAt(source, 'SUPABASE_URL'),
    supabasePublishableKey: stringAt(source, 'SUPABASE_PUBLISHABLE_KEY'),
  };
}
