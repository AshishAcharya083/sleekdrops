// Cloudflare Pages Function: GET /go/<slug>
//
// Replaces the old static `_redirects` rules for affiliate links. A Function is
// required because the destination depends on the visitor's country
// (request.cf.country) - something a static _redirects file cannot do.
// Pages Functions take precedence over _redirects for matching routes, so this
// is the single owner of /go/*.
//
// Both tables are generated at build time. The analytics config carries an
// ingest key on the develop site only, so the redirect's event and outcome log
// reach DevTeam Analytics there and nowhere else.

import links from '../_data/affiliate-links.mjs';
import { analyticsConfig } from '../_data/analytics-config.mjs';
import { handleRedirect } from '../_lib/redirect.mjs';

export function onRequest(context) {
  return handleRedirect(context, links, analyticsConfig);
}
