// Cloudflare Pages Function for /: sends each visitor to their edition home.
// The rule and its outcome log line live in src/lib/edition-redirect.ts, which
// wrangler bundles in; the analytics settings are generated into _data/ by
// scripts/generate-function-analytics.mjs, and are empty outside develop.
// Any method but GET and HEAD falls through to the static site.
import { analyticsConfig } from './_data/analytics-config.mjs';
import { serveEditionRedirect } from '../src/lib/edition-redirect.ts';

export function onRequest(context) {
  const { request } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') return context.next();
  return serveEditionRedirect({
    request,
    country: request.cf?.country,
    analytics: analyticsConfig,
    clock: Date.now,
    waitUntil: (delivery) => context.waitUntil(delivery),
  });
}
