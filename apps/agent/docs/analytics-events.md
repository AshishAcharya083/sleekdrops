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
- **Never in a stage's way.** An event is sent once the stage's move has been committed (all but `research_started`, below), started without being awaited, with one request bounded by `EVENTS_INGEST_TIMEOUT_MS` (2 seconds).
  A timeout, an error or a refused answer is one `analytics event dropped` warn line (`operation`, `outcome`, `event`, `article_id` where the event has one, `platform_id`, `duration_ms`, and the `status_code` of a refusal) and the event is lost; nothing is retried.
- **Release.** Every event carries the release the agent's spans report: `context.app_version` is the release version, or the commit's first 7 characters when there is none, and `context.commit_sha` the full commit.
- **Ids, counts and enums only.** No draft text, title, keyword or validator message is ever a property.
  The assembly events, `article_approval_decided` and `research_facts_found` count under the article's id as their `distinct_id`, so the events of one article join as one person in a funnel.
  The daily publishing events count under the platform's id instead, so one site's `daily_auto_topic_enabled`, `daily_article_scheduled` and `daily_article_published` join as one funnel.
  So do the topic scout's: one site's `scout_run_completed` and `topic_approved` join as one funnel.
  The image stage's `article_image_stage_started` and `hero_image_found` count under the article's id, so they join as one funnel per article.
  So do research's `research_started` and `research_evidence_accepted`, and PunterGang's `puntergang_article_written` and `puntergang_article_published`: each pair joins as one funnel per article.
- **When it happened.** An event's `timestamp` is when it was sent, except `article_image_stage_started`, which carries the moment the image agent started, so it always comes before the `hero_image_found` sent beside it.
  `research_started` is the one event sent as a stage begins work rather than once its move is committed, so it counts the runs that fail as well as the ones that get through.

## `app_source`

Every event carries `app_source` = `agent`, from the exported `APP_SOURCE` constant, stamped after the event's own properties so no call site can relabel it.
It tells the agent's events apart from the admin panel's (`admin`) and the sites' (`sleekdrops`, `puntergang`).

## Events

### `assembly_sent_back`

Fires when the assemble stage's check rejects a draft and the article has rewrite rounds left (`max_assembly_rewrite_rounds`), so it goes back to the edit stage with the problems as `Assembly - ` issues ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts), `sendBackFromAssembly`).
It is sent once per send-back, after the move back to edit has been committed, beside one `assembly sent back` info line with the same ids and counts.
It is not sent when the stage's result is dropped (its lease was lost or the article moved on), nor when the rounds are spent and the article is turned down.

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
With `assembly_sent_back` it makes a per-article funnel: sent back, then assembled cleanly instead of being turned down.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | The platform it is written for. |
| `send_back_rounds` | How many send-back rounds it took before assembly passed. |
| `app_source` | `agent`. |

### `article_approval_decided`

Fires when the approver has decided about an article on a site whose `publish_mode` is `auto`: approved, so it goes on to publish, or held for a person ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts), `approveStage`).
It is sent once the move to the publish stage has been committed, beside one `article approval decided` info line with the same properties.
An article gets to the approver only when its site is on `auto` once its image is settled, so nothing is sent for one that was on `approval` or `draft` by then, nor when the stage's result is dropped.
When the site is off `auto` by the time the approver has decided, because it was taken off meanwhile or the article was run again from there, the event still goes out, and an article with `decision` `approved` waits for a person all the same.
Counted per site per week, `held` is how often a person is still needed, and `approved` with `review_passed` false is how many articles were approved on the approver's word alone.
The approver itself writes one `approval edits refused` warn line for each reading in which an edit was not made (`operation` `approval_edits`, `outcome` `refused`, `article_id`, `platform_id`, `reading`, `edits_refused`, `graphic_edits_refused` and `broke_page`, whether the reading's edits broke the assembled page together).
It writes it as soon as that reading's edits are settled, so the line is there even when the stage fails or its result is dropped and no event goes out.
Neither the line nor the event ever carries the words an edit quoted, why it was refused or the assembly check's message.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | The platform it is written for. |
| `decision` | `approved` or `held`. |
| `review_passed` | Whether the SEO review had passed it before the approver saw it. |
| `edits` | How many sentences the approver cut or reworded. |
| `graphic_edits` | Of `edits`, how many were words inside a graphic. |
| `edits_refused` | How many edits it asked for were not made, over every reading: each refused edit, and each edit of a reading whose edits broke the assembled page together. `0` when nothing was refused. |
| `graphic_edits_refused` | Of `edits_refused`, how many were words inside a graphic. |
| `reasons` | How many points it left for a person to settle. `0` when it approved, and when it held the article without a reading or on an answer that could not be used. When an edit broke the page, it counts the points that were still open, which can be none. |
| `daily_auto` | Whether the site started the article on its own. |
| `app_source` | `agent`. |

### `daily_auto_topic_enabled`

Fires when a save of `PUT /api/settings` turns daily publishing on for a site ([`src/api/server.ts`](../src/api/server.ts)).
Daily publishing is on when `auto_articles_per_day` is above 0 and `publish_mode` is `auto` (`dailyPublishingOn` in [`src/pipeline/dailyArticles.ts`](../src/pipeline/dailyArticles.ts)).
An article also needs the site's worker and its topic scout, which the last two properties of the event report.
It is sent once the save has been written, and only on a save that switches it from off to on: a save that leaves it on, changes only the number, leaves it off or turns it off sends nothing.

| Property | Value |
| --- | --- |
| `platform_id` | The site it was switched on for, also its `distinct_id`. |
| `articles_per_day` | The site's `auto_articles_per_day` after the save. |
| `scout_interval_hours` | The site's scout interval after the save, `0` when scouting is off. |
| `worker_enabled` | Whether the site's pipeline worker runs after the save. |
| `app_source` | `agent`. |

### `daily_article_scheduled`

Fires when the scheduler starts one of a site's daily articles from a scouted topic, once its transaction has committed (`scheduleArticle` in [`src/pipeline/scheduler.ts`](../src/pipeline/scheduler.ts)).
A site sends one for each topic it starts, so a day with a topic that fell through has more of these than it publishes.
A tick that starts nothing sends nothing, and neither does one that runs a stopped article again.

| Property | Value |
| --- | --- |
| `platform_id` | The site, also its `distinct_id`. |
| `article_id` | The daily article it created. |
| `edition_id` | The edition the article is written for. |
| `post_type` | The article's post type, such as `guide` or `preview`. |
| `picked_by` | `agent` when the topic picker chose the topic, `order` when the first one in line was taken: only one was waiting, or the picker could not answer. |
| `app_source` | `agent`. |

### `daily_article_published`

Fires when a daily article goes live on its site for the first time: the publish stage wrote it as `published` (not as a draft), it had never been published before, and the stage's move to done has been committed ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts)).
A republish, a retry from the publish stage and the editorial feedback loop send nothing, and neither does an article an editor commissioned.
With `daily_article_scheduled` it says whether a site with daily publishing on gets the articles a day it is set to.

| Property | Value |
| --- | --- |
| `platform_id` | The site, also its `distinct_id`. |
| `article_id` | The daily article that went live. |
| `edition_id` | The edition it was written for. |
| `post_type` | The article's post type. |
| `app_source` | `agent`. |

### `scout_run_completed`

Fires when a topic scout run has finished: its `done` update to `scout_runs` has committed and its session is closed ([`src/pipeline/scout.ts`](../src/pipeline/scout.ts), `runClaimedScout`).
It is sent beside one `scout run finished` info line (`operation` `scout_run`, `outcome` `ok`) with the same ids, `duration_ms` and `topics_found`.
A run that failed sends nothing (its `scout run failed` error line reports it), and neither does one that met the Claude usage hold and went back to the queue.
No query text, title or keyword is ever a property.

| Property | Value |
| --- | --- |
| `scout_run_id` | The scout run's id. |
| `platform_id` | The site it scouted, also its `distinct_id`. |
| `edition_id` | The edition it scouted for. |
| `topics_found` | How many new topics it saved. |
| `duration_ms` | How long the run took, from its claim being picked up to its outcome being written. |
| `searches_web_access` | How many of its searches the web access service answered. |
| `searches_searxng` | How many SearXNG answered. |
| `recent_period_searches` | How many queries were searched within the recent period they name, such as "this week" or "this month". A betting site's queries are never limited, so it reports `0`. |
| `recent_period_fallbacks` | Of those, how many were asked again without the period because the period found nothing or the search failed. |
| `app_source` | `agent`. |

### `topic_approved`

Fires once for each topic that becomes an article through `createArticleFromTopic` ([`src/pipeline/topicArticle.ts`](../src/pipeline/topicArticle.ts)), after the write has committed: from `POST /api/topics/approve` and `POST /api/topics/:id/approve` once the statement has resolved ([`src/api/server.ts`](../src/api/server.ts)), and from the daily scheduler once its transaction has committed ([`src/pipeline/scheduler.ts`](../src/pipeline/scheduler.ts)).
Nothing is sent for a topic that was no longer waiting, so no article was started.
It counts under the platform's id, so with `scout_run_completed` it says how many of a site's scouted topics are taken up, by a person or by the site itself.
It differs from the admin panel's `Topic Approved`, which stays as it is: that one fires in the panel once per approve action, with the number of topics in `count`, and only for a person's approval, while this one fires once per article the agent actually started, the ones the daily scheduler starts included, and names the scout run behind it.

| Property | Value |
| --- | --- |
| `topic_id` | The topic that was approved. |
| `article_id` | The article it started. |
| `platform_id` | The site, also its `distinct_id`. |
| `edition_id` | The edition the article is written for. |
| `post_type` | The article's post type, such as `guide` or `preview`. |
| `scout_run_id` | The scout run that found the topic; `null` for a topic a person wrote. |
| `approved_by` | `person` from the admin routes, `autopilot` from the daily scheduler. |
| `from` | `suggested` for a scout's suggestion, `draft` for a person's draft topic. |
| `app_source` | `agent`. |

### `article_image_stage_started`

Fires once for each image-stage run in which the image agent looked for a hero photo ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts), `imageStage`), whatever that run came to: a photo found on the web, a generated picture, or none.
It is sent once the stage's move on has been committed, with the moment the agent started as its `timestamp`.
Nothing is sent when the stage skips the search: the operator supplied the image, the article already has a hero, the site draws its own artwork, or storage is not configured.
Nor is anything sent for a run whose result is dropped (its lease was lost or the article moved on), or one that met the Claude usage hold and went back to the queue; the run that later finishes the stage sends it.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | The platform it is written for. |
| `app_source` | `agent`. |

### `hero_image_found`

Fires when the image stage has stored a photo found on the web as the article's hero (`hero_image_source` `found`), sent right after `article_image_stage_started` once the stage's move on has been committed.
It is never sent for a generated picture, for an article left without a hero, for a stage that failed or for a run that went back to the queue for the Claude usage hold.
With `article_image_stage_started` it makes a per-article funnel: of the image stages that searched, how many ended with a real web photo.
No address, search query, title, alt text or the model's reason is ever a property.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | The platform it is written for. |
| `searches` | How many image searches ran, over every round. |
| `photos_considered` | How many photos were good enough to show the model, over every round. |
| `duration_ms` | How long from the image agent's start to the hero being stored. |
| `app_source` | `agent`. |

### `research_started`

Fires once each time the research stage begins work on an article: after its model and the article's platform and edition have resolved and its claim was renewed, before the researcher runs ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts), `stageStartedEvent`).
It is sent whatever the run comes to: evidence accepted, turned down by the evidence gate, a search outage, a timeout, the Claude usage hold or a lost lease.
A transient fault retried within the same run does not send it again; a run that starts research again (a requeue after the usage hold, a retry from the panel) does.
A stage that could not start, because its model has no credential, sends nothing.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | The platform it is written for, such as `sleekdrops` or `peakodds`. |
| `edition_id` | The edition it is written for. |
| `post_type` | The article's post type, such as `guide` or `preview`. |
| `app_source` | `agent`. |

### `research_evidence_accepted`

Fires when the research stage has saved a dossier that cleared the evidence gate and its move to the keyword stage has been committed ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts), `researchStage`).
It is never sent when the gate turns the dossier down, the web search is down, the stage times out, the run goes back to the queue for the Claude usage hold, or the stage's result is dropped.
With `research_started` it makes a per-article funnel: of the research runs started, how many collected enough evidence to be written up, per site through `platform_id`.
No query, keyword, title or address is ever a property.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | The platform it is written for. |
| `edition_id` | The edition it is written for. |
| `post_type` | The article's post type. |
| `facts` | How many facts the saved dossier holds. |
| `products` | How many products the saved dossier holds. |
| `second_sweep` | Whether the first sweep fell short and a targeted second sweep cleared the gate. |
| `duration_ms` | How long from the research stage's start to its dossier being saved. |
| `app_source` | `agent`. |

### `puntergang_article_written`

Fires when the write stage has committed a PunterGang draft and its move to the SEO review ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts), the `write` case of `executeStage`).
Only PunterGang (`peakodds`) articles send it, and an edit round never does; a retry from the write stage writes a new draft and sends it again.
Nothing is sent for a write stage that failed, timed out, went back to the queue for the Claude usage hold, or whose result was dropped.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | `peakodds`. |
| `edition_id` | The edition it is written for. |
| `post_type` | The article's post type, such as `article`, `guide` or `preview`. |
| `words` | Words in the draft's prose, link addresses and code left out. |
| `app_source` | `agent`. |

### `puntergang_article_published`

Fires when a PunterGang article goes live for the first time: the publish stage wrote it as `published` (not as a draft), it had never been published before, and the stage's move to done has been committed ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts), `publishStage`).
A draft, a republish, a retry from the publish stage, the editorial feedback loop and another platform's article send nothing.
A daily PunterGang article sends it beside `daily_article_published`, which stays as it is.
With `puntergang_article_written` it makes a per-article funnel: of the PunterGang drafts written, how many reach the site.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | `peakodds`. |
| `edition_id` | The edition it was written for. |
| `post_type` | The article's post type. |
| `daily_auto` | Whether the site started the article on its own. |
| `app_source` | `agent`. |

### `research_facts_found`

Fires once for each committed outline, write or edit stage whose engine was offered `record_fact`, the verify server's tool that files a fact from a page the run read into the research ([`src/pipeline/runner.ts`](../src/pipeline/runner.ts), `reportFoundFacts`).
Only the Claude engine offers it, so a stage on another engine sends nothing; a run that was offered it and filed nothing sends it with `recorded` `0`.
It is sent beside the stage's `found facts recorded` info line, which every outline, write and edit stage writes, offered or not.
Nothing is sent for a stage that failed, timed out, went back to the queue for the Claude usage hold, or whose result was dropped.
No fact text, source address or publisher is ever a property.

| Property | Value |
| --- | --- |
| `article_id` | The article's id, also its `distinct_id`. |
| `platform_id` | The platform it is written for. |
| `edition_id` | The edition it is written for. |
| `post_type` | The article's post type. |
| `stage` | `outline`, `write` or `edit`. |
| `engine` | The engine the stage ran on: `claude`. |
| `recorded` | How many facts it filed into the research. |
| `refused` | How many facts `record_fact` turned away, for every reason. |
| `refused_unread_source` | Of those, how many named a page the run had not read with `read_page`. |
| `refused_limit_reached` | Of those, how many came after the run had filed the most facts it may. |
| `app_source` | `agent`. |

### `deal_rebuild_dispatched`

Fires when the deal rebuild check has started a deals site's rebuild ([`src/pipeline/dealRebuild.ts`](../src/pipeline/dealRebuild.ts), `rebuildForDeals`), once the dispatch has been accepted and what it covers has been recorded.
The check runs every 10 minutes for each platform that offers deals, and starts a rebuild when the live deals the build would show have changed, or have been re-checked more than 12 hours after the check times the last build shows, at most once per platform every 30 minutes.
It is sent beside one `deal rebuild dispatched` info line with the same ids, `reason` and the number of live deals.
A dispatch that failed sends nothing (its `deal rebuild dispatch failed` error line reports it, and the next check tries again), and neither does a rebuild held back by the 30 minutes.
It counts under the platform's id, so it says how often each site is rebuilt for its deals and why.
No deal title, price or address is ever a property.

| Property | Value |
| --- | --- |
| `platform_id` | The site rebuilt, also its `distinct_id`. |
| `reason` | Why, checked in this order: `added` (a live deal the last build did not show), `removed` (a deal it showed that has ended, lapsed or been taken down), `repriced` (a deal shown with another price, was-price or expiry) or `check_refresh` (a live deal re-checked more than 12 hours after the check time the build shows). |
| `app_source` | `agent`. |

### `deal_published`

Fires when the deal scout has published a deal on its own ([`src/pipeline/dealScout.ts`](../src/pipeline/dealScout.ts), `scoutDeals`): the candidate passed every check in `dealGoLiveProblems` and the deal and its `/go/` link were written in one transaction.
It is sent after that transaction commits, beside one `deal published` info line with the same ids.
The scout looks every 15 minutes, and starts a run at most once an hour, during the site's day (07:00 to 21:59 in its home edition's zone) while automatic deals are on, until the day's new live deals reach the daily target.
It counts under the platform's id, so it joins `deal_refused` and `deal_taken_down` as one funnel per site.
No deal title, price or address is ever a property.

| Property | Value |
| --- | --- |
| `platform_id` | The site, also its `distinct_id`. |
| `deal_id` | The deal's id. |
| `retailer_id` | The allowed retailer, as the site's deal sources name it (`jb-hi-fi`, `bing-lee`, `officeworks`, `kogan`, `myer` or `david-jones` on SleekDrops). |
| `category_slug` | The site category the deal is filed under. |
| `has_was_price` | Whether the deal shows a was-price our own checks back. |
| `app_source` | `agent`. |

### `deal_refused`

Fires when the deal scout read a candidate product page and drafted its deal, but the deal failed a check, so it was not published ([`src/pipeline/dealScout.ts`](../src/pipeline/dealScout.ts)).
It is sent beside one `deal refused` info line with the same ids and every failed check.
A page that could not be read, or that the model said is no product page, sends nothing.
It counts under the platform's id.

| Property | Value |
| --- | --- |
| `platform_id` | The site, also its `distinct_id`. |
| `retailer_id` | The allowed retailer whose page it was. |
| `check` | The first check it failed, in this order: `amazon`, `retailer`, `price` (no AUD price read today on the retailer's own page, from its offer data or verbatim in its text), `category`, `in_stock`, `sale_end`, `original_copy` (the description repeats the page's words) or `repeat` (a live deal, or one from the last 14 days, on the same page at the same price or lower). |
| `failed_checks` | Every check it failed, in that order. |
| `app_source` | `agent`. |

### `deal_taken_down`

Fires when the deal price checker took a live deal down on its own after reading its page again ([`src/pipeline/dealPriceChecks.ts`](../src/pipeline/dealPriceChecks.ts), `checkWatchedPage`).
It is sent once the deal is stored as taken down, beside one `deal taken down after its check` info line with the same ids and reason.
A deal an operator takes down in the admin panel sends nothing here, and neither does a deal whose page could not be read: it stays up until its last good check is 24 hours old, and the site then hides it.
It counts under the platform's id.

| Property | Value |
| --- | --- |
| `platform_id` | The site, also its `distinct_id`. |
| `deal_id` | The deal's id. |
| `reason` | `price_rose`, `out_of_stock`, `sale_ended`, `page_gone`, `page_refused` (the retailer's robots.txt, a refused address or a 401, 403 or 451), `retailer_not_allowed` or `category_not_allowed`. |
| `app_source` | `agent`. |
