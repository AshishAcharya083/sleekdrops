/** Types for the build scripts' environment reader in ./script-env.mjs. */

/** The build's environment: trimmed values, with an empty or missing one absent. */
export type ScriptEnv = Readonly<Record<string, string | undefined>>;

/** The environment for these process values, falling back to this .env text for any they leave unset. */
export function scriptEnvFrom(processEnv: Readonly<Record<string, string | undefined>>, dotEnv?: string): ScriptEnv;

/** The build's environment, with the app's .env loaded once per process. */
export function scriptEnv(): ScriptEnv;
