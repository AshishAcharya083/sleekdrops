# SleekDrops — developer reference

The technical handbook for the **sleekdrops** Astro site. Read this before editing the codebase. For business context and editorial rules, see [README](./README.md). For content authoring (posts + affiliate links), the agent writes to the `posts` and `affiliate_links` tables of the SleekDrops Supabase project — this codebase has no editorial content committed to it. Hero images live in that project's public `images` storage bucket.

---

## Architecture overview

```
┌──────────────────────────────────────────────┐
│  Supabase: SleekDrops (ofcujovpxfoxvpfkszmf) │
│  ├── posts            (status='published')   │
│  ├── affiliate_links  (/go/<slug> map)       │
│  ├── deals            (status='live')        │
│  └── storage: images  (hero images, public)  │
└──────────────────────┬───────────────────────┘
                       │ Data API query (prebuild)
                       ▼
┌──────────────────────────────────────────────┐
│  sleekdrops (this repo) — Astro 4 site       │
│  ├── src/content/blog/   (gitignored,        │
│  │                        populated at build │
│  │                        by fetch-content)  │
│  ├── .content-cache/     (gitignored)        │
│  ├── src/                (everything else)   │
│  └── scripts/                                │
│      ├── fetch-content.mjs                   │
│      ├── generate-redirects.mjs              │
│      ├── generate-llms-txt.mjs               │
│      └── check-anchors.mjs                   │
└──────────────────────────────────────────────┘
```

**Build flow:** `pnpm build` → `prebuild` runs `fetch-content.mjs` (queries Supabase for published posts → `src/content/blog/`, affiliate links → `.content-cache/affiliate-links.json`, live deals → `.content-cache/deals.json`, and enforces body guardrails: no raw merchant URLs, every `/go/<slug>` must exist in `affiliate_links`) → `generate-redirects.mjs` (writes `public/_redirects`) → `generate-ads-txt.mjs` (writes `public/ads.txt` on production builds: the AdSense record from `PUBLIC_ADSENSE_CLIENT` plus Journey by Mediavine's issued file from `ads/ads.txt` or `ADS_TXT_URL`, while the site applies to both - see `ads/README.md`) → `generate-llms-txt.mjs` (writes `public/llms.txt` + `public/llms-full.txt` from the content collection) → `generate-robots.mjs` (writes `public/robots.txt`; only a `PUBLIC_SITE_ENV=production` build gets the sitemap line and the llms.txt pointers, every other build noindexes itself) → `astro check && astro build` → `check-anchors.mjs` (fails the build on any in-page anchor in `dist/` with no matching element).

Every generated file lives in `public/` and is gitignored — they are per-environment build output, not source.

**Trigger flow:** after writing to Supabase, fire `repository_dispatch` type `content-updated` at this repo (POST /repos/AshishAcharya083/sleekdrops/dispatches) → CI rebuilds → Cloudflare Pages deploys. Live in ~90s.

---

## Stack

- **Framework:** Astro 4 (static output, Cloudflare Pages adapter).
- **Styling:** Plain CSS with design tokens (no Tailwind). Tokens in [src/styles/tokens.css](src/styles/tokens.css); resets/utilities in [src/styles/global.css](src/styles/global.css). Components own their styles via `<style>` blocks.
- **Content:** Astro [content collections](https://docs.astro.build/en/guides/content-collections/). Markdown files are reconstructed from Supabase rows at build time into `src/content/blog/` and validated against the Zod schema in [src/content/config.ts](src/content/config.ts).
- **Data:** Static TypeScript modules under [src/data/](src/data/) for authors, categories and promos. Posts, products, affiliate destinations and deals live in Supabase (`posts`, `affiliate_links`, `deals`); [src/data/deals.ts](src/data/deals.ts) reads the deals fetch-content.mjs cached.
- **TypeScript:** Strict mode. Path aliases: `@components/*`, `@layouts/*`, `@data/*`, `@lib/*`, `@styles/*`.

---

## Folder structure

```
sleekdrops/
├── public/                         # Static assets served as-is
├── src/
│   ├── components/
│   │   ├── ui/                     # Atoms: Badge, Button, Eyebrow, BrandMark, IconButton
│   │   ├── layout/                 # Header, Footer, CategoryStrip, Newsletter
│   │   ├── blog/                   # PostCard, PostGrid, FeaturedPost, ListingHero, ...
│   │   ├── article/                # ArticleBody, Verdict, TableOfContents, LegalLayout,
│   │   │                           #   TrustStack, Sources, EvidenceRail
│   │   ├── affiliate/              # DealCard, PromoCard, ProductCallout, ProsConsList, ...
│   │   ├── ads/                    # AdUnit — the only component that emits ad markup
│   │   └── seo/                    # SEOHead, JsonLd, Breadcrumbs
│   ├── content/
│   │   ├── config.ts               # Blog + embedded product Zod schema
│   │   └── blog/                   # GITIGNORED — fetched from Supabase
│   ├── data/
│   │   ├── authors.ts              # Byline registry — posts reference by id
│   │   ├── categories.ts           # Six categories with blurbs + intros
│   │   ├── site.ts                 # Site name + description (pages and llms.txt)
│   │   ├── categories-types.ts     # Shared CategorySlug / CategoryName unions
│   │   ├── deals.ts                # Live deals (the "drops") from .content-cache
│   │   └── promos.ts               # Promo codes
│   ├── layouts/
│   ├── lib/
│   │   ├── posts.ts                # Content-collection helpers
│   │   ├── format.ts
│   │   ├── sources.ts              # The reader's view of an article's evidence
│   │   ├── rehype-citations.mjs    # `[n]` in a body → a link into its sources block
│   │   ├── llms-txt.mjs            # What /llms.txt says, and what "strongest" means
│   │   ├── robots-policy.mjs       # The crawl policy, incl. the named AI agents
│   │   ├── sitemap-policy.mjs      # Sitemap filter + lastmod
│   │   └── seo.ts                  # Meta payload + JSON-LD builders
│   ├── pages/                      # Astro page routes
│   ├── scripts/                    # Client-side bootstrap (theme, TOC, progress)
│   └── styles/
├── scripts/
│   ├── fetch-content.mjs           # Queries Supabase at build time
│   ├── generate-redirects.mjs      # Writes public/_redirects from .content-cache
│   ├── generate-ads-txt.mjs        # Writes public/ads.txt from the publisher id
│   ├── generate-llms-txt.mjs       # Writes public/llms.txt + llms-full.txt
│   ├── generate-robots.mjs         # Writes public/robots.txt (crawl policy)
│   ├── indexnow-submit.mjs         # Post-deploy URL submission
│   └── check-anchors.mjs           # Fails the build on dead in-page anchors
├── .content-cache/                 # GITIGNORED — Supabase fetch target
├── docs/                           # Engineering notes
├── .github/workflows/              # CI/CD: main → production, develop → staging
└── ...
```

### What goes where

| If you're… | Edit… |
|---|---|
| Adding/editing a blog post | Supabase `posts` table — INSERT/UPDATE row, then dispatch `content-updated` |
| Adding an affiliate redirect | Supabase `affiliate_links` table |
| Adding an author | `src/data/authors.ts` (here) |
| Adding a deal | Supabase `deals` table, written by the agent (`apps/agent/src/db/deals.ts`) |
| Adding a promo | `src/data/promos.ts` (here) |
| Adjusting brand colour, font, spacing | `src/styles/tokens.css` |
| Adding a new page | `src/pages/<route>.astro` |
| Adding a new component | `src/components/<namespace>/<Name>.astro` |
| Adding a new SEO schema | `src/lib/seo.ts` |
| Changing the evidence standard or the review cadence | `src/pages/how-we-research.astro` (and `REVIEW_INTERVAL_DAYS` in `src/lib/sources.ts`) |
| Changing score bands, the scoring method version, provenance or which badges exist | `src/lib/trust.ts` (shared by reviews and deals; the CMS mirror is specified in `docs/trust-model-cms-validate-spec.md`) |
| Changing the methodology page's copy or what it publishes, or logging a changed score | `src/pages/how-we-rate.astro` and `src/lib/methodology.ts`; score changes go in `src/data/score-changes.ts` |
| Changing the crawl policy or naming another AI agent | `src/lib/robots-policy.mjs` |
| Changing what `/llms.txt` says or how articles are ranked | `src/lib/llms-txt.mjs` |

---

## Conventions

**No UI element may report success for an operation that did not happen.**
A control that accepts input and answers "✓ Subscribed" / "✓ Message sent" while nothing is stored or sent is a false claim to the visitor, not an unfinished feature.
Ship the honest placeholder (no input, no submit, copy that says what is and isn't there) until the real path exists.

**A control that cannot act must not look like it can.**
The homepage hero used to render `href="#today"` whether or not `DropPanel` emitted that id, so with no live drop the button did nothing at all.
In-page anchor CTAs are therefore derived from the state that renders their target - see [`src/lib/hero-cta.ts`](src/lib/hero-cta.ts) - and `scripts/check-anchors.mjs` fails the build on any `href="#..."` in `dist/` with no matching element.
The rule that script enforces lives in [`src/lib/anchor-integrity.ts`](src/lib/anchor-integrity.ts), unit-tested by its sibling `.test.ts`.

**Nothing on this site claims testing, experience or a person that does not exist.**
There is no lab, no tester and no named author: the byline is one accountable editorial team.
The articles are AI-assisted, and the pipeline can publish one that no person has read, so no page says an editor reviewed it.
The standing document behind that is [`/how-we-research`](src/pages/how-we-research.astro) (the evidence standard, the review cadence, what we do not do), and every article links to it from its byline block and its sources block.
A source with no date or no identifiable publisher is shown as such - a sources list that hides its weak rows is not evidence.

**Every surface degrades to a designed empty state.**
A heading over an empty row, or a blank hero column, is a broken page rather than a neutral one.
Sections whose only content is data either render an empty state or are omitted entirely.

---

## Common commands

```bash
pnpm install            # install deps
pnpm fetch-content      # query Supabase → src/content/blog + .content-cache
pnpm dev                # fetch-content + http://localhost:4321
pnpm build              # fetch-content + redirects + astro check + production build + anchor check
pnpm preview            # serve the production build
pnpm check              # type-check only
pnpm test               # node --test over src/**/*.test.ts
pnpm check:anchors      # in-page anchors resolve in dist/ (also runs as part of build)
pnpm generate:llms-txt  # rebuild public/llms.txt + llms-full.txt from src/content/blog
```

For local dev, copy `.env.example` to `.env` — the Supabase section is already filled in with the project's public values.

---

## Environment variables

| Variable        | Where    | Purpose |
|-----------------|----------|---------|
| `SITE_URL`      | build    | Canonical site URL (defaults to `https://sleekdrops.com`). |
| `SUPABASE_URL` | build | `https://<project-ref>.supabase.co` of the SleekDrops project (repository variable in CI). |
| `SUPABASE_PUBLISHABLE_KEY` | build | The project's publishable key. Public by design: row-level security lets it read published posts and the affiliate links, nothing else (repository variable in CI). |

---

## Embedded product data (review posts)

Review posts (`postType: review`) embed structured product data directly in their frontmatter — the old `src/data/products.ts` module was removed.

The post's filename slug doubles as the affiliate slug: a review at `posts/sony-wh-1000xm6.md` builds CTAs that link to `/go/sony-wh-1000xm6`, which must have a matching row in the Supabase `affiliate_links` table.

The `ProductData` type is derived from the Zod schema in `src/content/config.ts` and consumed by `Verdict.astro`, `ProductCallout.astro`, and `buildReviewSchema()` in `src/lib/seo.ts`.

---

## Deployment

Cloudflare Pages, plain static output. Build command: `pnpm build`. Output: `dist/`.

Two environments via GitHub Actions in `.github/workflows/`:
- **Production:** push to `main` → `sleekdrops.com`.
- **Develop:** push to `develop` → `develop.sleekdrops.com`.

Secrets in GitHub: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_PROJECT_NAME` (the Pages deploy). Repository variables: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (content read for the build).

A `repository_dispatch: content-updated` event (fired by whatever wrote to Supabase) triggers a production rebuild.

### Affiliate redirects

`/go/[slug]` URLs are resolved at the Cloudflare edge via `public/_redirects`, regenerated from the Supabase `affiliate_links` table on every build. Local `astro dev` does not honor `_redirects` — test in production preview if you need to confirm an outbound URL.
