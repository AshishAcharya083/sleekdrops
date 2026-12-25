// @ts-check
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sitemap from '@astrojs/sitemap';
import { defineConfig } from 'astro/config';
import { buildNow } from './src/lib/build-clock.ts';
import { loadPosts } from './src/lib/posts.ts';
import { sitemapLastmods } from './src/lib/sitemap.ts';

const envFile = resolve(dirname(fileURLToPath(import.meta.url)), '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

/** @type {Promise<ReadonlyMap<string, string>> | undefined} */
let lastmodsByPath;
/** Read once, when the sitemap is written after every page is built. */
function lastmods() {
  lastmodsByPath ??= loadPosts().then((posts) => sitemapLastmods(posts, buildNow()));
  return lastmodsByPath;
}

// Static output, uploaded to Cloudflare Pages as a plain build.
export default defineConfig({
  // The origin canonical URLs are built from. Unset, BaseLayout fails the
  // page rather than publish a canonical URL on the wrong host.
  site: process.env.PEAKODDS_SITE_URL || undefined,
  output: 'static',
  // `file` writes au/<slug>.html rather than au/<slug>/index.html, so the URL
  // Cloudflare Pages serves is the slash-less one the canonical tag names
  // instead of a redirect to /au/<slug>/.
  build: { format: 'file' },
  trailingSlash: 'never',
  // Every edition page, each with its lastmod from src/lib/sitemap.ts. / is
  // left out: it only redirects to an edition (functions/index.js).
  integrations: [
    sitemap({
      filter: (page) => new URL(page).pathname !== '/',
      serialize: async (item) => ({ ...item, lastmod: (await lastmods()).get(new URL(item.url).pathname) }),
    }),
  ],
  // Scripts are always emitted as files, never inlined into the page, so the
  // Content-Security-Policy in public/_headers can allow scripts from the
  // site's own origin alone.
  vite: { build: { assetsInlineLimit: 0 } },
});
