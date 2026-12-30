/** The most of a failed response's body an error message quotes. */
const ERROR_BODY_LIMIT = 300;

/**
 * The error for a non-2xx `response`, naming the service, the operation and
 * the HTTP status, with at most the first ERROR_BODY_LIMIT characters of the
 * body. A body that cannot be read is left out rather than hiding the status.
 */
export async function httpError(service: string, operation: string, response: Response): Promise<Error> {
  const body = await response.text().catch(() => '');
  const excerpt = body.slice(0, ERROR_BODY_LIMIT).trim();
  const status = `${service} ${operation} failed (HTTP ${response.status})`;
  return new Error(excerpt ? `${status}: ${excerpt}` : status);
}

/** Whether `error` is the rejection of a request whose AbortSignal.timeout ran out. */
export function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError';
}

/** The error for a request to `service` that ran out of its `limitMs`, naming both. */
export function timeoutError(service: string, operation: string, limitMs: number, cause: unknown): Error {
  return new Error(`${service} did not answer the ${operation} within ${limitMs} ms`, { cause });
}
