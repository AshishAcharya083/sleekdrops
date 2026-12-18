// A setting the agent needs and does not have. No retry supplies it, so
// pipeline/failures.ts classifies it by class as a failure for the operator.

export class MissingConfigError extends Error {
  override readonly name = 'MissingConfigError';

  /** `setting` is the environment variable or stored setting that is missing. */
  constructor(
    readonly setting: string,
    consequence: string,
  ) {
    super(`${setting} is not set - ${consequence}`);
  }
}
