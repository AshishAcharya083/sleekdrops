# PeakOdds site

The public PeakOdds website: independent sports previews, guides and articles for adults 18+, in an Australian edition (`/au`) and a Global edition (`/global`).

It is a static Astro site built from PeakOdds' rows in the shared Supabase project the agent publishes every site's posts to, read with the same `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` as `apps/sleekdrops`.
It shares no code with the SleekDrops site in `apps/sleekdrops`: no affiliate links, go-links, ads or sponsored links, and `src/lib/architecture.test.ts` fails on any import from another app.

## Build it locally

```sh
cp apps/peakodds/.env.example apps/peakodds/.env   # then fill in the shared Supabase values
pnpm install
pnpm --filter @hulaki/peakodds dev                 # http://localhost:4321
```

The root `pnpm build` builds every app, PeakOdds included, so it needs these Supabase values too.
`docs/build-and-deploy.md` covers the environment, the build steps, the checks and the deploy.

## Where things go

- `src/pages/[edition]/` - the edition routes: `/au`, `/global`, `/<edition>/<slug>`, and each edition's trust pages, `responsible-gambling`, `privacy` and `cookies`.
- `functions/` - the Cloudflare Pages Function that sends a visit to `/` to the reader's edition.
- `src/layouts/` - `BaseLayout.astro`, the document shell with `head`, `header`, `footer` and `consent` slots, and `SiteLayout.astro`, which every edition page uses: it adds the header, footer, styles and fonts.
- `src/styles/` - `tokens.css` is the only home for colours, type, spacing, radii and motion; `tokens.test.ts` fails on a colour written anywhere else.
- `src/components/ui/` - the brand pieces. A price is shown only through `OddsChip` or `PickCard`; artwork comes from `PostArtwork`.
- `src/components/layout/` - `SiteHeader` and `SiteFooter`.
- `src/components/trust/` and `src/components/consent/` - the trust pages' frame and help panels, the consent banner and the cookie preferences.
- `src/scripts/` - browser scripts: `expiry.ts` greys previews whose event has started, `edition-choice.ts` remembers the edition a reader picks, and `consent.ts` is the only way to start analytics (`onConsent`), which `analytics.ts` uses.
- `src/lib/` - pure logic with a sibling `*.test.ts`. `posts.ts` is the only reader of posts, and `content-source.ts` alone holds the `peakodds` platform id and builds the filter for every read of a shared content table.
- `src/data/` - static data. `editions.ts` mirrors the agent's PeakOdds editions, and `footers.ts` its 18+ footers.
- `scripts/` - build scripts, such as `fetch-content.mjs`.
