// Cloudflare Pages Function for /go/<slug>: sends a reader to the betting app
// staff attached to that PeakOdds slug. The rule lives in
// src/lib/go-redirect.ts, which wrangler bundles in; the links are generated
// into _data/ by scripts/fetch-content.mjs before every build.
import { GO_LINKS } from '../_data/affiliate-links.mjs';
import { goRedirect } from '../../src/lib/go-redirect.ts';

export function onRequest(context) {
  return goRedirect(context.request.method, context.params.slug, GO_LINKS, new Date());
}
