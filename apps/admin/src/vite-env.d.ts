/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * An agent API on another origin, for a local Vite build only. Unset - as
   * the Dockerfile builds the panel the agent serves - the panel calls the
   * origin that served it.
   */
  readonly VITE_API_BASE?: string;
  /**
   * DevTeam Analytics public ingest key (dtp_...) — must point at the same
   * DevTeam project the website reports to. Empty disables the sink silently.
   */
  readonly VITE_DEVTEAM_ANALYTICS_INGEST_KEY?: string;
  /** DevTeam Analytics ingest host. Empty disables the sink silently. */
  readonly VITE_DEVTEAM_ANALYTICS_HOST?: string;
  /**
   * The release version (`git describe --tags` of the built commit) every
   * event and log line is attributed to. Empty sends no version.
   */
  readonly VITE_DEVTEAM_RELEASE_VERSION?: string;
  /** The built commit's SHA, sent with the release. Empty sends no commit. */
  readonly VITE_DEVTEAM_COMMIT_SHA?: string;
  /**
   * DevTeam flag-delivery host, where the environment's feedback audience -
   * who sees the in-app feedback widget - is read. Empty keeps feedback off.
   */
  readonly VITE_DEVTEAM_FLAGS_HOST?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
