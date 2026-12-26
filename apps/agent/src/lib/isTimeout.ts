/** Whether a call failed because its AbortSignal.timeout ran out. */
export function isTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === 'TimeoutError';
}
