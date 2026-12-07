# Analytics events

This is the list of analytics events the PeakOdds site sends to DevTeam Analytics, with their properties and when each fires.
Event names live in the `EVENTS` map in [`src/lib/analytics-events.ts`](../src/lib/analytics-events.ts), and `src/lib/analytics-events.test.ts` fails when an event there and its section here disagree.

## How tracking is wired

- Nothing is sent, held or stored before a reader accepts analytics in the consent banner or on the cookies page.
  [`src/scripts/consent.ts`](../src/scripts/consent.ts) starts analytics through `onConsent`, and [`src/scripts/analytics.ts`](../src/scripts/analytics.ts), the only module that imports `@getdevteam/analytics-web`, loads the client.
- Events are sent only through `trackEvent`, with a name from `EVENTS`.
  An event tracked before the reader accepts is dropped.
  One tracked after they accept but before the client has loaded is held and sent once it runs.
  Withdrawing consent drops anything still held.
- The SDK also sends page views (`$pageview`) and uncaught errors and unhandled promise rejections (`$error`) on its own.
  Those are the SDK's events, so they have no entry in `EVENTS`.
- With `PUBLIC_DEVTEAM_FLAGS_HOST` set, the SDK's feedback control shows its feedback button to the readers the environment's feedback audience includes.
  The form shows the reader a screenshot of the page, which is sent, with anything they drew on it, only when they choose to send their feedback.
- Every event and error carries the release version and commit the build was given, and every feedback report the version.
- Withdrawing consent stops all of it and deletes what the client and the feedback control stored on the device (`src/lib/consented-analytics.ts`).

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
