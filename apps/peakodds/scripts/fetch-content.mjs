// Copies PeakOdds' published posts, affiliate links and Advertising settings
// from the shared Supabase project. The posts go to .content-cache/posts.json,
// where src/lib/posts.ts reads them during the build. The links go to the
// generated functions/_data/affiliate-links.mjs, which functions/go/[slug].js
// serves /go/<slug> from, and with the settings to .content-cache/offers.json,
// where src/lib/offers.ts reads the offers. Each post's AI art (its
// frontmatter heroImage) is copied onto the site's own domain under
// public/art/<edition>/<slug>.<ext>, recorded in .content-cache/post-art.json
// for src/lib/posts.ts; a post whose art cannot be copied keeps its sport
// glyph and the build carries on. Run by the dev and prebuild scripts; safe
// to re-run.
//
// Env vars (apps/peakodds/.env locally, repository variables in CI), the same
// ones the SleekDrops build reads:
//   SUPABASE_URL              - https://<project-ref>.supabase.co
//   SUPABASE_PUBLISHABLE_KEY  - the project's publishable key

import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  AFFILIATE_LINKS_MODULE_FILE,
  affiliateLinksModuleSource,
  isGeneratedAffiliateLinksModule,
} from '../src/lib/affiliate-links-module.ts';
import { contentSourceFromEnv } from '../src/lib/data-api.ts';
import { fetchAdvertising } from '../src/lib/fetch-advertising.ts';
import { fetchAffiliateLinks } from '../src/lib/fetch-affiliate-links.ts';
import { fetchPublishedPosts } from '../src/lib/fetch-published-posts.ts';
import { OFFERS_CACHE_FILE } from '../src/lib/offers.ts';
import { copyPostArt, POST_ART_DIR, POST_ART_MANIFEST_FILE } from '../src/lib/post-art.ts';
import { CONTENT_CACHE_FILE, parsePostRows } from '../src/lib/posts.ts';
import { unresolvedGoLinks } from '../src/lib/unresolved-go-links.ts';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = resolve(APP_ROOT, 'public');
const ART_DIR = resolve(PUBLIC_DIR, POST_ART_DIR);

try {
  const envFile = resolve(APP_ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const source = contentSourceFromEnv(process.env);

  // Removed up front, so a run that fails below never leaves the last build's
  // links behind for the redirect.
  const linksModule = resolve(APP_ROOT, AFFILIATE_LINKS_MODULE_FILE);
  await removeGeneratedLinksModule(linksModule);

  const [rows, links, advertising] = await Promise.all([
    fetchPublishedPosts(source),
    fetchAffiliateLinks(source),
    fetchAdvertising(source),
  ]);
  // Checked here as well as in the build so a post with no edition, or an
  // unknown one, stops the deploy before Astro starts, naming the post.
  const posts = parsePostRows(rows);
  const unresolved = unresolvedGoLinks(posts, links);
  if (unresolved.length > 0) {
    throw new Error(`A published post links a /go/ slug PeakOdds cannot resolve:\n  - ${unresolved.join('\n  - ')}`);
  }

  const cacheFile = resolve(APP_ROOT, CONTENT_CACHE_FILE);
  await mkdir(dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, JSON.stringify(rows), 'utf8');
  console.log(`[fetch-content] wrote ${CONTENT_CACHE_FILE} (published posts: ${posts.length})`);

  const offersFile = resolve(APP_ROOT, OFFERS_CACHE_FILE);
  await writeFile(offersFile, JSON.stringify({ links, advertising }), 'utf8');
  console.log(`[fetch-content] wrote ${OFFERS_CACHE_FILE} (open spaces: ${advertising.open_spaces})`);

  await mkdir(dirname(linksModule), { recursive: true });
  await writeFile(linksModule, affiliateLinksModuleSource(links), 'utf8');
  console.log(`[fetch-content] wrote ${AFFILIATE_LINKS_MODULE_FILE} (affiliate links: ${links.length})`);

  // Emptied first, so the art of a post taken down never stays on the site.
  await rm(ART_DIR, { recursive: true, force: true });
  const art = await copyPostArt(posts, { measure: pictureSize, write: writeArt, warn: (line) => console.warn(`[fetch-content] ${line}`) });
  await writeFile(resolve(APP_ROOT, POST_ART_MANIFEST_FILE), JSON.stringify(art), 'utf8');
  const withArt = posts.filter((post) => post.heroImage !== null).length;
  console.log(`[fetch-content] wrote ${POST_ART_MANIFEST_FILE} (art copied for ${Object.keys(art).length} of ${withArt} posts with art)`);
} catch (error) {
  console.error(`\n[fetch-content] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

/** Deletes the module a previous run wrote; refuses to touch a file this script did not write. */
async function removeGeneratedLinksModule(file) {
  if (!existsSync(file)) return;
  if (!isGeneratedAffiliateLinksModule(await readFile(file, 'utf8'))) {
    throw new Error(
      `${AFFILIATE_LINKS_MODULE_FILE} was not written by this script, so it is left alone. ` +
        'Move it out of the way and run the build again.',
    );
  }
  await rm(file);
}

/** A picture's size in pixels; rejects bytes sharp cannot read as a picture. */
async function pictureSize(bytes) {
  const { width, height } = await sharp(bytes).metadata();
  if (!width || !height) throw new Error('the downloaded file has no picture size');
  return { width, height };
}

/** Saves copied art under public/, refusing a slug that would write outside public/art. */
async function writeArt(href, bytes) {
  const target = resolve(PUBLIC_DIR, `.${href}`);
  if (!target.startsWith(`${ART_DIR}${sep}`)) throw new Error(`${href} would write outside public/${POST_ART_DIR}`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}
