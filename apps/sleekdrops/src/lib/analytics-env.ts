/**
 * The build-time configuration of the DevTeam analytics sink: the ingest key and
 * the host to send to, plus the deployment policy that keeps the sink out of
 * production - and the one analytics decision that applies before a visitor has
 * made any: on.
 *
 * It is a module of its own because it is the one part of `./analytics` that
 * cannot exist outside a Vite build - `import.meta.env` is inlined at build time
 * and does not exist under the bare `node --test` runner. Keeping it behind this
 * boundary is what lets the regression suite import the real analytics module and
 * substitute these two values, instead of re-implementing the module's behaviour
 * in order to test it.
 *
 * Read lazily rather than captured in module constants, so a substituted value
 * applies however the module was loaded.
 */

import { deploymentOf, type SiteDeployment } from './site-env.ts';
import type { ConsentStatus } from './consent.ts';
import {
  feedbackControlOption,
  releaseOption,
  type FeedbackControlOption,
  type ReleaseInput,
  type ReleaseOption,
} from './analytics-options.ts';

export interface AnalyticsEnv {
  /**
   * DevTeam Analytics ingest key (dtp_...). Empty disables the DevTeam sink;
   * production always resolves this to empty even if one is supplied.
   */
  key: string;
  /**
   * Ingest host. Defaults to the local analytics platform for a configured
   * non-production build.
   */
  host: string;
  /**
   * The version and commit this build is running, which every event and log
   * line is attributed to. Absent when the build was given neither.
   */
  release?: ReleaseOption;
  /**
   * Where the SDK reads the environment's feedback audience, which decides
   * whether this visitor sees the in-app feedback widget - a floating button
   * that screenshots the page, lets the visitor annotate it and sends the
   * report to the analytics project. Absent, and so no widget, when the build
   * has no flags host or no DevTeam sink.
   */
  feedbackControl?: FeedbackControlOption;
  /**
   * The analytics decision in force when the visitor has recorded none.
   *
   * Always `granted`, on every deployment. Anonymous, aggregate analytics runs
   * by default - the site is Australian, where first-party analytics does not
   * need a prior opt-in - and the footer's Privacy preferences is the opt-out. A
   * stored opt-out and a GPC/DNT signal still win, in `./analytics`.
   *
   * It is a field rather than a constant because it once was not: between
   * 2026-09-12 and this change production resolved it to `denied`, which meant
   * gtag.js loaded only for the handful of visitors who opened the footer
   * dialog and switched analytics on. The GA4 property read as receiving no data
   * from that day, while every build looked healthy. Which sinks a build has is
   * separate configuration (the key above, `PUBLIC_GA4_ID`); an unconfigured
   * build with analytics "on" simply sends nothing anywhere.
   */
  defaultConsent: ConsentStatus;
}

export interface AnalyticsEnvInput {
  key?: string;
  host?: string;
  release?: ReleaseInput;
  feedbackHost?: string;
}

const LOCAL_HOST = 'http://localhost:6080';

/**
 * Resolve the DevTeam sink configuration for one deployment.
 *
 * Production refuses the sink even if a key is supplied accidentally. The
 * analytics default is granted on every deployment; an explicit stored opt-out
 * and browser privacy signals are still enforced by analytics.ts.
 */
export function resolveAnalyticsEnv(
  deployment: SiteDeployment,
  input: AnalyticsEnvInput,
): AnalyticsEnv {
  const configuredKey = input.key?.trim() ?? '';
  const enabled = deployment === 'preview' && configuredKey !== '';
  const release = releaseOption(input.release ?? {});
  const feedbackControl = enabled ? feedbackControlOption(input.feedbackHost) : undefined;
  return {
    key: enabled ? configuredKey : '',
    host: enabled ? input.host?.trim() || LOCAL_HOST : '',
    ...(release === undefined ? {} : { release }),
    ...(feedbackControl === undefined ? {} : { feedbackControl }),
    defaultConsent: 'granted',
  };
}

/** The build values the analytics configuration is resolved from. */
export type AnalyticsBuildEnv = Pick<
  ImportMetaEnv,
  | 'PUBLIC_SITE_ENV'
  | 'PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY'
  | 'PUBLIC_DEVTEAM_ANALYTICS_HOST'
  | 'PUBLIC_DEVTEAM_RELEASE_VERSION'
  | 'PUBLIC_DEVTEAM_COMMIT_SHA'
  | 'PUBLIC_DEVTEAM_FLAGS_HOST'
>;

/**
 * The analytics configuration a build with these values resolves to. The
 * browser bundle reads them from `import.meta.env`; the Pages Functions' build
 * step (`./function-analytics-config.ts`) passes the same values from the
 * build's environment, so both halves go through the one gate.
 */
export function analyticsEnvFrom(env: AnalyticsBuildEnv | undefined): AnalyticsEnv {
  return resolveAnalyticsEnv(deploymentOf(env?.PUBLIC_SITE_ENV), {
    key: env?.PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY,
    host: env?.PUBLIC_DEVTEAM_ANALYTICS_HOST,
    release: {
      version: env?.PUBLIC_DEVTEAM_RELEASE_VERSION,
      commit: env?.PUBLIC_DEVTEAM_COMMIT_SHA,
    },
    feedbackHost: env?.PUBLIC_DEVTEAM_FLAGS_HOST,
  });
}

const env = import.meta.env as ImportMetaEnv | undefined;

/** This build's analytics configuration. */
export function analyticsEnv(): AnalyticsEnv {
  return analyticsEnvFrom(env);
}
