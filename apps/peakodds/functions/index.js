// Cloudflare Pages Function for /: sends each visitor to their edition home.
// The rule lives in src/lib/edition-redirect.ts, which wrangler bundles in.
// Any method but GET and HEAD falls through to the static site.
import { editionRedirect } from '../src/lib/edition-redirect.ts';

export function onRequest(context) {
  const { request } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') return context.next();
  return editionRedirect(request, request.cf?.country);
}
