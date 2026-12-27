# Building and deploying PeakOdds

## Environment

`apps/peakodds/.env` (copied from `.env.example`) holds three required values and six optional ones.
Real environment variables win over the file.

| Variable | What it is |
| --- | --- |
| `SUPABASE_URL` | The URL of the shared Supabase project the agent publishes every site's posts into, `https://<project-ref>.supabase.co`. The same value `apps/sleekdrops` uses. The build reads only PeakOdds' published rows, with the filters in `src/lib/content-source.ts`. |
| `SUPABASE_PUBLISHABLE_KEY` | That project's publishable key, the same one `apps/sleekdrops` uses. It can read published posts and affiliate links and nothing else, so it is not a secret. |
| `PEAKODDS_SITE_URL` | The origin canonical URLs, the sitemap and `robots.txt` are built from. `http://localhost:4321` locally. |
| `PUBLIC_GA4_ID` | Optional. Live Google Analytics 4 measurement ID from the GitHub variable `PUNTERGANG_GA4_ID`. |
| `PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY` | Optional. The DevTeam analytics project's ingest key. It ships to browsers, so it is not a secret. |
| `PUBLIC_DEVTEAM_ANALYTICS_HOST` | Optional. The DevTeam analytics ingest origin, such as `https://analytics.example.com`. |
| `PUBLIC_DEVTEAM_FLAGS_HOST` | Optional. The origin the analytics feedback control reads its audience from, such as `https://flags.example.com`. Empty: no feedback control, while page views, error reports and events still run. |
| `PUBLIC_DEVTEAM_RELEASE_VERSION` | Optional. The release version analytics reports, the built commit's `git describe --tags`. Empty: no version is sent. |
| `PUBLIC_DEVTEAM_COMMIT_SHA` | Optional. The commit analytics reports. Empty: no commit is sent. |
| `PUBLIC_SITE_ENV` | Which deployment the build is. Only `production` lets search engines index the site; empty or anything else builds a preview. The rule is `src/lib/site-env.ts`. |

Both Supabase values are in the Supabase dashboard under Project Settings, API.

With both analytics values set, every edition page shows the consent banner, and only after a reader accepts does the site send page views, uncaught errors and its events, and show the feedback control.
Withdrawing consent stops all of it and deletes what it stored on the device.
GA4 works independently on puntergang.com and www after consent. It records page views and scrolls without advertising features.
The banner is hidden when neither provider is configured.
The events are listed in [`analytics-events.md`](analytics-events.md).

## Build

```sh
pnpm --filter @hulaki/peakodds build
```

The build runs in these steps:

1. `prebuild` runs `scripts/fetch-content.mjs`.
   It reads every published PeakOdds row of the shared `posts` table and every PeakOdds row of the shared `affiliate_links` table, 1,000 at a time.
   It writes the posts to `.content-cache/posts.json` and the links to `functions/_data/affiliate-links.mjs`, both ignored by git.
   Each request gives up after `FETCH_TIMEOUT_MS` (30 seconds).
   The links module starts with a marker line, and the script replaces or removes a file at that path only when it carries the marker.
   Then `prebuild` runs `scripts/generate-function-analytics.mjs`, which writes `functions/_data/analytics-config.mjs`, also ignored by git: the ingest key, host and release the Pages Functions report with.
   Only a preview build with both `PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY` and `PUBLIC_DEVTEAM_ANALYTICS_HOST` gets them; a production build, or one without them, gets an empty key and host, so its Functions load and send nothing.
   The rule is `src/lib/function-analytics-config.ts`, and the script replaces a file at that path only when it carries its marker line.
2. `astro check` type-checks the site.
3. `astro build` writes the static site to `dist/`.
   Every page reads posts through `src/lib/posts.ts`.
   The sitemap gives every page a `lastmod` from `src/lib/sitemap.ts`: a post's updated or published day, a listing's newest post, a best-betting-apps page's last-checked day, and `FIXED_PAGES_UPDATED` in `src/data/site.ts` for pages built from code alone.
   Move that date on whenever the calculator, trust or Advertise copy changes.
4. `scripts/render-share-images.mjs` writes each post's share image to `dist/share/<edition>/<slug>.png`: its wide sport artwork at 1200 x 630, with no text, logo or photo.
   It also writes the site's share image, the logo mark on cream, to `dist/share/puntergang.png` for every other page.
   The images are drawn by `src/lib/share-image.ts` in the `tokens.css` colours and rendered to PNG with `sharp`.
   Each page's `og:image` and `twitter:image` tags name its image.
5. `scripts/check-built-site.mjs` first fails a production build whose `PEAKODDS_SITE_URL` is a `pages.dev` address, because `public/_headers` noindexes every `pages.dev` host (below).
   It then reads `dist/` and checks that every calculator page in `src/data/calculators.ts` was built on each of its editions, is listed in the sitemap, and carries the robots tag `isIndexable` decides.
   It also checks every page in the sitemap: a `lastmod`, its edition's `<html lang>`, a title, meta description and canonical URL, its Open Graph and X card tags with an `og:image` on the site's origin whose file is in `dist/`, valid JSON-LD with a `BreadcrumbList` (`WebSite` and `Organization` on an edition home), and hreflang links with an `x-default` wherever the other edition has a page at the same path.
   The rule is `src/lib/built-site-check.ts`.

The build stops with a message naming the problem when:

- either Supabase variable is missing or empty (the message names both);
- Supabase refuses the posts or affiliate links query (the message gives the HTTP status and at most 300 characters of Supabase's answer);
- a post has no `edition_id`, or one that is not `au` or `global` (the message names the post's slug);
- a published post links `/go/<slug>` and PeakOdds has no `affiliate_links` row with that slug (the message names the post and the slug; a SleekDrops row with the same slug does not count);
- a file not written by the scripts sits at `functions/_data/affiliate-links.mjs` or `functions/_data/analytics-config.mjs`;
- `PEAKODDS_SITE_URL` is not set;
- a production build's `PEAKODDS_SITE_URL` is a `pages.dev` address, which the `pages.dev` noindex rule would de-list;
- `PUBLIC_DEVTEAM_ANALYTICS_HOST` (with the ingest key set) or `PUBLIC_DEVTEAM_FLAGS_HOST` is set but is not an absolute URL (the message names the variable).
- a post's slug is a calculator page's on its edition, so both would have one address (the message names the slug);
- a calculator page is missing from `dist/` or the sitemap, or has the wrong robots tag (the message names each page and what is wrong).
- a page in the sitemap has no `lastmod`, or is missing any of the tags above (the message names each page and what is wrong).

`pnpm --filter @hulaki/peakodds dev` fetches the content and generates the Functions' analytics settings the same way, then starts the dev server.
Run `pnpm --filter @hulaki/peakodds fetch-content` to refresh the content without restarting.

## What the deployed site serves

- `/` is answered by the Pages Function in `functions/index.js`, which wrangler bundles from the same folder as `dist/`.
  It redirects to the edition the reader picked (the `peakodds_edition` cookie), or else to `/au` for visitors in Australia and `/global` for everyone else.
  The rule is `src/lib/edition-redirect.ts`.
  On the develop site it logs one line per redirect to Hera Analytics as `puntergang-web-edition`.
- `/go/<slug>` is answered by `functions/go/[slug].js`, over the links the build generated.
  A GET or HEAD for a PeakOdds slug whose row has not expired and whose `default_url` is https gets a 302 to that `default_url`, with `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`.
  Any other slug gets a plain 404, and any other method a 405.
  The rule is `src/lib/go-redirect.ts`.
  On the develop site it logs one line per request to Hera Analytics as `puntergang-web-go`, and sends `go_link_followed` for each GET it redirects ([`analytics-events.md`](analytics-events.md)).
- `public/_headers` sets the Content-Security-Policy and the other security headers on every page.
  Scripts may come from the site's own origin only, which is why `astro.config.mjs` never inlines a script.
  Images may also be `blob:` URLs, for the preview of a screenshot or file a reader attaches to feedback.
- `sitemap-index.xml` lists every page but `/` and the 404 page, each with its `lastmod`, and `robots.txt` points crawlers to it.
- Every page that both editions have names both copies in hreflang links, with the Global copy as `x-default`, so crawlers that `/` sends to Global still find the AU edition.
- A preview build (any `PUBLIC_SITE_ENV` but `production`) marks every page `noindex, nofollow`, and its `robots.txt` allows crawling and names no sitemap.
  Crawling is left open on purpose: a page `robots.txt` blocks cannot be fetched, so its `noindex` is never seen and a copy already indexed stays listed.
  The rules are `src/lib/site-env.ts` and `src/lib/robots.ts`.
- Every response from a `pages.dev` host carries `X-Robots-Tag: noindex, nofollow`, set in `public/_headers` on `https://:project.pages.dev/*` and `https://:version.:project.pages.dev/*`.
  That covers `develop.puntergang.pages.dev`, each per-deploy `<hash>.puntergang.pages.dev`, and the bare `puntergang.pages.dev`, which serves the production build.
  It covers every file, images and `robots.txt` included, not only pages.
  `puntergang.com` matches neither pattern, so the live site sends no `X-Robots-Tag`; `src/lib/site-env.test.ts` fails if a rule sets it on any other host.
  After a release, `curl -sI https://develop.puntergang.pages.dev/au` and `curl -sI https://develop.puntergang.pages.dev/share/puntergang.png` show the header, and the same paths on `https://puntergang.com` do not.
- `404.html` is served, with a 404 status, for any address the build has no page for.

To try the redirects and the headers locally, build the site and serve it with the Pages runtime:

```sh
pnpm --filter @hulaki/peakodds exec wrangler pages dev dist --compatibility-date=2026-05-01
```

## Checks

```sh
pnpm --filter @hulaki/peakodds check   # astro check
pnpm --filter @hulaki/peakodds test    # node:test, src/**/*.test.ts
```

Pull requests that touch the app run both in `.github/workflows/pr-checks-peakodds.yml`.

## Deploy

Two workflows build the site and upload `dist/` to the same Cloudflare Pages project by direct upload.

`.github/workflows/deploy-peakodds.yml` publishes the live site from `main`, with `PUBLIC_SITE_ENV=production`.
It runs:

- on every push to `main`;
- on a `peakodds-content-updated` repository dispatch, which the agent sends after a PeakOdds publish;
- by hand, from the Actions tab.

`.github/workflows/deploy-peakodds-develop.yml` publishes the dev copy from `develop` to the project's `develop` branch, served at `develop.<project>.pages.dev`.
It builds a preview (`PUBLIC_SITE_ENV=preview`) whose canonical URLs still name the live site, with the same content and consent-gated analytics that report to the Development analytics environment.
It runs on every push to `develop`, and by hand.
It does not listen for the content dispatch, so a PeakOdds publish rebuilds only the live site.

The develop deploy takes its analytics values from the GitHub `develop` environment: the `DEVTEAM_ANALYTICS_INGEST_KEY` secret and the `DEVTEAM_ANALYTICS_HOST` and `DEVTEAM_FLAGS_HOST` variables, the same ones the SleekDrops develop deploy reads.
Before it builds, it names the release with `.github/actions/release-values` and passes it to the build as `PUBLIC_DEVTEAM_RELEASE_VERSION` and `PUBLIC_DEVTEAM_COMMIT_SHA`.
It then runs `.github/actions/require-analytics`, which fails the deploy, naming each missing secret or variable, when the ingest key, host or flags host is empty.
The live deploy runs in the GitHub `production` environment and reports to Hera only while that environment's `DEVTEAM_ANALYTICS_PRODUCTION_ENABLED` variable is exactly `true`.
Then it runs both steps, with `environment: production`, and builds with the production environment's `DEVTEAM_ANALYTICS_INGEST_KEY` secret and `DEVTEAM_ANALYTICS_HOST` variable; otherwise it builds with no Hera values and writes one notice saying Hera is off.
It never passes a flags host, so the feedback control stays off on the live site.
The switch, the values and the rollout are described in [`apps/sleekdrops/docs/hera-analytics-production.md`](../../sleekdrops/docs/hera-analytics-production.md).

Until every value below is set, both workflows fail with a message naming what is missing and deploy nothing; the develop deploy then skips the analytics check too.

## One-time hosting setup

A person with access to Cloudflare and the GitHub repository does this once.

1. In the repository's Actions settings, add these variables:
   - `PUNTERGANG_PAGES_PROJECT`: `puntergang`.
     The first deploy creates it for direct upload, in the account that owns `puntergang.com`, with `main` as its production branch (`.github/actions/pages-production-branch`).
     Every other branch, such as `develop`, is a preview deployment.
   - `PEAKODDS_SITE_URL`: `https://puntergang.com`, also set on the single Hera Test agent.
   The live deploy no longer reads a `PEAKODDS_DEVTEAM_ANALYTICS_INGEST_KEY` variable; delete it if it is still set.
2. Check the `develop` environment holds the `DEVTEAM_ANALYTICS_INGEST_KEY` secret and the `DEVTEAM_ANALYTICS_HOST` and `DEVTEAM_FLAGS_HOST` variables, which the SleekDrops develop deploy already uses.
   Once the hosting values are set, the develop deploy fails without them.
3. Check the repository variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, which the SleekDrops deploys already use.
4. Check the repository secret `CLOUDFLARE_API_TOKEN` used by both sites.
   It needs Cloudflare Pages > Edit on the account that owns puntergang.com.
5. Grant Zone > Zone > Read and Zone > DNS > Edit on the `puntergang.com` zone, either to `CLOUDFLARE_API_TOKEN` or to a separate `PUNTERGANG_DNS_TOKEN` that has only those two.
   The deploy uses `PUNTERGANG_DNS_TOKEN` for zone and DNS calls when it is set, and always uses `CLOUDFLARE_API_TOKEN` for Pages.
   In Cloudflare that is My Profile > API Tokens, Edit on the token.
   On `CLOUDFLARE_API_TOKEN`, add `puntergang.com` under Zone Resources beside the zones it already covers, keeping `sleekdrops.com`.
   On `PUNTERGANG_DNS_TOKEN`, set Zone Resources to Include > Specific zone > puntergang.com.
   After each production upload, `.github/actions/pages-domains/provision.mjs` attaches the apex and www to Pages and creates missing proxied CNAMEs to `puntergang.pages.dev`.
   It adds only what the project and the zone lack, so a repeat run changes nothing, and it logs each domain's Pages status (such as `pending` or `active`) without waiting for the certificate.
   A record already on either host that is not a proxied CNAME to `puntergang.pages.dev` stops the job, naming the record, without replacing it.
   While `PEAKODDS_SITE_URL` is a pages.dev address, the step attaches nothing; a production build on such an address now fails its built-site check, since every `pages.dev` host is noindexed.
   One refusal does not fail the deploy: when `CLOUDFLARE_API_TOKEN` cannot read DNS and `PUNTERGANG_DNS_TOKEN` is not set, the deploy verifies the existing routes instead.
   Both domains must then already be active on the project and serve the build's exact sitemap over HTTPS without redirects.
   Otherwise a refused zone, DNS or Pages call fails the deploy, naming the permissions above, as does a missing route, which still needs DNS Edit.
6. puntergang.com is registered with Cloudflare Registrar.
   Keep **Auto-renew** on, under **Domain Registration > Manage Domains** in the account that owns it.
