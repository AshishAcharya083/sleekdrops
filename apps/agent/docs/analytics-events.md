# Agent analytics events

This is the canonical reference for the product events the agent sends to Hera Analytics.
They measure what the pipeline achieved, beside the traces and log lines the agent already exports over OpenTelemetry (`src/lib/telemetry.ts`, service name `hulaki-agent`).
The admin panel's events are in [`apps/admin/docs/analytics-events.md`](../../admin/docs/analytics-events.md), the sites' in their own apps' `docs/analytics-events.md`.

Keep this doc and the code in sync.
Event names live in the `AGENT_EVENTS` map in [`src/lib/productEvents.ts`](../src/lib/productEvents.ts), and [`src/lib/productEvents.test.ts`](../src/lib/productEvents.test.ts) fails when a name in that map has no section under [Events](#events), or a section here names an event the map does not have.

## How tracking is wired

Every event goes through `trackAgentEvent` in [`src/lib/productEvents.ts`](../src/lib/productEvents.ts), the one agent module that posts to `<DEVTEAM_ANALYTICS_HOST>/v1/ingest/events` (`[agent.analytics-events]`, checked in [`src/architecture.test.ts`](../src/architecture.test.ts)).

- **Same switch as telemetry.** It sends with the host and the write-only server key the OpenTelemetry export uses (`config.telemetry`: `DEVTEAM_ANALYTICS_HOST` and `DEVTEAM_ANALYTICS_SERVER_KEY`) in an `X-DevTeam-Key` header.
  With either empty it makes no request at all, exactly as telemetry export is off; no other setting turns it on.
- **Hosted agent only.** The agent is hosted only in Hera's Test environment, so these events arrive in Test's Analytics tab, never Development's.
  A local agent sends them only to the host its own `.env` names.
- **Never in a stage's way.** An event is sent once the stage's move has been committed, started without being awaited, with one request bounded by `EVENTS_INGEST_TIMEOUT_MS` (2 seconds).
  A timeout, an error or a refused answer is one `analytics event dropped` warn line (`operation`, `outcome`, `event`, `article_id`, `duration_ms`, and the `status_code` of a refusal) and the event is lost; nothing is retried.
- **Release.** Every event carries the release the agent's spans report: `context.app_version` is the release version, or the commit's first 7 characters when there is none, and `context.commit_sha` the full commit.
- **Ids, counts and enums only.** No draft text, title, keyword or validator message is ever a property.
  `distinct_id` is the article's id, so the events of one article join as one person in a funnel.

## `app_source`

Every event carries `app_source` = `agent`, from the exported `APP_SOURCE` constant, stamped after the event's own properties so no call site can relabel it.
It tells the agent's events apart from the admin panel's (`admin`) and the sites' (`sleekdrops`, `puntergang`).

## Events

### `assembly_sent_back`

Fires when the assemble stage's check rejects a draft and the article has rewrite rounds left (`max_assembly_rewrite_rounds`), so it goes back to the edit stage with the problems as `Assembly - ` issues ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts), `sendBackFromAssembly`).
It is sent once per send-back, after the move back to edit has been committed, beside one `assembly sent back` info line with the same ids and counts.
It is not sent when the stage's result is dropped (its lease was lost or the article moved on), nor when the rounds are spent and the stage fails for a person.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | The platform it is written for, such as `sleekdrops` or `peakodds`. |
| `round` | The send-back round this one used, from 1. |
| `max_rounds` | The platform's `max_assembly_rewrite_rounds` when it was sent back. |
| `problem_count` | How many problems the assembly check found. |
| `failed_rules` | The names of the assembly rules that failed, each once and sorted, such as `picks table` or `contract`. |
| `app_source` | `agent`. |

### `article_assembled_after_send_back`

Fires when an article that was sent back from assembly passes the assemble stage and its move to the image stage has been committed.
It is sent once per send-back cycle: passing clears the pending `Assembly - ` issues, so assembling the same article again sends nothing, and an article that assembles first time never sends it.
With `assembly_sent_back` it makes a per-article funnel: sent back, then assembled cleanly instead of stalling for a person.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | The platform it is written for. |
| `send_back_rounds` | How many send-back rounds it took before assembly passed. |
| `app_source` | `agent`. |
