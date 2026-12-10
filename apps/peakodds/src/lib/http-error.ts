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
