// Fetch editorial content from Supabase at build time. Published posts →
// src/content/blog/*.md, affiliate links → .content-cache/affiliate-links.json
// where generate-redirects.mjs reads them, live deals →
// .content-cache/deals.json where src/data/deals.ts reads them.
//
// Content lives in three Supabase tables, written by the agent platform
// (schema in apps/agent/src/db/migrations/):
//   posts(platform_id, slug, status, …, frontmatter_json, body_md)   — status='published' is live
//   affiliate_links(platform_id, slug, default_url, regions_json, note, expires_at)
//   deals(platform_id, slug, status, …, price_checked_at, expires_at) — status='live' may be listed
// The tables are shared across sites and keyed by (platform_id, slug), so the
// build reads only SleekDrops rows (filters in src/lib/content-source.mjs).
// Until the agent's shared-content migration has run on the Supabase project,
// the tables have no platform_id column and hold only SleekDrops rows; a read
// the Data API rejects for that reason is retried without the site filter.
// They were Cloudflare D1 tables until October 2026.
//
// Read through Supabase's Data API with the project's publishable key. That
// key is public by design - row-level security lets it read published posts,
// the affiliate links and live deals and nothing else - so the build needs no
// secret.
//
// Run by prebuild and dev scripts; idempotent and safe to re-run.
//
// Env vars (set in .env locally, repository variables in CI):
//   SUPABASE_URL              — https://<project-ref>.supabase.co
//   SUPABASE_PUBLISHABLE_KEY  — the project's publishable (or legacy anon) key

import {
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeArticleBody } from '../src/lib/content-normalize.mjs';
import {
  affiliateLinksFilter,
  dealsFilter,
  filtersBeforeSharedTables,
  isTableNotCreatedYet,
  postsFilter,
} from '../src/lib/content-source.mjs';
import { scriptEnv } from '../src/lib/script-env.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const CACHE = resolve(ROOT, '.content-cache');
const BLOG_TARGET = resolve(ROOT, 'src/content/blog');

function log(msg) {
  console.log(`[fetch-content] ${msg}`);
}

function fail(msg) {
  console.error(`\n[fetch-content] ${msg}\n`);
  process.exit(1);
}

const env = scriptEnv();
const SUPABASE_URL = (env.SUPABASE_URL ?? '').replace(/\/+$/, '');
const KEY = env.SUPABASE_PUBLISHABLE_KEY ?? '';

if (!SUPABASE_URL || !KEY) {
  fail(
    'Missing env. Need SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY. Locally: copy ' +
      '.env.example to .env and fill in the Supabase section.',
  );
}

/** Rows per request. Supabase caps a Data API response at 1,000 by default. */
const PAGE = 1000;

/**
 * Every row of `table` the publishable key may read, in `order`, a page at a
 * time. `filters` is the Data API query string (`status=eq.published`). With
 * `emptyWhenNotCreated`, a table the project does not have yet reads as empty.
 */
async function selectAll(table, columns, order, filters = '', { emptyWhenNotCreated = false } = {}) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const query = [`select=${columns}`, filters, `order=${order}`, `limit=${PAGE}`, `offset=${offset}`]
      .filter(Boolean)
      .join('&');
    let res;
    try {
      res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query}`, {
        headers: { apikey: KEY, Accept: 'application/json' },
      });
    } catch (err) {
      fail(`Supabase unreachable reading ${table}: ${err.message}`);
    }
    const body = await res.text();
    if (emptyWhenNotCreated && isTableNotCreatedYet(table, res.status, body)) {
      log(`warning: ${table} does not exist yet; reading it as empty.`);
      return [];
    }
    const filtersBeforeShared = res.ok ? null : filtersBeforeSharedTables(res.status, body, filters);
    if (filtersBeforeShared !== null) {
      log(`warning: ${table} has no platform_id column yet; reading it without the site filter.`);
      return selectAll(table, columns, order, filtersBeforeShared, { emptyWhenNotCreated });
    }
    if (!res.ok) fail(`Supabase query on ${table} failed (HTTP ${res.status}): ${body}`);
    const page = JSON.parse(body);
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/** A JSON column: an object from the Data API (JSONB), or text from an older export. */
function jsonValue(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

// ---------------------------------------------------------------------------
// Frontmatter serialization. frontmatter_json holds the full frontmatter as
// JSON; JSON scalars/arrays/objects are all valid YAML, so each value can be
// emitted with JSON.stringify — no YAML library needed, no escaping bugs.
// ---------------------------------------------------------------------------
function toFrontmatterYaml(fmJson) {
  const fm = jsonValue(fmJson);
  const lines = ['---'];
  for (const [key, value] of Object.entries(fm)) {
    if (value === null || value === undefined) continue;
    lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  lines.push('---');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Guardrails previously enforced by sleekdrops-cms's `pnpm validate`. The
// Astro content collection still Zod-validates frontmatter; these two checks
// cover the post BODY rules and fail the build on violation.
// ---------------------------------------------------------------------------
const RAW_MERCHANT = /(amazon\.[a-z.]+\/(dp|gp\/product)\/|amzn\.to\/|[?&]tag=)/i;
const GO_LINK = /\/go\/([a-z0-9]+(?:-[a-z0-9]+)*)/g;

const posts = await selectAll('posts', 'slug,frontmatter_json,body_md', 'slug.asc', postsFilter());
const links = await selectAll('affiliate_links', 'slug,default_url,regions_json,note', 'slug.asc', affiliateLinksFilter());
const deals = await selectAll(
  'deals',
  'slug,status,title,description,brand,brand_mark,retailer,category_slug,go_slug,price_now_cents,price_was_cents,' +
    'price_was_from,price_was_to,price_checked_at,checked_url,expires_at,featured,created_at',
  'created_at.desc,slug.asc',
  dealsFilter(),
  { emptyWhenNotCreated: true },
);

const linkSlugs = new Set(links.map((l) => l.slug));
const errors = [];

if (existsSync(BLOG_TARGET)) rmSync(BLOG_TARGET, { recursive: true, force: true });
mkdirSync(BLOG_TARGET, { recursive: true });

for (const post of posts) {
  const body = normalizeArticleBody(post.body_md);
  if (RAW_MERCHANT.test(body)) {
    errors.push(`${post.slug}: body contains a raw merchant URL — use /go/<slug> instead.`);
  }
  for (const m of body.matchAll(GO_LINK)) {
    if (!linkSlugs.has(m[1])) {
      errors.push(`${post.slug}: /go/${m[1]} has no matching row in affiliate_links.`);
    }
  }
  writeFileSync(
    resolve(BLOG_TARGET, `${post.slug}.md`),
    `${toFrontmatterYaml(post.frontmatter_json)}\n\n${body.trim()}\n`,
    'utf8',
  );
}

if (errors.length > 0) {
  fail(`content guardrails failed:\n  - ${errors.join('\n  - ')}`);
}

// Legacy-shaped affiliate-links.json for generate-redirects.mjs.
const linksOut = {};
for (const l of links) {
  linksOut[l.slug] = {
    default: l.default_url,
    ...(l.regions_json ? jsonValue(l.regions_json) : {}),
    ...(l.note ? { note: l.note } : {}),
  };
}
mkdirSync(CACHE, { recursive: true });
writeFileSync(
  resolve(CACHE, 'affiliate-links.json'),
  JSON.stringify({ links: linksOut }, null, 2),
  'utf8',
);

// A deal's buy button goes through its /go/ link, so a deal whose link has no
// affiliate_links row is left out rather than shown with a dead button.
const listableDeals = deals.filter((deal) => {
  if (linkSlugs.has(deal.go_slug)) return true;
  log(`warning: deal ${deal.slug} left out - /go/${deal.go_slug} has no matching row in affiliate_links.`);
  return false;
});
writeFileSync(resolve(CACHE, 'deals.json'), JSON.stringify({ deals: listableDeals }, null, 2), 'utf8');

log(`wrote ${posts.length} published post(s) → src/content/blog/`);
log(`wrote ${links.length} affiliate link(s) → .content-cache/affiliate-links.json`);
log(`wrote ${listableDeals.length} live deal(s) → .content-cache/deals.json`);
