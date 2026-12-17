// Cloudflare Pages Function for /go/<slug>: sends a reader to the betting app
// staff attached to that PeakOdds slug. The rule and its telemetry live in
// src/lib/go-redirect.ts, which wrangler bundles in. The links are generated
// into _data/ by scripts/fetch-content.mjs and the analytics settings by
// scripts/generate-function-analytics.mjs before every build; the analytics
// settings are empty outside develop.
import { analyticsConfig } from '../_data/analytics-config.mjs';
import { GO_LINKS } from '../_data/affiliate-links.mjs';
import { serveGoLink } from '../../src/lib/go-redirect.ts';

export function onRequest(context) {
  return serveGoLink({
    method: context.request.method,
    slug: context.params.slug,
    links: GO_LINKS,
    analytics: analyticsConfig,
    clock: Date.now,
    waitUntil: (delivery) => context.waitUntil(delivery),
  });
}
