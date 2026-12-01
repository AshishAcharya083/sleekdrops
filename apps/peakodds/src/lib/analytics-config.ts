// Which DevTeam analytics project this build reports to, if any. Both values
// are build settings (apps/peakodds/.env, or the deploy workflow); a build
// without them has no analytics, and so no consent banner asking about them.

export interface AnalyticsConfig {
  /** The project's ingest key. It ships to every browser, so it is not a secret. */
  readonly key: string;
  /** The ingest origin, such as https://analytics.example.com. */
  readonly host: string;
}

export interface AnalyticsEnv {
  readonly PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY?: string;
  readonly PUBLIC_DEVTEAM_ANALYTICS_HOST?: string;
}

/** The analytics this build reports to, or null when either value is missing or empty. */
export function analyticsConfig(env: AnalyticsEnv): AnalyticsConfig | null {
  const key = env.PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY?.trim() ?? '';
  const host = env.PUBLIC_DEVTEAM_ANALYTICS_HOST?.trim() ?? '';
  if (key === '' || host === '') return null;
  try {
    new URL(host);
  } catch (error) {
    throw new Error(`PUBLIC_DEVTEAM_ANALYTICS_HOST must be an absolute URL, such as https://analytics.example.com; got '${host}'`, {
      cause: error,
    });
  }
  return { key, host };
}
