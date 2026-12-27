// The admin portal's page as this agent serves it. The panel is built inside
// the agent's image with no deploy values, so the ones it needs are written
// into its index.html at request time, from this process's environment, as
// window.__DEVTEAM_ENV__ (read in apps/admin/src/runtime-env.ts).
//
// Only browser-safe values belong here: the ingest key is the browser-shipped
// one, and the Supabase publishable key is the one the panel signs operators in
// with. The server key, the feedback identity secret and the Supabase
// service-role key are never part of it.
import { config } from '../config.js';

/** window.__DEVTEAM_ENV__: every value a string, '' when unset. */
export interface PanelEnv {
  DEVTEAM_ANALYTICS_INGEST_KEY: string;
  DEVTEAM_ANALYTICS_HOST: string;
  DEVTEAM_RELEASE_VERSION: string;
  DEVTEAM_COMMIT_SHA: string;
  DEVTEAM_FLAGS_HOST: string;
  SUPABASE_URL: string;
  SUPABASE_PUBLISHABLE_KEY: string;
}

export function panelEnv(): PanelEnv {
  return {
    DEVTEAM_ANALYTICS_INGEST_KEY: config.adminPortal.analyticsIngestKey,
    DEVTEAM_ANALYTICS_HOST: config.telemetry.analyticsHost,
    DEVTEAM_RELEASE_VERSION: config.telemetry.releaseVersion,
    DEVTEAM_COMMIT_SHA: config.telemetry.commitSha,
    DEVTEAM_FLAGS_HOST: config.adminPortal.flagsHost,
    SUPABASE_URL: config.supabase.url,
    SUPABASE_PUBLISHABLE_KEY: config.supabase.publishableKey,
  };
}

/**
 * JSON that cannot end the <script> it sits in or open an HTML comment:
 * `<`, `>` and `&` are written as \u escapes, which JSON reads back unchanged,
 * and so are the two line separators older JavaScript parsers reject.
 */
function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** The panel's index.html with its environment set ahead of its first script in <head>. */
export function injectPanelEnv(html: string, env: PanelEnv): string {
  const headEnd = html.indexOf('</head>');
  if (headEnd === -1) throw new Error('the admin panel index.html has no </head> to put its environment before');
  const firstScript = html.slice(0, headEnd).indexOf('<script');
  const at = firstScript === -1 ? headEnd : firstScript;
  const script = `<script>window.__DEVTEAM_ENV__=${scriptSafeJson(env)};</script>`;
  return `${html.slice(0, at)}${script}${html.slice(at)}`;
}
