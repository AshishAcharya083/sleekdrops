/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * An agent API on another origin, for a local Vite build only. Unset - as
   * the Dockerfile builds the panel the agent serves - the panel calls the
   * origin that served it.
   */
  readonly VITE_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
