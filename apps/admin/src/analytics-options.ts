/**
 * The release and feedback-control options the analytics client is created
 * with, built from the deploy values the agent writes into the page it serves
 * (read through runtime-env.ts). An empty value is left out rather than sent
 * as an empty string, and an option with nothing left in it is no option at
 * all, so the client is created exactly as an unconfigured panel would create it.
 *
 * Mirrors apps/sleekdrops/src/lib/analytics-options.ts and apps/peakodds/src/lib/analytics-options.ts
 */

/** The release values the agent gave the page. */
export interface ReleaseInput {
  version?: string;
  commit?: string;
}

/** The SDK's `release` option: the version and commit this panel is running. */
export interface ReleaseOption {
  version?: string;
  commit?: string;
}

/** The SDK's `feedbackControl` option: where the environment's feedback audience is read. */
export interface FeedbackControlOption {
  host: string;
}

/** A deploy value with its whitespace trimmed, or undefined when nothing is left. */
function setValue(raw: string | undefined): string | undefined {
  const value = raw?.trim() ?? '';
  return value === '' ? undefined : value;
}

/** The `release` option, or undefined when the page carries neither a version nor a commit. */
export function releaseOption(input: ReleaseInput): ReleaseOption | undefined {
  const version = setValue(input.version);
  const commit = setValue(input.commit);
  if (version === undefined && commit === undefined) return undefined;
  return {
    ...(version === undefined ? {} : { version }),
    ...(commit === undefined ? {} : { commit }),
  };
}

/** The `feedbackControl` option, or undefined - and so no feedback widget - when the page carries no host. */
export function feedbackControlOption(host?: string): FeedbackControlOption | undefined {
  const value = setValue(host);
  return value === undefined ? undefined : { host: value };
}
