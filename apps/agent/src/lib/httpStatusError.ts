// The agent's one error for a non-2xx answer from an outbound HTTP call
// ([code.outbound-http]): the service, the operation, the status and a short,
// caught read of the body, so a row or a log says what failed and why.
import { excerpt } from './excerpt.js';

const ERROR_BODY_CHARS = 300;

export class HttpStatusError extends Error {
  override readonly name = 'HttpStatusError';

  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function httpStatusError(service: string, operation: string, res: Response): Promise<HttpStatusError> {
  return httpStatusErrorOf(service, operation, res.status, await res.text().catch(() => ''));
}

export function httpStatusErrorOf(service: string, operation: string, status: number, text: string): HttpStatusError {
  const body = excerpt(text, ERROR_BODY_CHARS);
  return new HttpStatusError(`${service} ${operation} failed (HTTP ${status})${body ? `: ${body}` : ''}`, status);
}
