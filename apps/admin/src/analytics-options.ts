/**
 * The release and feedback-control options the analytics client is created
 * with, built from this build's values. A value the build left empty is left
 * out rather than sent as an empty string, and an option with nothing left in
 * it is no option at all, so the client is created exactly as an unconfigured
 * build would create it.
 *
 * Mirrors apps/sleekdrops/src/lib/analytics-options.ts and apps/peakodds/src/lib/analytics-options.ts
 */

/** The release values a build was given, as read from its environment. */
export interface ReleaseInput {
  version?: string;
  commit?: string;
}

/** The SDK's `release` option: the version and commit this build is running. */
export interface ReleaseOption {
  version?: string;
  commit?: string;
}

/** The SDK's `feedbackControl` option: where the environment's feedback audience is read. */
export interface FeedbackControlOption {
  host: string;
}

/** A build value with its whitespace trimmed, or undefined when nothing is left. */
function setValue(raw: string | undefined): string | undefined {
  const value = raw?.trim() ?? '';
  return value === '' ? undefined : value;
}

/** The `release` option, or undefined when the build was given neither a version nor a commit. */
export function releaseOption(input: ReleaseInput): ReleaseOption | undefined {
  const version = setValue(input.version);
  const commit = setValue(input.commit);
  if (version === undefined && commit === undefined) return undefined;
  return {
    ...(version === undefined ? {} : { version }),
    ...(commit === undefined ? {} : { commit }),
  };
}

/** The `feedbackControl` option, or undefined - and so no feedback widget - when the build has no host. */
export function feedbackControlOption(host?: string): FeedbackControlOption | undefined {
  const value = setValue(host);
  return value === undefined ? undefined : { host: value };
}
