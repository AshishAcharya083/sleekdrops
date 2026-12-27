# SleekDrops monorepo

Everything SleekDrops in one repo:

| App                                  | What it is                                                                                                   | Stack                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| [`apps/sleekdrops`](apps/sleekdrops) | The public website — sleekdrops.com                                                                          | Astro → Cloudflare Pages, content and images from Supabase                                                   |
| [`apps/agent`](apps/agent)           | The agent platform — a multi-agent pipeline that discovers trending topics and writes SEO-optimized articles | Node/TypeScript, PostgreSQL (Supabase), Gemini via Google ADK + Claude subscription via the Claude Agent SDK |
| [`apps/admin`](apps/admin)           | Admin panel for the agent platform — pick topics, watch progress, approve publishes, track AI spend          | React + Vite, served by the agent (the one admin portal)                                                     |

The old `sleekdrops-agent` repo is superseded by `apps/agent` and can be archived.

## How the whole thing fits together

```
        ┌─────────────── apps/admin (served by the agent) ────────────────┐
        │      Topics · Pipeline board · Sessions · Usage · Settings      │
        └───────────────────────────┬─────────────────────────────────────┘
                                    │ REST (/api/*, Google sign-in)
┌─ apps/agent (Hera Cloud Test; ./up.sh locally) ─▼───────────────────────┐
│ topic scout → [you or the topic picker] → research → outline → write    │
│    → SEO review ⇄ edit (bounded loop) → assemble → image                │
│    → [you or the approver] → publish                                    │
│                                                                          │
│ LLM:    three engines, routed by model id —                              │
│           gemini-*  → Google ADK → AI Studio key (or Vertex ADC)         │
│           claude-*  → Claude Agent SDK → Claude subscription token       │
│                        or Anthropic API key (pasted in Settings)         │
│           gpt-*     → Codex SDK → ChatGPT subscription login             │
│                        or OpenAI API key (pasted in Settings)            │
│           verifying stages also get live web search + a page reader      │
└──────┬──────────────────────────────┬────────────────────┬──────────────┘
       │ pipeline state,              │ hero images        │ repository_dispatch
       │ posts + affiliate_links      │ (service role)     ▼ (content-updated)
       ▼                              ▼              GitHub Actions
┌─ Supabase: SleekDrops ──────────────────────────┐        │ build-time fetch
│ Postgres  topics · articles · sessions · ...    │◄───────┤ (Data API,
│           posts · affiliate_links (RLS: public  │        │  publishable key)
│           read of published content only)       │        ▼
│ Storage   images (public bucket)  ◄─────────────┼── <img> apps/sleekdrops → Cloudflare Pages
└─────────────────────────────────────────────────┘
```

- **Three LLM engines.** Every stage that runs a prompt — scout, researcher,
  keyword strategist, angle editor, outliner, writer, SEO reviewer, editor, image
  agent, topic picker, approver — runs on your Claude plan through the Claude
  Agent SDK at $0 marginal cost, Opus 5 by default, with an admin toggle to put
  them on OpenAI Codex or Gemini instead. Claude and Codex each sign in with a
  subscription or an API key, as chosen in Settings. Only making a picture, for an
  article that no photo from the web suits, always takes a Gemini key. Without the
  chosen credential those stages fail with that message rather than silently
  downgrading. See [`apps/agent/README.md`](apps/agent/README.md).
- **The fact-checking stages can search.** The scout, the researcher and the
  SEO reviewer get live web search and a page reader so specifics get verified
  against primary sources. The writer and editor deliberately do not: they work
  from what those stages confirmed, and no competing article is ever cited,
  quoted or mirrored.
- **PostgreSQL** holds pipeline/operational state (atomic job claims, JSONB
  dossiers, usage aggregation) — the Supabase project in production, Docker
  for a throwaway local copy.
- **The same database is the publish target.** The posts and affiliate links
  the website builds from are two tables beside the pipeline's, and a publish
  is an upsert into them plus a rebuild dispatch (~90s from publish to live).
  They were in Cloudflare D1 until October 2026; the columns are unchanged.
- **Images are in Supabase Storage** (public bucket `images`), served straight
  from their public URLs.
- **Launch-window offers are attached by hand.** A SKU announced today is in no
  affiliate feed and cannot be read through Amazon's Product Advertising API, so
  the admin panel's offer screens let an editor attach the commissionable link
  and the price they can see, with the day they saw it. The assembler resolves
  that record ahead of a verified ASIN and ahead of the healed search link, the
  page quotes the figure as a dated RRP with a "check current price" link rather
  than as a live price, and a pre-order says when it ships and that the reader is
  charged on dispatch. A feed overwrites the record once the SKU appears; every
  version is kept.

## Quickstart (local)

```bash
./up.sh          # Postgres + agent platform (API + worker + admin panel on :8787)
./up.sh --web    # ... plus the website dev server on :4321
./down.sh        # stop everything (--wipe also deletes the database)
```

First run creates `apps/agent/.env` from the example — add `GEMINI_API_KEY`
(aistudio.google.com) and `SEARXNG_URL` (a local SearXNG; see
[apps/searxng/README.md](apps/searxng/README.md)), plus `CLAUDE_CODE_OAUTH_TOKEN`
(from `claude setup-token`), which every article stage needs unless you sign
Claude in with `ANTHROPIC_API_KEY` or switch the engine in admin Settings to
OpenAI Codex (`CODEX_AUTH_JSON` from `codex login`, or `OPENAI_API_KEY`) or
Gemini. With the example's
`DATABASE_URL` everything runs against a local Docker Postgres; set it to the
Supabase Session pooler URI (and `SUPABASE_SERVICE_ROLE_KEY` for images) to run
against production - `./up.sh` then skips the container - but never while
Hera's Test environment is running: two workers on one database pick up the
same queue (see [Where everything runs](#where-everything-runs)).
Every engine key, token and login can also be pasted straight into admin
**Settings**, no restart; once saved, the panel never shows it again.
Logs live in `.run/`.

Piecemeal alternatives: `pnpm db:up`, `pnpm dev:agent`, `pnpm dev:admin`,
`pnpm dev:sleekdrops`, `pnpm build`.

## Where everything runs

Everything SleekDrops stores lives in one **Supabase** project, `SleekDrops`
(ref `ofcujovpxfoxvpfkszmf`, Sydney, in the Vitalize organisation). The GCP
project is gone, and with it Cloud Run, Cloud SQL, Secret Manager and the
image bucket.

| What                                              | Where                                                         | Trigger / how it changes                         |
| ------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------ |
| Published posts + affiliate links                 | Supabase `posts`, `affiliate_links` (public schema)           | the agent's publisher, or the Supabase table editor |
| Hero images                                       | Supabase Storage, public bucket `images`                      | the image stage and the admin hero-image drops   |
| Pipeline state                                    | the same Supabase database (topics, articles, sessions, ...)  | the agent's migrations, applied on boot          |
| Agent platform (API + worker + scheduler + admin) | Hera Cloud's **Test** environment, against Supabase           | a deploy of the `agent` service in Hera          |
| Web and image search for the agent                | Hera Cloud's **Test** environment, private SearXNG            | a deploy of the `searxng` service in Hera        |
| Old admin addresses                               | sleekdrops-admin.pages.dev and develop.sleekdrops-admin.pages.dev, redirecting to the admin portal | **Admin portal redirect**, from the `ADMIN_PORTAL_URL` variable |
| Website (develop)                                 | develop.sleekdrops.pages.dev                                  | every push to `develop`     |
| Website (production)                              | sleekdrops.com                                                | a release promoted to `main` (`promote-release.yml`), a push to `main` or `content-updated` dispatch |
| PunterGang (develop)                                | develop.puntergang.pages.dev                    | every push to `develop`       |
| PunterGang (production)                             | puntergang.com                                           | a release promoted to `main` (`promote-release.yml`), a push to `main` or `peakodds-content-updated` dispatch |

Both sites rebuild from published rows on every merge. A publish from the one
admin also rebuilds the affected live site immediately. PunterGang keeps the
`peakodds` ID. To have a site write and publish on its own, set **Automated
articles per day** to the number you want and **Publish mode** to auto in that
site's Settings, with **Autonomous topic scout** on and **Worker enabled** yes. One
agent picks each topic and another approves each finished article or holds it for
you ([how it works](apps/agent/README.md#autonomy-what-runs-by-itself)). These
articles skip social distribution.

The website build reads the posts and affiliate links through Supabase's Data
API with the project's **publishable key** (`SUPABASE_URL`,
`SUPABASE_PUBLISHABLE_KEY` repository variables). Row-level security lets that
key read published posts and the affiliate links and nothing else; every other
table - settings with a pasted engine key or login, drafts, channel credentials - has
RLS on and no grant to the Data API roles at all (migration 019 sets this up,
including for tables later migrations create). Hero images are plain public
object URLs, `https://ofcujovpxfoxvpfkszmf.supabase.co/storage/v1/object/public/images/<path>`.

The agent needs two Supabase credentials: `DATABASE_URL` (the **Session
pooler** URI with the database password, plus `?sslmode=no-verify` - see
`apps/agent/.env.example`) and `SUPABASE_SERVICE_ROLE_KEY` for uploading
images. They belong in two places only: Hera's Test environment and the
operator's own `apps/agent/.env`. Never give the shared `DATABASE_URL` to Hera's
Development environment, a sandbox, a preview or a test - the agent's tests
refuse any database that is not on the machine running them.

The agent runs on **Hera Cloud's Test environment**: the admin API, the worker,
the scheduler and the admin panel in one container, built from the
[`Dockerfile`](Dockerfile) as `.devteam/app.yml` declares, against the Supabase
database above. That panel is the one admin portal. Find its address in Hera,
on the project's **Cloud** screen, and sign in with Google; your Google email
must be a row of the `admin_operators` table, added in Supabase's Table Editor
([Admin sign-in](apps/agent/README.md#admin-sign-in)). The old admin addresses,
sleekdrops-admin.pages.dev and develop.sleekdrops-admin.pages.dev, redirect
there: the `ADMIN_PORTAL_URL` repository variable holds the portal's address
(it is never written into this repository), and
[`admin-portal-redirect.yml`](.github/workflows/admin-portal-redirect.yml)
publishes the redirect - run it from Actions after changing the variable.
`[repo.one-admin-portal]` in `apps/agent/src/architecture.test.ts` fails a
workflow that builds the panel outside the pull request checks or uploads
`apps/admin` to Pages, and the agent answers cross-origin calls only from pages
on the same machine, so a copy of the panel served anywhere else cannot drive it.

`./up.sh` stays for local work against a local database, with the agent
serving its own copy of the panel on http://localhost:8787. Never run its
worker against the shared Supabase database while Test is running: two workers
on one database pick up the same queue and the scheduler would scout twice.

Gemini calls go to the AI Studio key (`GEMINI_API_KEY`, or pasted in admin
Settings); Vertex AI is still supported where a GCP service account exists.

When an instance stops mid-stage (a restart, a memory kill, Ctrl-C), nothing is
lost: on SIGTERM the agent hands the articles it holds back to the queue before
its 10-second grace period ends (the image runs `node` as PID 1 rather than
`pnpm start`, because pnpm does not pass the signal on), and a claim whose
worker died without that is re-queued once its lease lapses. The same article
is re-queued at most twice per attempt; the third lapse fails the card with a
plain message, draft kept, and **Retry from this stage** starts the count
again. Stages stopped by their own time budget still end as timed out.

### Connecting the Facebook Page

The Page adapter runs on **Standard Access**: a token for a Page the operator
already administers, so no App Review and no Business Verification. Mint it in
Graph API Explorer (or, better, for a Business Manager System User, whose Page
token does not expire) with all three of:

| Permission                 | What it is for                                   |
| -------------------------- | ------------------------------------------------ |
| `pages_manage_posts`       | creating the photo post and the link post         |
| `pages_read_engagement`    | reading the Page and its post insights            |
| `pages_manage_engagement`  | writing the first comment that carries the link   |

The token is never an env var this repo names. Keep it as the secret
`facebook-page-token` and point the channel's `token_ref` at that name. The
adapter resolves the name at post time, from the `channel_credentials` settings
row first and then from the `FACEBOOK_PAGE_TOKEN` env var that name maps to.
The admin **Channels** tab connects the Page from either: paste the token (it
is checked with Meta, then stored by reference and never shown again), or leave
the token empty and name `facebook-page-token` to read `FACEBOOK_PAGE_TOKEN`
from the agent's environment (`apps/agent/.env`).

Two optional deployment knobs, both with working defaults:
`FACEBOOK_BODY_LINK_CAP` (organic link posts Meta allows the Page per calendar
month, default 2) and `FACEBOOK_APP_ID`/`FACEBOOK_APP_SECRET`, which only let
the adapter read a token's real expiry and exchange a short-lived token for a
long-lived one. Posting is identical without them.

**Two things to check with the first real posts**, neither of which changes the
design and both of which only move the default: whether the monthly link cap is
live for Australian Pages at all, and whether a deals/reviews Page counts as an
exempt publisher Page. Until they are answered the default placement is
`first_comment` (admin Channels tab or Settings → `facebook_link_placement`), which never
depends on the cap.

### Connecting the Instagram account

Instagram posts go out as the Facebook Page the Instagram professional account
is linked to, so there is nothing new to mint. In the Channels tab, **Continue
with Facebook** also asks for `instagram_basic`, `instagram_content_publish`
and `instagram_manage_insights`, and the picker lists each Page's linked
Instagram account beneath it. Tick it to connect it with the Page's token
(kept as `instagram-account-token`, or `INSTAGRAM_ACCOUNT_TOKEN` when the
deployment mounts it). Instagram has no clickable caption link, so the caption
carries the article address as text under "Full guide: link in bio." - keep the
account's bio link pointing at the site. A post with no image we may upload is
held in the queue until a hero image is added and the item released.

The agent serves the admin panel itself, and the panel always talks to the
agent that served it. The one hosted copy is the Test environment's (see
[Where everything runs](#where-everything-runs)); a local `./up.sh` serves its
own on http://localhost:8787. Either way, sign in with Google; your email must
be in that agent's `admin_operators` table.

See [`apps/agent/README.md`](apps/agent/README.md) for the pipeline design and
[`apps/sleekdrops/README.md`](apps/sleekdrops/README.md) for the editorial rules.

## Domains

sleekdrops.com is registered with Cloudflare Registrar. Check its expiry date,
and keep **Auto-renew** on, under **Domain Registration > Manage Domains** in
that Cloudflare account.

puntergang.com is registered with Cloudflare Registrar too. Keep its
**Auto-renew** on in the account that owns it. PunterGang uses the Cloudflare
account and Pages project named `puntergang`.
Keep `PEAKODDS_SITE_URL=https://puntergang.com` in GitHub and Hera Test.
The `puntergang_live` Bulk Redirect sends the production Pages hostname to
the apex with paths and queries intact. Leave **Include subdomains** off
to keep `develop.puntergang.pages.dev` independent.
See [domain provisioning](apps/peakodds/docs/build-and-deploy.md) for DNS access.

The original `peakodds.pages.dev` and `develop.peakodds.pages.dev` addresses
forward to PunterGang production and preview respectively. **Redirect legacy
PeakOdds links** maintains only these redirects in the original account.
