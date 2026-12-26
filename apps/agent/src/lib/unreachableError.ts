/** The error for a call that a service never answered. fetch says only "fetch failed", and its cause says why. */
export function unreachableError(service: string, err: unknown): Error {
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause : err;
  const code = cause instanceof Error && 'code' in cause ? String(cause.code) : '';
  const reason = cause instanceof Error ? cause.message || code || cause.name : String(cause);
  return new Error(`${service} could not be reached: ${reason}`, { cause: err });
}
