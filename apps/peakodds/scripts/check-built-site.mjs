// Fails the build when a calculator page is missing from dist/, from the
// sitemap, or carries the wrong robots tag. The checks live in
// src/lib/built-site-check.ts; this script reads the finished build for them.
// Run by the build script after astro build.
//
// Env vars (apps/peakodds/.env locally, the deploy workflow in CI), as the
// build read them: PEAKODDS_SITE_URL and PUBLIC_SITE_ENV.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calculatorBuildProblems, sitemapLocs } from '../src/lib/built-site-check.ts';
import { isIndexable } from '../src/lib/site-env.ts';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(APP_ROOT, 'dist');
const SITEMAP_INDEX = 'sitemap-index.xml';

try {
  const envFile = resolve(APP_ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  if (!process.env.PEAKODDS_SITE_URL) throw new Error('PEAKODDS_SITE_URL is not set, so the sitemap cannot be checked.');
  const origin = new URL(process.env.PEAKODDS_SITE_URL);

  const read = (path) => readFileSync(resolve(DIST, `.${path}`), 'utf8');
  const sitemaps = sitemapLocs(read(`/${SITEMAP_INDEX}`)).map((loc) => new URL(loc).pathname);
  const sitemapUrls = new Set(sitemaps.flatMap((path) => sitemapLocs(read(path))));
  // build.format 'file' writes /au/<slug> to dist/au/<slug>.html.
  const page = (path) => {
    const file = resolve(DIST, `.${path}.html`);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  };

  const problems = calculatorBuildProblems({ page, sitemapUrls }, origin, isIndexable(process.env));
  if (problems.length > 0) throw new Error(`The calculator pages are not all published:\n  - ${problems.join('\n  - ')}`);
  console.log('[check-built-site] every calculator page is built, in the sitemap and tagged for robots');
} catch (error) {
  console.error(`\n[check-built-site] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
