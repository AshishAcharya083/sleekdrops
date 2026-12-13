// The signature the admin portal passes to its analytics identify() call, so
// the operator's feedback identity can be told apart from a forged one: the
// lowercase hex HMAC-SHA256 of the exact operator id, keyed with the
// environment's DEVTEAM_FEEDBACK_IDENTITY_SECRET. The secret never leaves the
// agent; only the signature does.
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';

/**
 * The panel's operator id: a UUID, or an `op-` id where crypto.randomUUID is
 * missing. The id is signed exactly as sent, so nothing here trims or rewrites it.
 * Any other field is dropped: it changes nothing about the signature.
 */
export const operatorSignatureRequestSchema = z
  .object({
    operator_id: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'letters, digits, hyphens and underscores only'),
  });

export type OperatorSignatureRequest = z.infer<typeof operatorSignatureRequestSchema>;

export interface OperatorSignature {
  operator_id: string;
  /** 64 lowercase hex characters. */
  signature: string;
}

export const FEEDBACK_IDENTITY_UNCONFIGURED_ERROR =
  'operator signing is off: DEVTEAM_FEEDBACK_IDENTITY_SECRET is not set';

/** An operator id this agent cannot sign, with the status the API answers it with. */
export class OperatorSignatureError extends Error {
  readonly status: 503;

  constructor(message: string) {
    super(message);
    this.name = 'OperatorSignatureError';
    this.status = 503;
  }
}

export interface OperatorSignatureDeps {
  /** The signing secret; the environment's unless a test supplies one. */
  secret?: string;
}

/** HMAC-SHA256 of the UTF-8 id, as lowercase hex. */
export function hmacHex(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

/** Sign an operator id, or refuse when this environment has no signing secret. */
export function signOperator(
  { operator_id }: OperatorSignatureRequest,
  { secret = config.adminPortal.feedbackIdentitySecret }: OperatorSignatureDeps = {},
): OperatorSignature {
  if (secret === '') throw new OperatorSignatureError(FEEDBACK_IDENTITY_UNCONFIGURED_ERROR);
  return { operator_id, signature: hmacHex(secret, operator_id) };
}
