// Which DevTeam analytics project this build reports to, if any, and what the
// client is created with. Every value is a build setting (apps/peakodds/.env,
// or the deploy workflow); a build without the key and host has no analytics,
// and so no consent banner asking about them.
import {
  feedbackControlOption,
  releaseOption,
  type FeedbackControlOption,
  type ReleaseOption,
} from './analytics-options.ts';

export interface AnalyticsConfig {
  /** The project's ingest key. It ships to every browser, so it is not a secret. */
  readonly key: string;
  /** The ingest origin, such as https://analytics.example.com. */
  readonly host: string;
  /** The version and commit this build reports; absent when the build was given neither. */
  readonly release?: ReleaseOption;
  /** Where the feedback audience is read; absent, and so no feedback control, without a flags host. */
  readonly feedbackControl?: FeedbackControlOption;
}

export interface AnalyticsEnv {
  readonly PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY?: string;
  readonly PUBLIC_DEVTEAM_ANALYTICS_HOST?: string;
  readonly PUBLIC_DEVTEAM_FLAGS_HOST?: string;
  readonly PUBLIC_DEVTEAM_RELEASE_VERSION?: string;
  readonly PUBLIC_DEVTEAM_COMMIT_SHA?: string;
}

/**
 * The analytics this build reports to, or null when the key or host is missing
 * or empty. A host or flags host that is set but is not an absolute URL fails
 * the build rather than sending nowhere.
 */
export function analyticsConfig(env: AnalyticsEnv): AnalyticsConfig | null {
  const feedbackControl = feedbackControlOption(env.PUBLIC_DEVTEAM_FLAGS_HOST);
  if (feedbackControl) requireAbsoluteUrl('PUBLIC_DEVTEAM_FLAGS_HOST', feedbackControl.host, 'https://flags.example.com');
  const key = env.PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY?.trim() ?? '';
  const host = env.PUBLIC_DEVTEAM_ANALYTICS_HOST?.trim() ?? '';
  if (key === '' || host === '') return null;
  requireAbsoluteUrl('PUBLIC_DEVTEAM_ANALYTICS_HOST', host, 'https://analytics.example.com');
  const release = releaseOption({ version: env.PUBLIC_DEVTEAM_RELEASE_VERSION, commit: env.PUBLIC_DEVTEAM_COMMIT_SHA });
  return {
    key,
    host,
    ...(release ? { release } : {}),
    ...(feedbackControl ? { feedbackControl } : {}),
  };
}

function requireAbsoluteUrl(name: string, value: string, example: string): void {
  try {
    new URL(value);
  } catch (error) {
    throw new Error(`${name} must be an absolute URL, such as ${example}; got '${value}'`, { cause: error });
  }
}
