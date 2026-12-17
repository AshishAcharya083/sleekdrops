/**
 * The build-time configuration of the Hera Analytics sink: the ingest key and
 * the host to send to, the deployment policy that decides whether a build may
 * have the sink at all - and the one analytics decision that applies before a
 * visitor has made any.
 *
 * A preview build has the sink whenever it is given a key. A production build
 * has it only when the production switch (`PUBLIC_DEVTEAM_ANALYTICS_PRODUCTION_ENABLED`,
 * set from the `DEVTEAM_ANALYTICS_PRODUCTION_ENABLED` variable of GitHub's
 * production environment) is exactly `true` and both the key and the host are
 * set; otherwise a key supplied to it is discarded. Having the sink is not the
 * same as sending to it: `./analytics` starts the client only for a visitor
 * who saved analytics on under the current consent version.
 *
 * The feedback widget, A/B testing and the `/go` Function telemetry are
 * preview-only, whatever the switch says: the widget screenshots the page,
 * experiments would serve variants to live readers and send their exposures
 * and `exp_*` stamps to GA4, and the Function runs on the server, where the
 * visitor's consent cannot be read.
 *
 * It is a module of its own because it is the one part of `./analytics` that
 * cannot exist outside a Vite build - `import.meta.env` is inlined at build time
 * and does not exist under the bare `node --test` runner. Keeping it behind this
 * boundary is what lets the regression suite import the real analytics module and
 * substitute these values, instead of re-implementing the module's behaviour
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
   * Hera Analytics ingest key (dtp_...). Empty disables the Hera sink. A
   * production build resolves it to empty unless the production switch is on
   * and the host is set too.
   */
  key: string;
  /**
   * Ingest host. A configured preview defaults to the local analytics
   * platform; production has no default and needs its own.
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
   * report to the analytics project. Absent, and so no widget, on production,
   * and when the build has no flags host or no Hera sink.
   */
  feedbackControl?: FeedbackControlOption;
  /**
   * Whether the Pages Functions (the `/go` redirect) may send telemetry with
   * this key. Preview-only: a Function cannot see the visitor's consent.
   */
  functionTelemetry: boolean;
  /**
   * Whether a visitor who opted in to Hera is bucketed into A/B experiments.
   * Preview-only: in production it would change what live readers see and
   * add experiment events and stamps to GA4.
   */
  experiments: boolean;
  /**
   * The GA4 decision in force when the visitor has recorded none. It never
   * starts Hera, which waits for an explicit save (`./consent`
   * `HERA_CONSENT_VERSION`).
   *
   * Always `granted`, on every deployment. Anonymous, aggregate GA4 analytics
   * runs by default - the site is Australian, where first-party analytics does
   * not need a prior opt-in - and the footer's Privacy preferences is the
   * opt-out. A stored opt-out and a GPC/DNT signal still win, in `./analytics`.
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
  /** The production switch; only exactly `true` lets a production build have the sink. */
  productionSwitch?: string;
}

/** The production switch's one value that turns the Hera sink on. */
export const PRODUCTION_SWITCH_ON = 'true';

const LOCAL_HOST = 'http://localhost:6080';

/**
 * Resolve the Hera sink configuration for one deployment: a configured preview
 * has it, and production has it only behind the switch, with a key and a host.
 * The analytics default is granted on every deployment; it applies to GA4 only.
 */
export function resolveAnalyticsEnv(
  deployment: SiteDeployment,
  input: AnalyticsEnvInput,
): AnalyticsEnv {
  const configuredKey = input.key?.trim() ?? '';
  const configuredHost = input.host?.trim() ?? '';
  const preview = deployment === 'preview';
  const enabled = preview
    ? configuredKey !== ''
    : input.productionSwitch === PRODUCTION_SWITCH_ON && configuredKey !== '' && configuredHost !== '';
  const release = releaseOption(input.release ?? {});
  const feedbackControl = enabled && preview ? feedbackControlOption(input.feedbackHost) : undefined;
  return {
    key: enabled ? configuredKey : '',
    host: enabled ? configuredHost || LOCAL_HOST : '',
    ...(release === undefined ? {} : { release }),
    ...(feedbackControl === undefined ? {} : { feedbackControl }),
    functionTelemetry: enabled && preview,
    experiments: enabled && preview,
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
  | 'PUBLIC_DEVTEAM_ANALYTICS_PRODUCTION_ENABLED'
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
    productionSwitch: env?.PUBLIC_DEVTEAM_ANALYTICS_PRODUCTION_ENABLED,
  });
}

const env = import.meta.env as ImportMetaEnv | undefined;

/** This build's analytics configuration. */
export function analyticsEnv(): AnalyticsEnv {
  return analyticsEnvFrom(env);
}
