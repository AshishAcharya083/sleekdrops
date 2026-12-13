/**
 * Identifying the operator with the signature the agent makes for their id,
 * so feedback from this panel can be told apart from a forged identity. A
 * signature the agent cannot give - no signing secret, a rejected token, an
 * unreachable agent - never stops identification: the panel then identifies
 * without one, after one warn line on top of the request's own outcome line.
 *
 * Pure apart from what it is handed, so it is unit-tested in isolation
 * (operator-identity.test.ts); analytics.ts wires it to the SDK and api.ts.
 */

/** Asks the agent for the signature of an operator id. */
export type OperatorSigner = (operatorId: string) => Promise<string>;

export interface IdentifyOptions {
  userSignature: string;
}

export interface OperatorIdentityDeps {
  sign: OperatorSigner;
  identify: (operatorId: string, traits?: undefined, options?: IdentifyOptions) => void;
  warn: (message: string, attributes: Record<string, unknown>) => void;
  report: (error: unknown) => void;
}

export const UNSIGNED_IDENTITY_MESSAGE = 'operator identified without a signature';

/** Identify `operatorId`, signed when the agent signs it. Resolves whether it was. */
export async function identifySigned(operatorId: string, deps: OperatorIdentityDeps): Promise<boolean> {
  let userSignature: string;
  try {
    userSignature = await deps.sign(operatorId);
  } catch (error) {
    deps.warn(UNSIGNED_IDENTITY_MESSAGE, { operation: 'operator_identify', outcome: 'unsigned' });
    deps.report(error);
    deps.identify(operatorId);
    return false;
  }
  deps.identify(operatorId, undefined, { userSignature });
  return true;
}
