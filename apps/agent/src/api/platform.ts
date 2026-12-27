/**
 * Platform scoping for the admin API.
 *
 * Every admin call names the one platform it reads and writes through the
 * X-Platform header. There is deliberately no default: a panel that forgot to
 * send it would otherwise quietly operate on whichever brand happened to be
 * first, which is exactly the cross-brand mistake this header exists to rule
 * out.
 */
import type { MiddlewareHandler } from 'hono';
import type { Operator } from '../lib/operatorAccess.js';
import { loadPlatform, UnknownPlatformError } from '../platform/registry.js';
import type { Platform } from '../platform/types.js';
import type { TraceEnv } from './trace.js';

export const PLATFORM_HEADER = 'X-Platform';

/** Hono environment of the admin API: the trace id, the signed-in operator and the request's platform. */
export type ApiEnv = { Variables: TraceEnv['Variables'] & { operator: Operator; platform: Platform } };

export type PlatformLoader = (id: string) => Promise<Platform>;

/** Signs the operator's analytics identity, which is the same on every site. */
export const OPERATOR_SIGNATURE_PATH = '/api/operator-signature';

/** The signed-in operator, the same on every site. */
export const OPERATOR_PATH = '/api/me';

/**
 * Routes that answer without a platform: liveness, the switcher's own list,
 * the signed-in operator and the operator signature the panel asks for before
 * it has chosen a site.
 */
function isPlatformExempt(method: string, path: string): boolean {
  return (
    path === '/api/health' ||
    (method === 'GET' && path === '/api/platforms') ||
    (method === 'GET' && path === OPERATOR_PATH) ||
    (method === 'POST' && path === OPERATOR_SIGNATURE_PATH)
  );
}

export function platformMiddleware(load: PlatformLoader = loadPlatform): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (isPlatformExempt(c.req.method, c.req.path)) return next();
    const id = c.req.header(PLATFORM_HEADER)?.trim() ?? '';
    if (!id) return c.json({ error: `${PLATFORM_HEADER} header is required` }, 400);
    let platform: Platform;
    try {
      platform = await load(id);
    } catch (err) {
      if (err instanceof UnknownPlatformError) return c.json({ error: `unknown platform: ${id}` }, 400);
      throw err;
    }
    c.set('platform', platform);
    return next();
  };
}
