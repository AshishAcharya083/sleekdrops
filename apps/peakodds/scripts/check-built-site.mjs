// Fails the build when a production build's PEAKODDS_SITE_URL is a pages.dev
// address, which public/_headers noindexes; when the calculator pages in dist/
// and the sitemap are not the ones data/calculators.ts lists per edition, or
// carry the wrong robots tag, hreflang links, Sections nav state or calculator
// links, when a page in
// the sitemap has no lastmod or lacks what search and link previews read: its
// language, title, description, canonical URL, share tags and image, JSON-LD
// and hreflang links, when a post page's og:image is not its own share image
// on the site's origin, and when any page prints a graphic block as raw JSON
// instead of drawing it. The checks live in src/lib/built-site-check.ts; this
// script reads the finished build for them.
// Run by the build script after astro build and render-share-images.mjs.
//
// Env vars (apps/peakodds/.env locally, the deploy workflow in CI), as the
// build read them: PEAKODDS_SITE_URL and PUBLIC_SITE_ENV.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  calculatorBuildProblems,
  postShareImageProblems,
  productionOriginProblems,
  rawGraphicProblems,
  searchPageProblems,
  sitemapEntries,
  sitemapLocs,
} from '../src/lib/built-site-check.ts';
import { plural } from '../src/lib/format.ts';
import { isIndexable } from '../src/lib/site-env.ts';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(APP_ROOT, 'dist');
const SITEMAP_INDEX = 'sitemap-index.xml';

try {
  const envFile = resolve(APP_ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  if (!process.env.PEAKODDS_SITE_URL) throw new Error('PEAKODDS_SITE_URL is not set, so the sitemap cannot be checked.');
  const origin = new URL(process.env.PEAKODDS_SITE_URL);
  const indexable = isIndexable(process.env);

  const originProblems = productionOriginProblems(origin, indexable);
  if (originProblems.length > 0) throw new Error(originProblems.join('\n'));

  const read = (path) => readFileSync(resolve(DIST, `.${path}`), 'utf8');
  const sitemaps = sitemapLocs(read(`/${SITEMAP_INDEX}`)).map((loc) => new URL(loc).pathname);
  const sitemap = new Map(sitemaps.flatMap((path) => sitemapEntries(read(path))).map(({ loc, lastmod }) => [loc, lastmod]));
  // build.format 'file' writes /au/<slug> to dist/au/<slug>.html.
  const page = (path) => {
    const file = resolve(DIST, `.${path}.html`);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  };
  const hasFile = (path) => existsSync(resolve(DIST, `.${path}`));
  const pagePaths = readdirSync(DIST, { recursive: true })
    .filter((file) => file.endsWith('.html'))
    .map((file) => `/${file.split(sep).join('/').slice(0, -'.html'.length)}`);
  const site = { page, sitemap, hasFile, pagePaths };

  const problems = calculatorBuildProblems(site, origin, indexable);
  if (problems.length > 0) throw new Error(`The calculator pages do not match data/calculators.ts:\n  - ${problems.join('\n  - ')}`);
  console.log('[check-built-site] every calculator page is built on its own editions only, in the sitemap, tagged for robots and hreflang, and linked');

  const searchProblems = searchPageProblems(site, origin);
  if (searchProblems.length > 0) throw new Error(`Some pages in the sitemap are not ready for search:\n  - ${searchProblems.join('\n  - ')}`);
  console.log(
    `[check-built-site] ${plural(sitemap.size, 'sitemap page')} checked: each has a lastmod, its edition's language, title, description, canonical URL, share tags and image, JSON-LD and hreflang links`,
  );

  const shareImageProblems = postShareImageProblems(site, origin);
  if (shareImageProblems.length > 0) throw new Error(`Some post pages share an image that is not their own on ${origin.origin}:\n  - ${shareImageProblems.join('\n  - ')}`);
  console.log(`[check-built-site] every post page shares its own share image on ${origin.origin}`);

  const graphicProblems = rawGraphicProblems(site);
  if (graphicProblems.length > 0) throw new Error(`Some pages print a graphic block as raw text:\n  - ${graphicProblems.join('\n  - ')}`);
  console.log(`[check-built-site] ${plural(pagePaths.length, 'page')} checked: none prints a raw graphic block`);
} catch (error) {
  console.error(`\n[check-built-site] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
