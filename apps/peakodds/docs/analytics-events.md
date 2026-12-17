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

No event, property or log line carries a secret, personal data or a query string: the two events' properties are fixed values, page paths go through `pagePath`, and error messages and stacks go through `scrubbedError`.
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
