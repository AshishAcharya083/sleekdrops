# Admin panel analytics events

This is the canonical reference for the analytics events the agent-platform admin panel emits to Hera Analytics.
It is a sibling of the website's [`apps/sleekdrops/docs/analytics-events.md`](../../sleekdrops/docs/analytics-events.md): both apps report into the **same** DevTeam project, so both use the same Title Case naming convention and the same "detail lives in properties" rule.

Keep this doc and the code in sync.
Event names live as constants in [`src/analytics.ts`](../src/analytics.ts) (the `EVENTS` map); changing a name means changing it in both places.

## How tracking is wired

All tracking goes through the single wrapper in [`src/analytics.ts`](../src/analytics.ts) - no component imports the DevTeam SDK directly, mirroring how `apps/sleekdrops/src/lib/analytics.ts` is the website's sole entry point.
It is a deliberate simplification of the website's wrapper: same chokepoint and same allowlist discipline, minus GA4 and minus the consent banner.

- **No consent banner.** The panel is an internal staff tool behind a Google sign-in rather than a public visitor surface, so there is nothing to prompt for.
  It does collect operator telemetry - see [Identity](#identity) - which is a privacy-notice question, not a code question.
- **Pseudonymous identity.** Operators sign in with Google through Supabase, but their Google email, Supabase user id and access token are never sent.
  The panel identifies a device-bound pseudonym instead - see [Identity](#identity).
- **Explicit page views.** The panel is a tabbed SPA with no router, so the SDK runs with `trackPageviews: false` and `App.tsx` emits `Page Viewed` on boot and on every tab change.
- **One scrub chokepoint.** Every event property, log attribute and error attribute passes through `scrubProps()` in [`src/scrub.ts`](../src/scrub.ts) first, and every error message and stack through `sanitizeError()`.

## Configuration

The panel is built inside the agent's image with no deploy values.
The agent that serves it writes them into `index.html` at request time, from its own environment, as `window.__DEVTEAM_ENV__` ([`apps/agent/src/api/panelHtml.ts`](../../agent/src/api/panelHtml.ts)), and sends the page with `Cache-Control: no-store`.
[`src/runtime-env.ts`](../src/runtime-env.ts) is the only module that reads that object; [`src/architecture.test.ts`](../src/architecture.test.ts) fails on a read anywhere else and on any `VITE_DEVTEAM_*` build value.

| Injected value | Agent setting | Used as |
|---|---|---|
| `DEVTEAM_ANALYTICS_INGEST_KEY` | `config.adminPortal.analyticsIngestKey` | The browser ingest key (`dtp_...`). |
| `DEVTEAM_ANALYTICS_HOST` | `config.telemetry.analyticsHost` | The ingest host. |
| `DEVTEAM_RELEASE_VERSION` | `config.telemetry.releaseVersion` | `release.version`; when empty, the commit's first 7 characters. |
| `DEVTEAM_COMMIT_SHA` | `config.telemetry.commitSha` | `release.commit`, the full SHA. |
| `DEVTEAM_FLAGS_HOST` | `config.adminPortal.flagsHost` | `feedbackControl.host`. |
| `SUPABASE_URL` | `config.supabase.url` | The Supabase project operators sign in through (`auth.ts`); never sent to analytics. |
| `SUPABASE_PUBLISHABLE_KEY` | `config.supabase.publishableKey` | That project's public key; never sent to analytics. |

Every value is a string, empty when unset, and the page never carries the agent's server key, the feedback identity secret or the Supabase service-role key.

- **Off when unconfigured.** An empty key or host disables analytics after one `console.warn` - the panel keeps working and never throws.
  No key, host or fallback value is hardcoded in source.
- **Release.** `releaseOption()` in [`src/analytics-options.ts`](../src/analytics-options.ts) passes the version and commit as the SDK's `release` option, leaving out an empty one, so every event carries `context.app_version` / `context.commit_sha` and every logs batch `resource.app_version` / `resource.commit_sha`.
- **Feedback.** The SDK's `feedbackControl` option reads the environment's feedback audience from the flags host, and that audience alone decides who sees the in-app feedback widget: `allowUserFeedback` is never passed.
  An empty host keeps feedback off.
  On Test the audience is Nobody, so the widget stays hidden.

To watch events locally, set `DEVTEAM_ANALYTICS_INGEST_KEY` and `DEVTEAM_ANALYTICS_HOST` in `apps/agent/.env` and run `./up.sh`, which serves the built panel from the agent; the Vite dev server serves the page without them.

## No secrets, no operator prose

`scrubProps()` is allowlist-based, not blocklist-based: only known-structural dimensions survive, so anything a caller forgets about is dropped by default.
That is what keeps the operator's Supabase access token and Google email, the Gemini API key, the Claude OAuth token and every piece of operator-authored text - topic titles, agent instructions, editor feedback, reference-material bodies - out of every payload.
Credential fields are reported as set/not-set booleans and prose as a length or a count, never as a value.
Surviving strings still have emails redacted and query strings stripped, so an id or token smuggled onto a URL cannot escape either.
`scrub.test.ts` asserts exactly this.

## `app_source`

Every event, log line and caught error the panel sends carries `app_source` = `admin`, `$session_start` included, so the panel's reports can be told apart from SleekDrops' (`sleekdrops`) and PunterGang's (`puntergang`) in one Hera environment (`[repo.analytics-app-source]`).
The value is the one exported `APP_SOURCE` constant in [`src/analytics.ts`](../src/analytics.ts), set with the SDK's `setGlobalProperties()` as soon as the client is created, before anything is sent; no call site writes it.
The SDK's `reset()` clears every global property, so signing out resets the client through `resetKeepingSource` in [`src/app-source.ts`](../src/app-source.ts), which sets the label again before the next event.
`platform_id` stays as it is: it names the product the operator selected, not the app that reported, so it is never used to tell apps apart.
`app_source` is allowlisted in [`src/scrub.ts`](../src/scrub.ts).
`architecture.test.ts` fails if the constant or the global property goes missing, a value is written inline or the client is reset any other way, and `taxonomy.test.ts` fails if this section goes missing.

To see the panel's events in Hera, open the **Events** tab and search for `admin`; the search matches property values as well as event names, so a property filter is the exact way.
For a trend, funnel or breakdown, add a property filter `app_source = admin`, or break the chart down by `app_source`.
The panel reports to Hera's Test environment through the agent; see [`apps/sleekdrops/docs/hera-analytics-production.md`](../../sleekdrops/docs/hera-analytics-production.md#where-each-environment-reports).

SDK limits: `@getdevteam/analytics-web` 0.13 adds global properties to neither `$identify` nor feedback reports, so the operator identification under [Identity](#identity) and the feedback widget's submissions carry no `app_source`.
`$identify` is still tied to the panel through its `session_id`, which it shares with the panel's other events.

## Identity

Once the agent lets the signed-in operator in (`GET /api/me`), the panel resolves a pseudonymous, device-bound operator id - a random UUID persisted in `localStorage` under `sleekdrops_operator_id`.
It asks the agent to sign it (`POST /api/operator-signature`, behind the sign-in) and calls `identify(operatorId, undefined, { userSignature })`.
Nothing is identified before that: the sign-in screens send no `identify`.
The signature is the lowercase hex HMAC-SHA256 of the id, keyed with the agent's `DEVTEAM_FEEDBACK_IDENTITY_SECRET`, which never leaves the agent.
The panel identifies again when the agent answers after failing to (a restored connection) while the identity carries no signature.
When the signature request fails - no secret on the agent (503), a refused sign-in, an unreachable agent - the panel identifies without a signature.
That request writes its own `api request` line and `$error` with its `route` and `method`, like every request through `api()`, and the panel adds one warn line (`operator identified without a signature`, see [Logs](#logs)).
Only a 200 reply without a signature is reported as an `$error` under `operator_identify`.
Signing out, or a sign-in the agent ends with a 401, calls `reset()` and drops the stored id, so the next session starts a fresh pseudonym; a signature that arrives after the reset identifies no one.
The operator's Google email, Supabase user id and access token, and any hash, prefix or derivative of them, are never used as the identity and never sent.

## Events

Every event also carries `tab` (the tab the operator was on) unless the property is explicitly overridden.

### Page Viewed

Fired on boot and on every tab change.

| Property | Type | Notes |
|---|---|---|
| `tab` | string | `Overview`, `Topics`, `Pipeline`, `Published`, `Betting links`, `Channels`, `Sessions` or `Settings`. Channels is not offered on a platform that does not distribute, and Betting links only on a betting site. |
| `path` | string | The SPA's path - constant in practice, kept for parity with the website. |

Owning screen: `App.tsx`.

### Topic Approved

A topic became an article and a generation run was queued.
One name for every surface, because the approval means the same thing wherever it was pressed.

| Property | Type | Notes |
|---|---|---|
| `count` | number | Topics approved in this action (the Topics list approves a selection). |
| `source` | string | `scout` for suggested topics, `manual` for operator-authored ones. |
| `surface` | string | `topics` (list bulk action), `draft-row` (draft confirm modal), `manual-drawer`. |
| `topic_id` | string | Present for single-topic approvals. |

Owning screens: `pages/Topics.tsx`, `pages/ManualTopicDrawer.tsx`.

### Topic Rejected

| Property | Type | Notes |
|---|---|---|
| `count` | number | Topics rejected in this action. |
| `surface` | string | `topics`. |

Owning screen: `pages/Topics.tsx`.

### Scout Run Queued

The operator added a topic search to the durable queue by hand.

| Property | Type | Notes |
|---|---|---|
| `surface` | string | `topics`. |

Owning screen: `pages/Topics.tsx`.

### Manual Topic Saved

The manual-topic drawer submitted a brief - as a draft, or on the way to an immediate approval.
`Topic Approved` fires alongside it in the approve case, so approvals stay countable in one place.

| Property | Type | Notes |
|---|---|---|
| `action` | string | `draft` (Save as draft) or `approve` (Approve & start now). |
| `mode` | string | `create` or `edit`. |
| `category` | string | Chosen category, one of the selected platform's. |
| `post_type` | string | One of the selected platform's post types, e.g. `article`, `guide` or `roundup`. |
| `edition_id` | string | The edition the piece is written for, e.g. `au`. |
| `event_bound` | boolean | Whether a kick-off time was given. Never the time itself. |
| `reference_count` | number | Reference materials attached. Never their contents. |
| `instructions_provided` | boolean | Whether the operator wrote instructions. Never the text. |
| `hero_image_provided` | boolean | Whether a hero image is attached to the brief. Never the file or its URL. |
| `topic_id` | string | Present on the approve path. |

Owning screen: `pages/ManualTopicDrawer.tsx`.

### Article Actioned

A pipeline-board action on one article: one name, with the action in a property.

| Property | Type | Notes |
|---|---|---|
| `action` | string | `retry_stage`, `test_stage`, `rerun_all`, `approve_publish`, `cancel`, `republish`, `reassemble`, `hero_image_attached`, `hero_alt_saved` or `hero_image_removed`. |
| `article_id` | string | The article acted on. |
| `stage` | string | The stage it was in - for `retry_stage` and `test_stage`, the stage the operator picked. |
| `status` | string | The status it was in. |
| `attempt` | number | The article's run attempt when the action was taken. |
| `surface` | string | `overview-stuck` when the action came from the Overview's stuck surface, `offers` when it came from the offer coverage screen; absent on the run detail. |

Owning screens: `pages/Pipeline.tsx` (article detail panel), `pages/Overview.tsx` (the stuck surface's row-level `Stop run` / `Cancel run`), and `pages/Offers.tsx` for `reassemble` and the approval taken from the coverage screen.
The recovery actions are reported by what they do, never by what the stage returned: no agent output, error text or prose leaves the panel.
The hero-image actions report only that an image was attached, re-labelled or removed - never the file, its name or its URL.

### Stuck Run Opened

The operator opened a wedged run from the Overview's **Stuck / timed out** surface.
Named separately from `Article Actioned` because it is triage navigation rather than an action on the article: it is what says whether the surface is doing its job.

| Property | Type | Notes |
|---|---|---|
| `article_id` | string | The run that was opened. |
| `stage` | string | The stage it is stuck in. Absent when the run was opened from the stop notice after leaving the surface. |
| `status` | string | `running` (past the soft bound) or `timed_out`. Absent when the run was opened from the stop notice after leaving the surface. |
| `surface` | string | `overview-stuck`. |

Owning screen: `pages/Overview.tsx`.

### Article Feedback Submitted

Operator feedback queued an editor pass.

| Property | Type | Notes |
|---|---|---|
| `article_id` | string | The article the feedback is for. |
| `feedback_length` | number | Characters of feedback. Never the feedback text. |
| `stage` | string | The stage the article was in. |

Owning screen: `pages/Pipeline.tsx`.

### Offer Saved

A per-offer record was attached, changed or detached on one product.

| Property | Type | Notes |
|---|---|---|
| `action` | string | `attached`, `updated` or `detached`. |
| `article_id` | string | The card the offer belongs to. |
| `slug` | string | The product's `/go/` slug. Never the destination URL, the price or the merchant. |
| `source` | string | `editor` for a hand-attached record; the sync's name once one takes it over. |

Owning screen: `pages/Offers.tsx`.

### Published Post Deleted

A live post was removed from Cloudflare D1.

| Property | Type | Notes |
|---|---|---|
| `slug` | string | The deleted post's slug. |
| `category` | string | Its category. |
| `post_type` | string | Its post type. |
| `removed_links` | number | Orphaned affiliate links cleaned up with it. |
| `status` | string | `rebuild_dispatched` or `rebuild_failed`. |

Owning screen: `pages/Published.tsx`.

### Published Post Hero Updated

The hero image of a post that is already live was replaced, re-labelled or removed.
This edits the Cloudflare D1 row directly, so it also covers posts written before the agent platform, which have no pipeline article behind them.

| Property | Type | Notes |
|---|---|---|
| `action` | string | `hero_image_attached`, `hero_alt_saved` or `hero_image_removed`. |
| `slug` | string | The post that was re-imaged. |
| `category` | string | Its category. |
| `post_type` | string | Its post type. |
| `status` | string | `rebuild_dispatched` or `rebuild_failed` - whether the site was asked to rebuild. |

Never the image, its file name or its URL.

Owning screen: `pages/Published.tsx`.

### Settings Saved

Platform settings were written. Shape only - which engines are configured and which enums are chosen.

| Property | Type | Notes |
|---|---|---|
| `publish_mode` | string | `approval`, `auto` or `draft`. |
| `worker_enabled` | boolean | Whether the pipeline worker runs. |
| `scout_interval_hours` | number | Autonomous scout interval, `0` = off. |
| `auto_articles_per_day` | number | How many articles a day the site starts and publishes on its own, `0` = off. None start unless `publish_mode` is `auto`. |
| `explainer_rotation` | boolean | Whether the site's automated articles alternate an evergreen explainer with each preview. |
| `max_revision_rounds` | number | |
| `max_assembly_rewrite_rounds` | number | How often assembly sends one article back to the writer. |
| `prose_engine` | string | The article-writing engine, e.g. `claude`, `codex` or `gemini`. |
| `claude_auth` | string | How Claude signs in, as chosen in Settings. |
| `codex_auth_mode` | string | How Codex signs in, as chosen in Settings. |
| `models_configured` | number | Per-agent model overrides set. |
| `gemini_key_set` | boolean | Whether a Gemini key is present. **Never the key.** |
| `claude_token_set` | boolean | Whether a Claude subscription token is present. **Never the token.** |
| `anthropic_key_set` | boolean | Whether an Anthropic API key is present. **Never the key.** |
| `codex_login_set` | boolean | Whether a ChatGPT login for Codex is present. **Never the login.** |
| `openai_key_set` | boolean | Whether an OpenAI API key is present. **Never the key.** |

Owning screen: `pages/Settings.tsx`.

### Advertising Saved

A site's Advertising settings were written from Settings.

| Property | Type | Notes |
|---|---|---|
| `open_spaces` | string | `house` (open offer spaces show 'Your brand here') or `hide`. |
| `contact_email_set` | boolean | Whether the site has a contact email. **Never the address.** |
| `status` | string | `rebuild_dispatched` or `rebuild_failed` - whether the site was asked to rebuild. |

Owning screen: `pages/Settings.tsx`.

### Social Posting Saved

A site's social posting setup (what it shares, when it posts and how its captions read) was written from Settings.

| Property | Type | Notes |
|---|---|---|
| `post_types` | number | How many post types are shared. |
| `categories` | number | How many categories are shared. |
| `daily_limit` | number | Posts one account may make on one local day. |
| `min_gap_minutes` | number | The least time between two posts on one account. |
| `hashtags` | number | How many hashtags are appended. **Never the tags or the voice notes.** |

Owning screen: `pages/Settings.tsx`.

### Channel Actioned

A social channel was connected, reconnected, disconnected, had its token replaced, or had its default link placement changed.
**Never carries the token, the secret name or the account id** - a pasted token is reported only as `value_present`.

| Property | Type | Notes |
|---|---|---|
| `action` | string | `connect`, `reconnect`, `replace_token`, `disconnect` or `placement_default`. |
| `provider` | string | The network, e.g. `facebook`. |
| `status` | string | The connection's status afterwards: `active`, `disabled` or `needs_reauth`. |
| `placement` | string | `placement_default` only: `first_comment` or `in_body`. |
| `value_present` | boolean | Connect/replace only: whether a token was pasted (false when a mounted secret was named). |

Owning screen: `pages/Channels.tsx`.

### Meta Sign-In Started

The operator pressed Continue with Facebook in the Connect or Replace token drawer, and the agent issued a sign-in.
**Counts and enums only** - never a token, the sign-in code or state, or a Page name.

| Property | Type | Notes |
|---|---|---|
| `provider` | string | The network the drawer was for, e.g. `facebook`. |

Owning screen: `pages/Channels.tsx`.

### Meta Sign-In Completed

The operator came back from Meta's dialog: the agent listed the Pages they can connect, Meta reported the sign-in cancelled, or it was refused (a declined permission, an expired or reused sign-in, or a code Meta would not exchange).

| Property | Type | Notes |
|---|---|---|
| `outcome` | string | `listed`, `cancelled` or `refused`, from `META_SIGN_IN_OUTCOMES`. |
| `count` | number | `listed` only: how many accounts the sign-in listed; 0 otherwise. |

Owning screen: `pages/Channels.tsx`.

### Operator Sign-In Started

The operator pressed Continue with Google on the sign-in screen.
**No identity** - never the Google email, the Supabase user id, the code or a token.

No properties beyond the shared context.

Owning screen: `App.tsx` (the sign-in card in `OperatorGate.tsx`).

### Operator Sign-In Completed

The operator came back from Google: the agent let them in, the agent or Supabase's admin sign-up hook refused the account (`not_allowed`), Google reported the sign-in cancelled, or it failed (an error from Google or Supabase, or a code Supabase would not exchange).
It fires once per return from Google, not when a kept session is restored.

| Property | Type | Notes |
|---|---|---|
| `outcome` | string | `allowed`, `not_allowed`, `cancelled` or `failed`, from `OPERATOR_SIGN_IN_OUTCOMES`. |

Owning screen: `App.tsx`.

### Operator Signed Out

The operator pressed Sign out, in the top bar or on the not-allowed screen.
A sign-in the agent ends with a 401 signs the panel out without this event.

| Property | Type | Notes |
|---|---|---|
| `surface` | string | `top-bar` or `sign-in`, from `SURFACES`. |

Owning screen: `App.tsx`.

### Meta Accounts Connected

The operator connected the accounts they ticked after a Meta sign-in.

| Property | Type | Notes |
|---|---|---|
| `count` | number | Accounts connected or reconnected. |
| `failed_count` | number | Ticked accounts the agent could not connect. |

Owning screen: `pages/Channels.tsx`.

### Distribution Item Actioned

An operator moved a queue item: a manual retry of a failed item, a manual release of a held one, or a per-item placement override.

| Property | Type | Notes |
|---|---|---|
| `action` | string | `retry`, `release`, `bulk_retry`, `bulk_release` or `placement`. |
| `provider` | string | The network the item is queued for. |
| `count` | number | Items actually moved (a bulk action skips any no longer in the right state). |
| `placement` | string | `placement` only: the placement chosen. |

Owning screen: `pages/Channels.tsx`.

### Platform Switched

The operator picked another platform in the header bar.
Fires only when the selection actually changed, not when the panel chooses the first platform on boot.

| Property | Type | Notes |
|---|---|---|
| `platform_id` | string | The platform switched to, e.g. `sleekdrops` or `peakodds`. |

Owning screen: `App.tsx`.

### Platform Profile Saved

A new version of the selected platform's profile was written.
**Never carries the profile text or the author's name** - only which platform, which version and how many fields changed.

| Property | Type | Notes |
|---|---|---|
| `platform_id` | string | The platform whose profile was saved. |
| `version` | number | The version the save created. |
| `count` | number | Fields that differ from the version before it. |

Owning screen: `pages/PlatformProfile.tsx`.

### Betting Link Added

A betting site's operator added a betting-app link on the Betting links tab.

| Property | Type | Notes |
|---|---|---|
| `slug` | string | The link's `/go/` slug. Never the destination URL or the partner name. |
| `edition_id` | string | The edition the link is for. |

Owning screen: `pages/BettingLinks.tsx`.

### Betting Link Edited

A betting-app link's partner name, destination, edition or offer was changed.

| Property | Type | Notes |
|---|---|---|
| `slug` | string | The link's `/go/` slug, which never changes. |
| `edition_id` | string | The edition the link is for after the edit. |

Owning screen: `pages/BettingLinks.tsx`.

### Live Link Opened

The operator followed a link out of the panel to something live: a published article on the site, the social post a channel published, one of the site's two deployed copies from the Overview's site card, the site's Advertise page from the Betting links tab, or a deal's page on the site or at its retailer from the Deals tab.
A copy with no address configured is not a link and reports nothing, and neither is the Advertise page of a site with no live address.
Each `target` is named from the `LIVE_LINK_TARGETS` map in `src/analytics.ts`.

| Property | Type | Notes |
|---|---|---|
| `target` | string | `site_article`, `social_post`, `site_production` (the site's live copy), `site_development` (its development copy), `site_advertise` (the live site's Advertise page), `site_deal` (a deal's page on the live site) or `retailer_page` (a deal's product page at its retailer). |
| `slug` | string | `site_article`, `site_deal` and `retailer_page` only: the article's or deal's slug. Never the retailer's address. |
| `provider` | string | `social_post` only: the network, e.g. `facebook`. Never the post's URL. |
| `platform_id` | string | `site_production`, `site_development` and `site_advertise` only: the site whose page was opened. Never its address. |
| `surface` | string | `published`, `channels`, `overview-site-card`, `betting-links` or `deals`. |

Owning screens: `pages/Published.tsx`, `pages/Channels.tsx`, `pages/Overview.tsx`, `pages/BettingLinks.tsx`, `pages/Deals.tsx`.

### Betting Link Removed

A betting-app link was removed. A link a published post still uses is refused by the agent and tracks nothing.

| Property | Type | Notes |
|---|---|---|
| `slug` | string | The removed link's `/go/` slug. |
| `edition_id` | string | The edition it was for. |

Owning screen: `pages/BettingLinks.tsx`.

### Deal Taken Down

An operator took a deal off the site from the Deals tab.
The take-down holds even when the site rebuild could not be asked for.

| Property | Type | Notes |
|---|---|---|
| `slug` | string | The deal's slug. Never its title, retailer, price or address. |
| `status` | string | `rebuild_dispatched` or `rebuild_failed` - whether the site was asked to rebuild, named from the `REBUILD_STATUSES` map in `src/analytics.ts`. |
| `surface` | string | `deals`. |

Owning screen: `pages/Deals.tsx`.

### Deals Settings Saved

A site's automatic deals switch or daily target was saved from the Deals tab.

| Property | Type | Notes |
|---|---|---|
| `enabled` | boolean | Whether the agent finds and checks deals on its own. |
| `daily_target` | number | How many deals a day it aims for, 0 to 20. |
| `surface` | string | `deals`. |

Owning screen: `pages/Deals.tsx`.

### Claude Usage Checked

The operator pressed **Check usage now** for the Claude subscription token, and the agent answered with a reading.

| Property | Type | Notes |
|---|---|---|
| `status` | string | `clear`, `held` (Claude stages are paused until a window resets), `not_read` (the check brought no reading) or `credential_rejected` (Anthropic refused the token). |
| `surface` | string | `settings`. |

Never the token, the usage figures' reasons or the error text.

Owning screen: `pages/Settings.tsx`.

### Claude Pool Token Actioned

The operator added, replaced, removed, switched on or off, or checked the usage of one Claude pool token in Settings, and the agent accepted it.
**Never carries the token, its name, its id or its Vault secret name.**

| Property | Type | Notes |
|---|---|---|
| `action` | string | `add`, `replace`, `remove`, `enable`, `disable` or `check`. |
| `status` | string | `check` only: `clear`, `held`, `not_read` or `credential_rejected`, as on Claude Usage Checked. |
| `surface` | string | `settings`. |

Owning screen: `pages/ClaudeTokenPool.tsx`.

### Claude Pool Rotation Switched

The operator turned the selected site's **Rotate across the token pool** switch on or off.

| Property | Type | Notes |
|---|---|---|
| `rotation` | boolean | Whether the site now rotates across the pool. |
| `surface` | string | `settings`. |

Owning screen: `pages/ClaudeTokenPool.tsx`.

### `$error` (SDK)

Every failure the panel sees is reported with `captureError`, so it ships a stack trace: the React error boundary, every catch site, the central failure path of `api()`, and the `window.onerror` / `unhandledrejection` listeners.
Message and stack are redacted; attributes are scrubbed like any other payload.

| Property | Type | Notes |
|---|---|---|
| `source` | string | `api`, `error_boundary`, `window_error` or `unhandled_rejection`. |
| `route` | string | The API path that failed, path-reduced. |
| `method` | string | HTTP verb. |
| `http_status` | number | Response status. |
| `duration_ms` | number | Time to the failure. |
| `server_trace_id` | string | The agent's trace id for that request - see below. |
| `action` | string | The operator action the call site was performing, named from `ACTIONS` in `analytics.ts` - see [Error actions](#error-actions). |
| `component_stack` | string | React component stack, redacted and truncated. Error boundary only. |
| `handled` | boolean | `false` for the global window listeners. |

An error object is reported at most once, and identical signatures are dropped inside a 10s window, so the 4s `usePoll` loop against an unreachable API reports once rather than fifteen times a minute.

#### Source maps

The build writes hidden source maps (`build.sourcemap: 'hidden'` in [`vite.config.ts`](../vite.config.ts)), so no bundle links to them, and the Dockerfile's admin stage deletes every `.map` before the agent's image copies the dist: the portal never serves them.
[`.github/workflows/upload-admin-sourcemaps.yml`](../../../.github/workflows/upload-admin-sourcemaps.yml) rebuilds the panel on every develop push and every release tag (`v*`), and uploads its maps to Test's analytics under the release the portal reports there, so an error's stack shows its original file and line in Test's Logs.
A tagged release uploads under its tag (`v0.37.0`), which Hera reports as its release version; a develop commit, deployed untagged, uploads under the commit's first 7 characters.
A manual run works the same way from develop or a release tag, and from no other ref.
It reads `DEVTEAM_ANALYTICS_SOURCEMAP_KEY` (secret) and `DEVTEAM_ANALYTICS_HOST` (variable) from the GitHub `test` environment.
With either empty, or when the upload is refused, it leaves a warning on the run and still succeeds.

## Surfaces

Every event and failure report that says where in the panel it happened names its `surface` prop from the `SURFACES` map in `src/analytics.ts`.
`src/taxonomy.test.ts` fails when a value is missing here or listed here without a constant.

- `topics` - the Topics tab.
- `draft-row` - a draft topic's row on the Topics tab.
- `manual-drawer` - the manual topic drawer.
- `pipeline` - the Pipeline tab and its article detail panel.
- `overview-site-card` - the Overview's site card and its Production and Development links.
- `overview-stuck` - the Overview's stuck-run surface.
- `offers` - the offer coverage and editor.
- `published` - the Published tab.
- `channels` - the Channels tab and its distribution queue.
- `betting-links` - the Betting links tab and its Ad slots.
- `deals` - the Deals tab and its automatic deals settings.
- `settings` - the Settings tab and the platform profile.
- `sign-in` - the screens shown before the agent lets the operator in: sign-in, not allowed, check failed.
- `top-bar` - the panel's header bar, with the signed-in account and Sign out.

## Error actions

Every `captureError` call names the operator action it failed in from the `ACTIONS` map, as snake_case `<object>_<verb>`; `captureError` only accepts a map value.
`src/taxonomy.test.ts` fails when a value is missing here or listed here without a constant.

- `platforms_load` - loading the platform list for the header switcher.
- `data_poll` - a tab's periodic `usePoll` read.
- `scout_run_queue` - queueing a topic search.
- `topic_approve` - approving topics, from the list or a draft row.
- `topic_reject` - rejecting topics.
- `manual_topic_draft` - saving a manual topic as a draft.
- `manual_topic_approve` - approving a manual topic from the drawer.
- `article_load` - loading the article detail panel.
- `article_cancel` - cancelling a run, from the detail panel or the stuck surface.
- `article_publish_approve` - approving an article for publishing.
- `article_republish` - republishing an article.
- `article_rerun` - re-running an article from the start.
- `article_reassemble` - reassembling an article from the offer coverage screen.
- `stage_retry` - retrying an article from a stage.
- `stage_test` - running a stage in isolation.
- `article_feedback_send` - sending editor feedback.
- `hero_image_attach` - attaching a hero image.
- `hero_alt_save` - re-labelling a hero image.
- `hero_image_remove` - removing a hero image.
- `offer_save` - attaching or updating an offer.
- `offer_detach` - detaching an offer.
- `published_post_delete` - deleting a live post.
- `settings_load` - loading the settings.
- `settings_save` - saving the settings.
- `advertising_save` - saving the site's Advertising settings.
- `social_posting_save` - saving the site's social posting setup.
- `claude_usage_check` - checking the Claude subscription's usage now.
- `claude_pool_token_add` - adding a token to the Claude token pool.
- `claude_pool_token_replace` - replacing a Claude pool token.
- `claude_pool_token_remove` - removing a Claude pool token.
- `claude_pool_token_switch` - switching a Claude pool token on or off.
- `claude_pool_token_check` - checking one Claude pool token's usage now.
- `claude_pool_rotation_switch` - turning the site's token pool rotation on or off.
- `platform_profile_load` - loading the platform profile.
- `platform_profile_history_load` - loading the profile's version history.
- `platform_profile_save` - saving the platform profile.
- `placement_default_save` - changing a channel's default link placement.
- `distribution_item_load` - loading a queue item's detail.
- `distribution_item_retry` - retrying queue items.
- `distribution_item_release` - releasing held queue items.
- `distribution_placement_save` - overriding a queue item's placement.
- `channel_connect` - connecting a channel.
- `channel_token_replace` - replacing or reconnecting a channel's token.
- `channel_disconnect` - disconnecting a channel.
- `betting_link_add` - adding a betting-app link.
- `betting_link_edit` - editing a betting-app link.
- `betting_link_remove` - removing a betting-app link.
- `deal_take_down` - taking a deal off the site.
- `deals_settings_save` - saving the automatic deals switch and daily target.
- `operator_identify` - a signature reply from the agent that carries no signature.
- `meta_sign_in_start` - starting a Continue with Facebook sign-in.
- `meta_sign_in_exchange` - handing the agent the code Meta sent the operator back with.
- `meta_accounts_connect` - connecting the accounts ticked after a Meta sign-in.
- `operator_sign_in_start` - leaving for Google from Continue with Google.
- `operator_sign_in_exchange` - trading the code Google sent the operator back with for a Supabase session.
- `operator_check` - restoring the kept session, or asking the agent whether the signed-in operator may use the panel (`GET /api/me`).
- `operator_sign_out` - ending the Supabase session from Sign out.

## Logs

`analytics.log.info/warn/error` lines are emitted at panel boot, once per API request, and once when the operator is identified without a signature.
Each line carries the session's trace id plus the distinct and session ids, so the logs around an error are findable by the same id.

Every request through `api()` writes exactly one line, once its outcome is known ([`src/api-log.ts`](../src/api-log.ts)):

| Outcome | Severity | When |
|---|---|---|
| `ok` | info | The agent answered below 400. |
| `refused` | warn | The agent answered 4xx. |
| `failed` | error | The agent answered 5xx, or never answered. |
| `timeout` | error | The request was aborted. |

The body is `api request <outcome>`, and the attributes are `operation` (`api_request`), `outcome`, `method`, `route`, `duration_ms`, `status` (left out when the agent never answered) and, on a refusal or failure, `server_trace_id`.
A refusal or failure is also reported with `captureError`, so it carries its stack.

When the agent does not sign the operator's id, [`src/operator-identity.ts`](../src/operator-identity.ts) writes one more line on top of that request's own line: `operator identified without a signature` at warn, with `operation` `operator_identify` and `outcome` `unsigned`.
Log attributes go through the same scrub, and bodies - which interpolate the request path - are redacted the same way error messages are, so nothing reaches the Logs view that the event pipeline would have dropped.

## The `X-Devteam-Trace-Id` contract

This is how a client error found in the Analytics tab leads to the server-side logs of the same request.

1. `apps/admin/src/api.ts` - the panel's single fetch chokepoint - sends `X-Devteam-Trace-Id: <analytics.getTraceId()>` on **every** call to the agent API.
   When analytics is disabled the trace id is empty and the header is omitted entirely.
2. `apps/agent/src/api/trace.ts` runs as Hono middleware on `/api/*`.
   It adopts `X-Devteam-Trace-Id`, lower-cased, when it is 32 hex characters.
   A panel built before that header sends `X-Trace-Id`, which is still adopted when it matches `^[A-Za-z0-9-]{8,64}$`.
   Anything else gets a fresh 32-hex-character id - an unvalidated id would land in log lines.
3. The id is held in `AsyncLocalStorage` for the duration of the request, so every line `apps/agent/src/lib/log.ts` writes carries it as `trace_id`.
   One `request` line per call records method, path, status and duration.
4. The id is echoed back on the response as `X-Trace-Id`, and CORS exposes that header so the browser can read it.
5. `app.onError` logs any uncaught route error with its stack under the same id and returns `{ error, traceId }` - the existing `{ error }` shape the panel already reads, with the id added.
   `api()` attaches it to its own error report as `server_trace_id`.

The trace id deliberately stops at the HTTP boundary.
An API request and a pipeline stage run are decoupled by a database poll, so an `AsyncLocalStorage` id cannot flow into stage execution.
Where a request enqueues asynchronous work (topic approve, manual-topic approve, article retry, publish approval, feedback), the log line records the trace id **together with** the topic or article id - that entity id is what joins the worker's later `[pipeline]` lines back to the originating request.

The agent exports its own traces and logs to Hera Analytics ([`apps/agent/src/lib/telemetry.ts`](../../agent/src/lib/telemetry.ts)), and the shared trace id is what correlates the two halves.

## Verification

Last verified: 2026-12-13.

### Automated

- `pnpm --filter @hulaki/admin test` - the property scrub (secrets and prose dropped, allowlisted dimensions kept, URLs path-reduced, errors redacted but always carrying a stack) and the error de-duplication.
- `pnpm --filter @hulaki/agent test` - the log-line formatter, the trace-id resolution (including hostile headers), and `src/api/server.test.ts`, which drives the real Hono app with the panel's own verbs and headers to assert the header echo, the traced request line, the traced 401 for a missing sign-in, the `{ error, traceId }` shape and the CORS preflight.
- `pnpm --filter @hulaki/admin build` (`tsc --noEmit && vite build`) and `pnpm --filter @hulaki/agent check`.

### End to end

Run `./up.sh`, open the panel, and confirm in the browser console (`[analytics]` prefix) that each instrumented action emits exactly one event.
Then force a failure (stop the API, or sign in with an account missing from `admin_operators`) and confirm a single `[analytics] error captured` line with a stack, and that `.run/agent.log` holds a line with the identical `trace_id`.
Finally, restart the agent with an empty `DEVTEAM_ANALYTICS_INGEST_KEY` and confirm the panel still works, warns once, and sends no `X-Devteam-Trace-Id`.
