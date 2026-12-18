// Copies PeakOdds' published posts, affiliate links and Advertising settings
// from the shared Supabase project. The posts go to .content-cache/posts.json,
// where src/lib/posts.ts reads them during the build. The links go to the
// generated functions/_data/affiliate-links.mjs, which functions/go/[slug].js
// serves /go/<slug> from, and with the settings to .content-cache/offers.json,
// where src/lib/offers.ts reads the offers. Run by the dev and prebuild
// scripts; safe to re-run.
//
// Env vars (apps/peakodds/.env locally, repository variables in CI), the same
// ones the SleekDrops build reads:
//   SUPABASE_URL              - https://<project-ref>.supabase.co
//   SUPABASE_PUBLISHABLE_KEY  - the project's publishable key

import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { CONTENT_CACHE_FILE, parsePostRows } from '../src/lib/posts.ts';
import { unresolvedGoLinks } from '../src/lib/unresolved-go-links.ts';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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
