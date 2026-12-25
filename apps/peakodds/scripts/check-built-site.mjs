// Fails the build when the calculator pages in dist/ and the sitemap are not
// the ones data/calculators.ts lists per edition, or carry the wrong robots
// tag, hreflang links, Sections nav state or calculator links, when a post
// page names no og:image or one the build does not hold, and when any page
// prints a graphic block as raw JSON instead of drawing it. The checks live in
// src/lib/built-site-check.ts; this script reads the finished build for them.
// Run by the build script after astro build and render-share-images.mjs.
//
// Env vars (apps/peakodds/.env locally, the deploy workflow in CI), as the
// build read them: PEAKODDS_SITE_URL and PUBLIC_SITE_ENV.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { editionHref } from '../src/data/editions.ts';
import { calculatorBuildProblems, rawGraphicProblems, shareImageProblems, sitemapLocs } from '../src/lib/built-site-check.ts';
import { plural } from '../src/lib/format.ts';
import { CONTENT_CACHE_FILE, loadPosts } from '../src/lib/posts.ts';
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
  const hasFile = (path) => existsSync(resolve(DIST, `.${path}`));
  const pagePaths = readdirSync(DIST, { recursive: true })
    .filter((file) => file.endsWith('.html'))
    .map((file) => `/${file.split(sep).join('/').slice(0, -'.html'.length)}`);
  const site = { page, sitemapUrls, hasFile, pagePaths };

  const problems = calculatorBuildProblems(site, origin, isIndexable(process.env));
  if (problems.length > 0) throw new Error(`The calculator pages do not match data/calculators.ts:\n  - ${problems.join('\n  - ')}`);
  console.log('[check-built-site] every calculator page is built on its own editions only, in the sitemap, tagged for robots and hreflang, and linked');

  const posts = await loadPosts(resolve(APP_ROOT, CONTENT_CACHE_FILE));
  const postPaths = posts.map((post) => editionHref(post.editionId, post.slug));
  const shareProblems = shareImageProblems(site, postPaths, origin);
  if (shareProblems.length > 0) throw new Error(`Some post pages do not name a share image the build holds:\n  - ${shareProblems.join('\n  - ')}`);
  console.log(`[check-built-site] ${plural(postPaths.length, 'post page')} checked: each names an og:image the build holds`);

  const graphicProblems = rawGraphicProblems(site);
  if (graphicProblems.length > 0) throw new Error(`Some pages print a graphic block as raw text:\n  - ${graphicProblems.join('\n  - ')}`);
  console.log(`[check-built-site] ${plural(pagePaths.length, 'page')} checked: none prints a raw graphic block`);
} catch (error) {
  console.error(`\n[check-built-site] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
