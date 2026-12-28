# Analytics events

This is the list of analytics events the PeakOdds site (PunterGang) sends to Hera Analytics, with their properties and when each fires.
Event names live in the `EVENTS` map in [`src/lib/analytics-events.ts`](../src/lib/analytics-events.ts), and `src/lib/analytics-events.test.ts` fails when an event there and its section here disagree.

## How tracking is wired

- Nothing is sent, held or stored before a reader accepts analytics in the consent banner or on the cookies page.
  The choice is stored with `CONSENT_VERSION` ([`src/lib/consent.ts`](../src/lib/consent.ts)); a choice saved under an older version counts as none, so the banner asks again.
  A GPC or Do-Not-Track signal ([`src/lib/privacy-signal.ts`](../src/lib/privacy-signal.ts)) keeps analytics off over any saved or new choice: the banner stays hidden and the cookies page shows the switch locked off.
  [`src/scripts/consent.ts`](../src/scripts/consent.ts) starts analytics through `onConsent`, and [`src/scripts/analytics.ts`](../src/scripts/analytics.ts), the only module that imports `@getdevteam/analytics-web`, loads the client.
- Events are sent only through `trackEvent`, with a name from `EVENTS`.
  An event tracked before the reader accepts is dropped.
  One tracked after they accept but before the client has loaded is held and sent once it runs.
  Withdrawing consent drops anything still held.
- Each start of the client sends one page view (`$pageview`) of the page it started on, as the first event of the client's session and before any held event, so an accept is one session with one page view in it.
  The SDK's own page-view tracking is off; the start sends this page view itself once it has set `app_source`, so the page view is labelled like every other event.
  The page view's `url` is the path alone (`pagePath` in [`src/lib/analytics-events.ts`](../src/lib/analytics-events.ts)): no origin, query string or fragment, and no trailing slash.
  The same reducer is the SDK's `pageUrl`, so log lines, errors and feedback reports name the page the same way.
- Uncaught errors and unhandled promise rejections are sent as `$error` with an error log line, through the SDK's `captureError`.
  The SDK's own error capture is off: the start listens for them itself and passes each through `scrubbedError` in [`src/lib/analytics-events.ts`](../src/lib/analytics-events.ts), which strips query strings, fragments and emails from the message and stack, and names a thrown value that is neither an Error nor a string by its type alone.
  `$pageview` and `$error` are the SDK's events, so they have no entry in `EVENTS`.
- With `PUBLIC_DEVTEAM_FLAGS_HOST` set, the SDK's feedback control shows its feedback button to the readers the environment's feedback audience includes.
  The form shows the reader a screenshot of the page, which is sent, with anything they drew on it, only when they choose to send their feedback.
- Every event and error carries the release version and commit the build was given, and every feedback report the version.
- Withdrawing consent stops all of it and deletes what the client and the feedback control stored on the device (`src/lib/consented-analytics.ts`).

## `app_source`

Every event and log line the client sends carries `app_source` = `puntergang`, `$session_start`, `$pageview` and `$error` included, so PunterGang's reports can be told apart from SleekDrops' (`sleekdrops`) and the admin panel's (`admin`) in one Hera environment (`[repo.analytics-app-source]`).
The value is the one exported `APP_SOURCE` constant in [`src/lib/analytics-events.ts`](../src/lib/analytics-events.ts), set with the SDK's `setGlobalProperties()` as the client starts, before it sends anything; no call site writes it.
The SDK keeps it under `peakodds_analytics.devteam_analytics.global_props`, which withdrawing consent deletes with the client's other data.
Google Analytics does not receive it.

To see PunterGang's events in Hera, open the **Events** tab and search for `puntergang`; the search matches property values as well as event names.
For a trend, funnel or breakdown, add a property filter `app_source = puntergang`, or break the chart down by `app_source`.

SDK limits: `@getdevteam/analytics-web` 0.13 adds global properties to neither `$identify` (never called on this site) nor feedback reports, so those carry no `app_source`.

No event, property or log line carries a secret, personal data or a query string: the events' properties are fixed values or offer slugs, page paths go through `pagePath`, and error messages and stacks go through `scrubbedError`.
`pagePath`, `stripUrlQueries` and `redactEmails` mirror SleekDrops' `normalizePath` and `pii.ts`, and both apps' tests pin them to the same examples.

## Events

### `edition_chosen`

Fires when a reader picks an edition from the header switcher or the footer link (`[data-edition-choice]`, in [`src/scripts/edition-choice.ts`](../src/scripts/edition-choice.ts)).
The edition cookie is saved for every reader; the event is sent only when they have accepted analytics.
The link navigates away at once, so an `edition_chosen` held because the client was still loading is lost with the page; once the client runs, the SDK flushes it as the page unloads.

| Property | Value |
| --- | --- |
| `edition` | The id of the edition picked: `au` or `global`. |

### `analytics_enabled`

Fires when a reader's analytics choice changes from not granted (no choice yet, or a refusal) to granted.
It never fires on a page load, or when a reader saves the choice they already had.

| Property | Value |
| --- | --- |
| `source` | Where they turned analytics on: `banner` (the consent banner) or `preferences` (the form on the cookies page). |

### `promo_copy`

Fires when a reader presses the Copy control beside an offer's promo code ([`src/scripts/copy-text.ts`](../src/scripts/copy-text.ts)), whether the clipboard took the code or the code was selected for them to copy by hand.
Only a control marked `data-copy-kind="promo"`, with the offer's `data-offer-slug` and `data-offer-placement`, sends it, so copying any other text (`data-copy-kind="text"`), such as an email address, sends nothing.
It is sent only when the reader has accepted analytics.

| Property | Value |
| --- | --- |
| `slug` | The slug of the offer whose code was copied, such as `sportsbet-au`. |
| `placement` | The offer space the code was copied in: `home`, `preview_rail` or `guide_end`. |

### `offer_click`

Fires when a reader follows an offer's 'Go to <partner>' link (`[data-offer-link]`, in [`src/scripts/offer-boards.ts`](../src/scripts/offer-boards.ts)), with a click or a middle-click.
The link opens the partner's `/go/` address in a new tab, so the page that sends the event stays open.
It is sent only when the reader has accepted analytics.

| Property | Value |
| --- | --- |
| `slug` | The slug of the offer whose link was followed, such as `sportsbet-au`. |
| `placement` | The offer space the link was followed from: `home`, `preview_rail` or `guide_end`. |
| `edition` | The id of the edition the offer was shown in: `au` or `global`. |

### `advertise_email_click`

Fires when a reader follows 'Email us' on the Advertise page's contact card (`[data-advertise-click="email"]`, in [`src/scripts/advertise-clicks.ts`](../src/scripts/advertise-clicks.ts)), with a click or a middle-click.
The link opens the reader's mail app, so the page that sends the event stays open.
It never carries the contact address, and is sent only when the reader has accepted analytics.

| Property | Value |
| --- | --- |
| `edition` | The id of the edition whose Advertise page it was: `au` or `global`. |
| `source` | Where the link was: `contact_card`. |

### `advertise_copy`

Fires when a reader presses 'Copy address' on the Advertise page's contact card (`[data-advertise-click="copy"]`), whether the clipboard took the address or it was selected for them to copy by hand.
The Copy control copies it as `data-copy-kind="text"`, so this is the only event the press sends; it is not a `promo_copy`.
It never carries the contact address, and is sent only when the reader has accepted analytics.

| Property | Value |
| --- | --- |
| `edition` | The id of the edition whose Advertise page it was: `au` or `global`. |
| `source` | Where the control was: `contact_card`. |

### `advertise_link_click`

Fires when a reader follows the footer's 'Advertise with us' pill (`[data-advertise-click="footer"]`) to the edition's Advertise page, with a click or a middle-click.
The pill is on every page's footer only while the Advertising settings hold a contact address.
A link followed in the same tab leaves the page at once, so an event held because the client was still loading is lost with the page; once the client runs, the SDK flushes it as the page unloads.
It is sent only when the reader has accepted analytics.

| Property | Value |
| --- | --- |
| `edition` | The id of the edition the footer was in: `au` or `global`. |
| `source` | Where the link was: `footer`. |

### `calculator_used`

Fires when a calculator first shows a worked-out bet, and again each time the bet's shape changes while it shows one: another bet type, a selection added or removed, or each way turned on or off.
The bet calculator, on the main bet calculator page and every bet type's landing page, sends it once a return shows ([`src/scripts/bet-calculator.ts`](../src/scripts/bet-calculator.ts)); the AU flexi calculator sends it once a flexi percentage shows ([`src/scripts/exotics-calculator.ts`](../src/scripts/exotics-calculator.ts)).
Typing a different stake, odds or dividend into the same bet sends nothing new.
The odds converter and the lay calculator have no bet type or selections, so they send no event.
It never carries a stake, odds, dividend, deduction or result: [`src/lib/calculator-events.ts`](../src/lib/calculator-events.ts) builds it from the four fields below alone.
It is sent only when the reader has accepted analytics.

| Property | Value |
| --- | --- |
| `calculator` | The slug of the calculator page, such as `bet-calculator`, `lucky-15-calculator` or `flexi-calculator`. |
| `bet_type` | The bet type chosen, such as `multi`, `lucky-15` or `same-game-multi`; on the flexi calculator `trifecta`, `first-four` or `quaddie`. |
| `selections` | How many selections the bet has (1 for a same game multi); on the flexi calculator, how many runners are picked. |
| `each_way` | `true` when each way is on, otherwise `false`; always `false` on the flexi calculator. |

### `dutching_used`

Fires when the dutching calculator first shows a worked-out split, and again each time the number of selections it splits the stake across changes while it shows one ([`src/scripts/dutching-calculator.ts`](../src/scripts/dutching-calculator.ts)).
Typing a different stake or odds over the same number of selections sends nothing new.
It never carries a stake, odds or result: [`src/lib/dutch-view.ts`](../src/lib/dutch-view.ts) builds it from the two fields below alone.
It is sent only when the reader has accepted analytics.

| Property | Value |
| --- | --- |
| `calculator` | The slug of the calculator page: `dutching-calculator`. |
| `selections` | How many selections with odds the stake is split across, 2 to 20. |

### `post_link_copied`

Fires when a reader presses Copy on a post's share-link row under its masthead ([`src/components/article/ShareLink.astro`](../src/components/article/ShareLink.astro), wired by [`src/scripts/copy-text.ts`](../src/scripts/copy-text.ts)), on an article, a guide or a match preview, whether the clipboard took the link or the link was selected for them to copy by hand.
Only a control marked `data-copy-kind="link"`, with the post's `data-post-slug`, `data-post-type` and `data-post-edition`, sends it; it is not a `promo_copy` or an `advertise_copy`.
It never carries the URL, and is sent only when the reader has accepted analytics.

| Property | Value |
| --- | --- |
| `slug` | The post's slug. |
| `post_type` | `article`, `guide` or `preview`. |
| `edition` | The id of the edition whose page it was: `au` or `global`. |
| `method` | `clipboard` when the clipboard took the link, `manual` when it was selected for the reader to copy by hand. |

## Server-side events

These events are sent by a Pages Function, not the browser, through the sink in [`src/lib/function-telemetry.ts`](../src/lib/function-telemetry.ts).
Their names live in `SERVER_EVENTS` in [`src/lib/analytics-events.ts`](../src/lib/analytics-events.ts), apart from `EVENTS`, so `trackEvent` cannot send them.
They are sent only from a preview build (the develop site), never from production; see [Pages Function logs](#pages-function-logs) for why.
Every one carries the fixed `distinct_id` `pages-function` and a session id minted for the request, never a reader's own ids, so it is not joined to that reader's page views: a funnel from `$pageview` to one of these events counts them side by side, not per reader.

### `go_link_followed`

Fires when `functions/go/[slug].js` answers a GET of `/go/<slug>` with its 302 to the betting app's site ([`src/lib/go-redirect.ts`](../src/lib/go-redirect.ts)).
A HEAD answered 302, a 404 (a dead link) and a 405 send no event; the Function's log line counts those.

| Property | Value |
| --- | --- |
| `slug` | The `/go/` slug followed, such as `sportsbet-au`. |
| `app_source` | `puntergang`, stamped by the sink. |

## Pages Function logs

Each Pages Function writes one log line per request it answers, under its own service name, through [`src/lib/function-telemetry.ts`](../src/lib/function-telemetry.ts).
The Response is built first and delivery is handed to `waitUntil`, so telemetry never delays or changes it; a batch the ingest refuses or does not answer within `INGEST_TIMEOUT_MS` (2 seconds) is lost and noted on the Function's console.

The ingest key and host come from `functions/_data/analytics-config.mjs`, which `scripts/generate-function-analytics.mjs` writes on every build from the build's `PUBLIC_DEVTEAM_*` values ([`src/lib/function-analytics-config.ts`](../src/lib/function-analytics-config.ts)), never from the Function's runtime settings.
Only a preview build (any `PUBLIC_SITE_ENV` but `production`) with both a key and a host gets them, so only the develop site reports.
A production build writes an empty key and host even with the Hera production switch on, because a Function cannot see whether the reader accepted analytics.

No line carries an IP address, user agent, cookie, query string, full URL, country code, device or visitor id, or the ingest key.
Every line carries `app_source` = `puntergang` and the build's release, and all lines of one request share a trace id.

### `puntergang-web-go`

`functions/go/[slug].js`, the `/go/<slug>` betting-link redirect: one line per request.

| Attribute | Value |
| --- | --- |
| `operation` | `go_redirect`. |
| `outcome` | `ok` for a 302, `failed` for a 404 or a 500, `refused` for a 405. |
| `status` | `302`, `404`, `405`, or `500` when building the redirect threw. |
| `duration_ms` | How long the Function took to decide. |
| `reason` | For a 404 only: `malformed_slug`, `unknown_slug`, `expired` or `not_https`. |
| `slug` | The slug, only when it is well-formed; a malformed one is never echoed. |
| `error_name`, `error_message`, `stack` | For a 500 only: the exception that broke the redirect. |

The severity is `info` for a 302, `warn` for a 405 and `error` for a 404 or a 500.

### `puntergang-web-edition`

`functions/index.js`, the `/` edition redirect: one `info` line per GET or HEAD it redirects.
Any other method falls through to the static site and writes nothing.

| Attribute | Value |
| --- | --- |
| `operation` | `edition_redirect`. |
| `outcome` | `ok`. |
| `status` | `302`. |
| `duration_ms` | How long the Function took to decide. |
| `edition` | The edition the reader was sent to: `au` or `global`. |
| `edition_source` | What chose it: `cookie` (the reader's saved choice), `country` (an edition for their country) or `default` (Global). |
