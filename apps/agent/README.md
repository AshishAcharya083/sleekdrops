# SleekDrops agent platform

A multi-agent content pipeline that finds trending topics and writes very SEO,
genuinely helpful articles/guides/roundups for sleekdrops.com — a light version
of the devteam-platform orchestration pattern (DB-claimed work units, one
agent session per stage, verdict-driven routing, token/cost ledger).

## The agents

| # | Agent | Stage | What it does |
| - | ----- | ----- | ------------ |
| 1 | `topic_scout` | (out of band) | Sweeps the live web (the agent's own search, see [Web access](#web-access-search-and-page-reading)) for trending products/topics **not covered before** (checks published posts + every prior suggestion), **verifies each candidate is still current** with its own search, writes suggestions for the admin |
| 2 | `topic_picker` | (out of band) | Chooses which waiting suggestion a site writes next, when the site starts its own articles (see [Autonomy](#autonomy-what-runs-by-itself)). It reads the suggestions beside what was published, what is in progress, and which topics their evidence stopped and why, and names one with its reason. No web search |
| 3 | `researcher` | research | Plans separate searches for each evidence type, reads the top results and checks the dossier before writing. SleekDrops searches for product details, independent reviews, owner reports, prices and competing coverage. PunterGang pieces of every type use official fixtures, original reporting, published odds and competing coverage. |
| 4 | `keyword_strategist` | keyword | **Reads the live SERP** for 4 candidate queries and picks the one we can win: intent, difficulty, zero-click risk, SERP features, the top 3 to beat, the gaps they leave, PAA questions, entities, snippet target, word-count target |
| 5 | `angle_editor` | angle | **Decides what the piece argues** before it is outlined: the thesis, the specific reader, the contrarian or non-obvious take, what this piece says that the top-3 results do not, the structural shape and which beat's voice writes it. Grounded in the dossier and the plan's competitor reads only — a topic with no defensible take is **recorded as having none** rather than given a fabricated one |
| 6 | `outliner` | outline | SEO content brief executing that plan: ≤60-char title, dek, slug, H2/H3 outline, mandatory FAQ |
| 7 | `writer` | write | Full markdown draft in the site voice; answer-first sections, sourced claims, products linked only as `/go/<slug>` with mandated placements (tables, per-product CTAs, conclusion) |
| 8 | `seo_reviewer` | seo_review | Deterministic anti-slop scan and keyword check (the plan's primary keyword in the SEO title, first paragraph and an H2; each secondary keyword in the body) **first**, then a scored review across five dimensions (search / generative-engine / voice / E-E-A-T / links) → pass/fail verdict. **Fact-checks the riskiest claims** against live sources as part of E-E-A-T |
| 9 | `editor` | edit | Surgical revision resolving the reviewer's issues, the voice-scan findings and any admin feedback (loops with the reviewer, bounded by `max_revision_rounds`) |
| 10 | `assembler` | assemble | Exact post payload: frontmatter (validated against the site's Zod schema) + affiliate link rows built deterministically — liveness-verified per-marketplace ASINs with an Amazon-search fallback that can't 404; Amazon is the only approved merchant. On a platform that does not build Amazon links (`betting`, `none`) only a staff-attached destination backs a `/go/` link and the rest are stripped. When the only problems are compliance wording (banned phrases, a bookmaker or blocked domain in the copy, a currency amount in an edition with none), it rewords just those sentences on the editor's model and re-checks, up to 2 rounds. Anything still failing sends the article back to `edit` with each problem as an `Assembly - ` issue, then through `seo_review` and `assemble` again, up to `max_assembly_rewrite_rounds` (default 2) times before the article is turned down |
| 11 | `image_agent` | image | Hero image: a real photo from the web, see [Hero photos](#hero-photos) → else, with a Gemini key, one generated with the site's image model from admin Settings (Nano Banana unless another is picked, and Nano Banana once more if the pick fails); uploads to the public Supabase Storage `images` bucket and stores the URL in frontmatter. For PunterGang it draws the post's art instead, see [PunterGang art](#puntergang-art). Stands down entirely when the operator attached their own image, and skips itself when `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are unset |
| 12 | `approver` | approve | On a site whose `publish_mode` is `auto`, reads the finished page against its research and either lets it go out or holds it for a person (see [The approver](#the-approver)). A site taken off `auto` while an article is here still gets the reading, and the article then waits for a person. Searches only to check: a fact stays only on the research |
| 13 | `publisher` | publish | Upserts the platform's own `posts` + `affiliate_links` (SleekDrops': the Supabase database itself) and fires its rebuild (a repository dispatch with the platform's own event type) → site rebuilds; refuses an event-bound piece after kick-off |

Flow: `research → keyword → angle → outline → write → seo_review ⇄ edit → assemble → image → approve → publish`, with `assemble → edit` when assembly sends a draft back. Only a site on `publish_mode = auto` runs `approve`.

An article that fails the evidence gate stops at `research` with `status =
'failed'` and a message naming each thin stratum, what it found against what
the post type needs, and where that evidence is actually gathered. The bar is
per post type (a guide carries the full owner set, a trend article is held to
sourcing depth, and so is everything on a betting site but a preview) and eases
for categories with no Australian owner corpus. A fact counts only with an
address a reader can open. In an article whose topic a person briefed by hand,
no fact needs one.
Widen the topic brief or re-run research; there is nothing to fix in the draft,
because there is no draft.

**PunterGang previews** need at least one sourced decimal price with a zoned
observation time, even if the topic has no recorded event start. Research
searches once more for missing evidence. When no market is open, wait for a
published line before re-running research. An informational article can proceed
without picks. Global copy excludes monetary amounts, including ticket prices.

Assembly checks the four picks columns and matches the price and observation
minute against the same research record. Older dossiers that recorded dates
only can be checked against the price and day. A literal pipe in a market name
must be escaped in Markdown, as in `BBL\|16`. Failed jobs stay stopped on
deployment; only an automated article is run again by itself (see
[Autonomy](#autonomy-what-runs-by-itself)). Retrying a job under automatic
publishing can take it live.

Every other stage failure is **classified before the card is failed** (`pipeline/failures.ts`).
A transient fault - malformed JSON out of the model, a shape complaint, a hung or timed-out engine, a dropped socket, a provider on 429/5xx - costs a retry with exponential backoff (3 attempts) instead of the card, and structured stages get two JSON reprompts before that, not one.
Any other failure goes straight to `failed` on the first attempt, because another run right after it reaches the same verdict.
It is an `outage` when the web search was down for most of a research sweep: the search stays down for hours, and every retry would pay for the same research again.
It is `content` when the evidence or the draft was turned down - the evidence gate, no product to link, an assembly the rewrites could not fix - and `genuine` when something else needs a person, such as a missing credential or no web search set up.
The card carries both the class and the attempt count, so the board says whether a failure needs a person, another topic or just another run.

With `publish_mode = approval` (default) the article parks at
`waiting_approval` until you hit **Approve & publish** in the admin panel.
With `publish_mode = auto` the approver decides, and an article it holds waits
at the same place with the reason on its card.

### The approver

Nobody reads a page after it, so it is built to hold a page rather than to
guess (`pipeline/approval.ts`). It settles every issue the SEO review left open,
then reads the whole printed page - title, dek, body, tables and the picks
beside it - against the research, for anything that could mislead a reader.
What the checks on style, keywords and readability found never holds it, except a
passage or an opening it shares with another article of the site (below).

The model answers and code decides what the answer comes to
(`pipeline/approvalIssues.ts`):

- A page goes out only on an answer that read it as it stands, says it can go out
  and asks for nothing more. After an edit the page is assembled again and read
  again, three readings at most. If it no longer assembles, none of the edits is
  made and the next reading is told what broke. The edits of the third are made
  as well, and then a closing check reads the page once more and has to clear
  each point that was left, each change that was made and what the answer said of
  the whole page.
- An issue it does not mention stays open, and so does a problem it found itself.
- A claim it calls supported needs the words from the research that carry it, one
  it calls worked out needs what it starts from and the working, and those words
  are looked up. A claim it calls removed is looked up on the page and stays open
  while its words are there.
- What the SEO reviewer itself called serious may come from a live page newer than
  the research, so the research never settles it. Called removed after a cut, a
  passage it quotes has to be gone. A date or a price can also stand for something
  else, so when one is still there the closing check decides, as it does when only
  some of the words have gone or an earlier review raised it. Called a matter of
  wording, it stays open while any of the words it quotes are there.
- A verdict that passes this on a claim, on a problem the approver found itself or
  on what the reviewer itself called serious still has to be cleared by the closing
  check, which reads the page and the research once more: words that are in the
  research can be about another product, and what was cut in one place can stand in
  another. So does a lesser issue called removed while all its words still stand.
- What the closing check refuses stays refused until the page changes, and then it
  is asked about it again.
- An edit cuts words or says the same thing shorter (`content/cuts.ts`). One that
  brings in a figure, an amount, a name, a link, a citation or a "not", that leaves
  words standing without the "not" they had, that cuts its way to a "not" about other
  words, that starts or ends inside a word, that breaks the markup of its line, or
  that together with the others cuts more than 15% of the article is refused.
  Fewer words can still say something else ("has" for "lacks"), which no rule here
  sees: that is what the next reading and the closing check are for.
- The words of a graphic are edited by the same rules, in its title, its alt and
  its data, but the 15% counts the running text alone. A text cut whole goes, and
  so does what cannot do without it: the tile, row or step it belongs to, a
  product's value in every row, or else the graphic. No figure a graphic draws is
  ever changed, the key takeaways never go altogether, and every graphic has to
  pass the checks of the assembly again.
- A page that has been live, that it has held before, or that a person's feedback
  was worked into is read but never edited.
- What a person wrote when they briefed a topic by hand counts as research.
- Some reviews hold the page without a reading: nothing in it that the top
  search results do not already say, no position taken, no fact to check, a
  passage or an opening it shares with another article of the site, or more than
  12 facts the research does not support.

The decision, its reasons and every edit are kept in `articles.approval` and
shown on the article's page.

Every stage runs under a wall-clock budget - `AGENT_RUN_TIMEOUT_SECONDS`
(default 3600s), capped by a hard ceiling in code that no configuration can
raise, with an optional per-stage override in `STAGE_TIMEOUT_SECONDS`
(`pipeline/budgets.ts`, read beside the stage map in `pipeline/runner.ts`). It
is deliberately not an admin setting: a timeout is a safety guard, and what an
operator acts on is the outcome. A
stage that outlives its budget stops at `status = 'timed_out'` - a distinct
terminal state from `failed`, because nothing reported an error - keeping
whatever it had already written as a draft, with a message naming the agent,
the stage, the limit, how long it ran and the last LLM call it was waiting on
(scrubbed of any credential the process holds). A claim also carries a lease
the worker renews while it works, and the worker reaps lapsed leases on its own
poll (`REAPER_EVERY_TICKS`) and at boot, so a run whose process died is dealt
with while the platform is up rather than at the next restart. A lapsed lease
means the worker stopped, not that the stage ran long, so the article goes
back to `queued` at the same stage with its draft kept - at most
`MAX_LEASE_REQUEUES` (2) times per attempt, tracked in
`articles.lease_requeues`; the next lapse fails it with a plain message, and
an operator retry resets the count. On SIGTERM/SIGINT the process stops
claiming, hands the articles it holds back to the queue (not counted against
that cap) and exits inside a container host's usual 10-second grace period. The worker id
carries `K_REVISION`, and a heartbeat that fires more than twice its interval
late is logged as `heartbeat_late` with the lag - the trace a throttled or
frozen instance leaves. A run that discovers its lease is gone - reaped,
released at shutdown, or cancelled from the panel - abandons the stage and
writes nothing, leaving the outcome whoever took the article away recorded.
Every agent prompt is grounded with today's date (Australia/Sydney) so years
in titles/copy come from the calendar, not stale training data.

Admin extras: the **Published** tab lists every post the site builds from and can delete a
post (plus its orphaned pipeline-authored affiliate links) with an automatic
site rebuild; the article panel has a **feedback box** that requeues the piece
through `edit → seo_review → assemble → image → publish` with your notes
applied, with `approve` before `publish` on a site set to `auto` (original
pubDate is kept, `updatedDate` is stamped).

<a id="hero-photos"></a>**Hero photos.** The image agent's model names three
searches, each for a product or for an everyday scene (`src/tools/webPhotos.ts`):

- A product's pictures come from its own pages, which an ordinary web search
  finds and web access reads: its maker's first, then the shops', never a
  review's. The free photo libraries add photos that people took of theirs, when
  the title or caption has the product's whole name. When all these are fewer than
  six, an image search adds to them, and only results that name the product count,
  because Bing can answer with pictures of something else.
- A scene comes from the libraries alone. They are Unsplash and Pexels, asked
  through their own searches in our SearXNG, or through a general image search when
  those fail.

Pictures from photo agencies, Amazon, social networks and marketplaces are never
used. The others are cut to 16:9, except that a product on a plain background gets
more background instead. A photo is dropped when it is too small or the cut would
take more than half of it. The model looks at up to twelve of them side by side and
picks one, or says why none will do. Then it searches once more. An article without
a photo still goes out, and its image stage says what failed.

<a id="puntergang-art"></a>**PunterGang art.** PunterGang gets drawn art, not web photos, from the art director (`src/agents/artDirector.ts`).
A model writes one scene from the article's brief, asked to differ from the concepts on the site's latest 12 posts.
The image model draws it in the house style kept in `src/platform/peakodds/artStyle.ts`: a halftone sports poster with anonymous athletes, no text, logos or real people.
`checkGeneratedImage` vets every drawing against the site's bans, a rejected one is redrawn once, and art that still fails leaves the post without art.
`backfillPostArt(platformId, limit)` in `src/pipeline/postArtBackfill.ts` gives published posts with no picture their art, a few at a time, oldest event first.
PunterGang's image stage runs the art director for every new article.
The post art backfill tick (`src/pipeline/postArtBackfillTick.ts`) runs every 10 minutes for each active site that gets drawn art: at most every 30 minutes across every agent copy, under a lease in `post_art_backfill_leases`, it draws for 3 posts and dispatches the site's rebuild when it stored any. A paused site is passed over, and the Claude usage hold hands the run back for the first tick after it.
The site build copies each post's art onto PunterGang's own domain, so its social posts wait for the page's own share image (`/share/<edition>/<slug>.png`), not the image store's copy.

**Hero images by hand.** When you want another picture than the image agent's
pick, three admin surfaces take a dropped image file (JPEG/PNG/WebP,
≤ 10 MB), vetted by magic bytes — not by the content type the browser claims —
and uploaded to the same public bucket:

| Surface | Attaches to | Reaches the site |
| --- | --- | --- |
| Manual-topic drawer | the draft topic; copied onto the article on approval | with the article's first publish |
| Pipeline article panel | `articles.hero_image_url` / `hero_alt` + frontmatter | at publish, or **Publish again** for one already live |
| **Published** tab | the `posts` row itself | immediately, with a site rebuild |

The dedicated `articles` columns are what make an operator image stick: the
assembler stamps them into frontmatter on every pass, so an image attached
while briefing a topic survives assembly and the feedback loop, and the image
stage skips its search instead of paying for one. Removing it hands the piece
back to the agent (or to the generated cover fill).

The **Published** tab is the one that reaches *older* posts. Most of what is
live was written before this platform and has no article row at all, so that
surface edits the published post row directly — and when a pipeline article does
exist for the slug, its copy is updated too, so a later re-publish can't push
the old image back over the new one. `updatedDate` is deliberately not stamped:
swapping a photo is not an editorial revision.

## What the pipeline optimises for

Two audiences read every article, and they reward different things.

**Google.** The `keyword` stage is what changed here. Picking a target query
used to be a side effect of writing the brief — the researcher named whatever
phrase it had read most, and nobody had looked at a results page. So a piece
could be built for a query owned by Amazon's own product listings, or for a
head term whose answer never leaves the AI Overview. The keyword strategist
runs a real SERP read over several candidates first (the superseo
`keyword-deep-dive` method), and commits to one on winnability rather than
prettiness: what format ranks, who holds the top three, what they miss, how
long they are, and how much of the traffic clicks through at all. Everything
downstream is built against that plan.

**Generative engines.** Being cited by ChatGPT, Claude, Perplexity and AI
Overviews is a different game from ranking, and the overlap is mostly about
being *extractable*. Every major H2 now opens with a self-contained 40–60 word
answer; claims are paired with a named source and a year; entities are named
instead of gestured at ("Ninja AF160", not "several models"); and every article
ends with a real FAQ section. That FAQ is load-bearing — `apps/sleekdrops` reads it
back out of the published markdown and emits **FAQPage** structured data, which
is the strongest single citation signal available to us. It costs no extra
frontmatter field: `extractFaq()` parses the body the writer already produced.

**Neither, if it reads like a machine.** See below.

## The anti-slop gate

Telling a model "don't write like an AI" does not work. It agrees, and then
writes *"In today's fast-paced landscape, it's worth noting that this robust
solution seamlessly delves into..."* anyway.

So `src/content/slop.ts` measures the draft instead — plain string matching, no
LLM. Banned vocabulary (delve, leverage, robust, seamless, pivotal, showcase,
"landscape" used metaphorically…), banned phrases ("it's worth noting", "let's
dive in", "plays a crucial role"), the structural tells (binary contrasts,
additive hedges, negative listing, copula avoidance, participial tack-ons,
false agency), and two density rules that scale with length: hedge adverbs and
em-dashes per thousand words. It also flags metronomic rhythm — four
consecutive sentences within three words of each other.

On top of that vocabulary layer it measures the qualities a blocklist cannot
see, still deterministic and offline, each with its own threshold in
`SCAN_THRESHOLDS` and its own line-anchored finding:

- **shape** - sentence-length variance, paragraph-length uniformity and the
  opening move repeated across every H2. This is what "every article on the
  site reads the same" actually measures as;
- **specificity** - prices, model designations, dates and named sources per 100
  words of body copy, with a stricter floor on the passages that pick or rank,
  and a requirement that some of those specifics be Australian and comparative
  (a local RRP, an AU retailer, a warranty term, a stated gap against the
  runner-up) rather than a restated global spec sheet;
- **house text** - `HOUSE_BLOCKS` registers the exact blocks a publisher may
  repeat verbatim, split three ways: what the body owes the reader on every
  endorsement, what it may repeat inside a word budget, and what the article
  layout renders and an author must therefore never retype;
- **cross-corpus repetition** - n-gram and opening-line overlap against the
  last published bodies of the article's own platform, loaded by
  `src/content/corpus.ts`. `detectSlop` never
  fetches anything itself: the corpus is passed in, and with no corpus those
  metrics are skipped entirely and the score is unchanged.

The scan runs **before** the SEO reviewer prompts anything, and its hits are
handed to the model as established fact rather than left to its judgement. Then:

- every finding becomes an issue with a line number, an example and a fix;
- a banned word or phrase is **high severity whatever the score**, and a
  high-severity issue blocks the pass — one "delve" in an otherwise strong
  draft still forces a revision round;
- the shape, specificity, house-text and repetition metrics are **never** high
  severity and each is capped, so no single measurement can force a revision
  round or drag an otherwise clean draft below the pass mark on its own;
- the scan's score caps the review's `voice` dimension and the overall score,
  so a model that liked the draft cannot out-vote the scanner;
- the editor re-runs the scan on the draft in front of it, so it never works
  from a stale line number.

Rules from the [`stop-slop`](https://hvpandya.com) skill and the
[superseo](https://github.com/inhouseseo/superseo-skills) `write-content`
anti-slop ruleset, narrowed to what a regex can judge honestly. Anything
needing taste — does this take a position, are the specifics real — stays with
the reviewing model.

## Three engines, routed by model id

Every LLM call goes through `src/llm/`, which routes on the model id:

| Engine | Models | Runs | Auth |
| --- | --- | --- | --- |
| **Gemini** (Google ADK) | everything the other two do not claim (default `gemini-2.5-flash`) | making a picture — a hero no web photo suits, a social card — plus every stage when Settings says so | AI Studio key set once in admin Settings for every platform → Vertex ADC (`GOOGLE_GENAI_USE_VERTEXAI=true`, keyless where a GCP service account runs it) → `GEMINI_API_KEY` |
| **Claude** (Claude Agent SDK) | `claude-*` (default **`claude-opus-5`**) | every stage that runs a prompt: topic scout, researcher, keyword strategist, angle editor, outliner, writer, SEO reviewer, editor, image agent, topic picker, approver — the default, switchable in Settings | **Subscription token**: `claude setup-token` → paste once in admin Settings, or `CLAUDE_CODE_OAUTH_TOKEN`. **API key**: an Anthropic key pasted in Settings, or `ANTHROPIC_API_KEY` |
| **OpenAI Codex** (Codex SDK) | `gpt-*`, `o3`-style and `codex-*` ids, or any id written `openai/...` (default `gpt-6.2-sol`, `CODEX_MODEL`) | the same stages, when Settings says so | **ChatGPT subscription**: `codex login` → paste `~/.codex/auth.json` once in admin Settings, then stop using that login on the machine it came from (or `CODEX_AUTH_JSON`, see below). **API key**: an OpenAI key pasted in Settings, or `OPENAI_API_KEY` |

The subscription token only works through the Agent SDK/CLI — it is not an API
key, which is why the Claude engine is a separate execution path. Codex runs
the same way, through its CLI, which is what lets a ChatGPT login sign it in.

**Signing in.** Settings has a **Sign in with** choice for Claude and for
Codex: the subscription only, or an API key only, billed per token. Each
platform makes its own choice, and a run then uses only that kind of
credential - a Claude platform set to its subscription token never falls back
to an API key. **Automatic**, which a platform has until it chooses, runs as
before: the subscription first, then the API key. Within each kind, the value
saved in Settings wins over the environment.

The keys, tokens and logins are platform-wide: entered under either site, they
are kept in the `shared_settings` table and every platform's pipeline runs on
them, and a save reaches every engine path, image work included, without a
restart. The model choices, the engine toggle and the sign-in choices stay each
platform's own, in its `llm` settings row.

**Credentials are write-only.** `GET /api/settings` never returns one, nor any
part of one. `llm_credentials` in the reply says, for each credential, whether
it is set and where from (`admin-settings`, or the environment variable it
fell back to). A `PUT` that names a credential under `llm` saves it, an empty
string clears it for every platform, and one it leaves out is kept. The panel
shows a saved credential as Saved, with Replace and Clear.

**How Codex is kept to writing.** The Codex CLI is a coding agent, so each run
gets a private, empty `CODEX_HOME` and working directory that are deleted
afterwards, a read-only sandbox, no shell tool, no approvals, no `AGENTS.md`,
no plugins or apps, and an environment of its own: nothing named `OPENAI_*` or
`CODEX_*`, and none of the agent's other secrets. The stage's system prompt
goes in as developer instructions, and the run may sign in only with the kind
of credential it was given. `llm/codex.test.ts` asserts all of this with the
CLI stood in for, and runs the bundled CLI against a stand-in for OpenAI on
the same machine to check every tool it offers the model: none may run a
command or read a file on the host, and a CLI upgrade that offers a new tool
fails the test until it is reviewed.

**A ChatGPT login is refreshed and saved back.** Codex refreshes the login's
tokens as it runs, and a refresh token is single use, so a stored copy that
never takes the new one stops working. A login saved in Settings is written to
the run's `CODEX_HOME/auth.json` (mode 0600), checked every two seconds while
the run goes and once more at its end and when the agent shuts down, and each
time Codex changed it, saved over the old one - only while the old one is
still the saved login, so a login pasted meanwhile is never overwritten. Runs
on a login go one at a time in each agent process, so two can never spend the
same refresh token. Boot removes run directories a killed process left behind.
Runs on an API key are not held.

**Give the agent a login of its own.** A copied login is used up by whoever
refreshes it first, so after copying `auth.json`, stop using Codex with that
login on the machine it came from: if both keep using it, each spends the
other's refresh token and the agent's runs fail as a refused login. A
`CODEX_AUTH_JSON` login can only be kept refreshed in memory, so it stops
working at the first restart after Codex refreshes it, and the agent logs a
warning when that happens. Paste the login in Settings instead.

Every stage whose judgement lands in the published piece runs on Opus 5 by
default, not just the two that write prose. The old split (writer + editor on
Claude, research and review on the cheap model) had the economics backwards: a
draft is capped by the quality of the brief behind it and the honesty of the
review in front of it, so a weaker researcher or reviewer costs more than a
weaker writer does. On a subscription the marginal cost of the better model is
zero. The topic scout joined them for the same reason: it decides what
everything downstream then spends its budget on.

**Making a picture is the one exception** and always takes a Gemini key, because
neither other engine can. The image agent looks at photos and picks one on the
same engine as every other stage; only when none will do does it ask Gemini for
a picture.

Stages follow the admin **Settings → Every article stage uses** toggle (Claude
by default; OpenAI Codex and Gemini are the alternatives). Per-agent model
overrides sit on top and can put any agent on any engine. Usage (tokens; USD
only where a provider bills per call and reports the price) is recorded per
agent session and aggregated in the admin panel.

### The subscription token waits for its usage to reset

A Claude subscription token has two windows of allowance, five hours and seven
days. When one ran out, every Claude stage that ran met the limit and failed its
card, and so did every article queued behind it. Now the agent reads the
token's usage the same way Hera does, and waits for the reset instead.

**How it reads the usage.** Anthropic reports the windows only as response
headers on a real `/v1/messages` call (`anthropic-ratelimit-unified-5h-*` and
`-7d-*`, plus the token's overall `-status` and `-reset`). The agent reads them
in two places: a probe, the smallest call that brings them back (one `.` to
`claude-haiku-4-5` with `max_tokens` 1, the token as a Bearer behind the
`oauth-2025-04-20` beta, exactly as Hera sends it), and the `rate_limit_event`
the Claude Agent SDK emits on the replies a run gets, which keeps the reading
fresh while work is going. A 429 that carries the headers is a reading, not a
failure. A 401 or 403 without them says the token is refused. A probe that
brings no reading never pauses anything.

**What the hold does.** When a window is at its limit, or at
`CLAUDE_USAGE_HOLD_AT` of it (default 0.95), Claude work pauses until that
window resets; with both windows over, until the later reset. While it is
paused:

- the worker does not claim a stage that would run on Claude, and leaves it
  queued exactly as it is - no attempt counted, nothing failed or timed out -
  while it still claims the stages on other engines and publishing;
- the topic scout does not start a sweep on Claude, and its request stays
  queued;
- a social post whose copy is still to be written waits for the reset, with no
  post attempt spent;
- a stage, sweep or copy call that meets the limit mid-run is handed back to the
  queue the same way, keeping what it had already written. Its session row says
  it was paused. The reset comes from the run's own reading, else a probe, else
  the hold lasts 15 minutes and the next check finds out.

The worker picks the work up again at its first poll after the reset; nothing
needs a restart. Before a Claude stage is claimed, a reading older than
`CLAUDE_USAGE_FRESH_MINUTES` (default 5) is checked with one probe - one per
process at a time, and only when Claude work is actually queued. The reading
and the hold live in `shared_settings` under `claude_usage`, so every agent
process and the admin panel see the same ones, and one line is logged when a
hold starts and one when it ends, without the token.

It applies only to the subscription token (`sk-ant-oat...`). A platform that
signs Claude in with an API key is never checked or held, and a key that hits
its own account's cap fails the stage with that message. Saving or clearing the token in Settings
starts it with no reading and no hold. The state is marked with a short one-way
id of the token it is about (the first 12 hex of its SHA-256, never shown or
logged), so another process that still has the old token cached for a few
seconds, or a run that started on it, cannot put the old token's limit on the
new one. A token replaced in the environment and picked up on a restart takes
the state over at its first check. A key or token with a space or line break
inside it is refused at save, and a usage check never reports the text of the
error it met, which could carry the token.

**What an operator sees.** Settings shows the reading under the Claude engine,
for example *Claude subscription: 62% of 5-hour window, resets 14:30 · 40% of
7-day window, resets Mon 09:00 · paused until 14:30*, with a **Check usage
now** button that sends one probe (`POST /api/settings/claude-usage/check`).
`GET /api/settings` carries the same reading as `claude_usage`, or null for a
platform whose Claude runs are not on the token. Neither ever carries the
token.

### Claude runs rotate across the token pool

Up to five more subscription tokens sit in a pool, so one token at its limit no
longer stops both sites. The shared setting `claude_token_pool` lists them as
`{ version: 1, tokens: [{ id, name, enabled, vault_name }] }`, and each value
lives in a Supabase Vault secret named `sleekdrops_claude_pool_NN`. Only
`llm/claudePool.ts` reads Vault or that setting (`[agent.claude-token-pool]` in
`architecture.test.ts`), and an entry naming any other secret is refused and
logged by its id. Values are read for the run about to sign in and never
stored, logged, traced or returned.

**Which token a run takes.** Before each Claude call, stale readings of the
enabled tokens Anthropic has not refused are probed as above. The call then
takes the token with the least of its fuller window used, keeping the token the
last run took on a tie. The choice is made under the row lock of
`claude_pool_usage`, the pool's own usage record keyed by entry id, so a hold
another process has just written is always seen. A token at
`CLAUDE_USAGE_HOLD_AT`, at a limit, or told by Anthropic to retry later is held
until then; one refused with a 401 or 403 is skipped until it is replaced or
checked again. A run that meets a pool token's limit is handed back once, with
no attempt counted, and the next free token takes it. With every pool token
held, Claude work waits for the first one to come free: there is no fallback to
the single token or to an API key.

**Rotation per site.** Rotation is on for a site unless its `llm` settings row
says `claude_pool_rotation: false`; nothing in migrations, boot or deploy writes
that value, and a settings save keeps it, so an explicit off survives
redeploys. While rotation is on, the single token's hold does not stop the site.
With rotation off, when the pool holds no token, or when the pool row or Vault
cannot be read, the site runs on the single token exactly as above, and one line
says why, without a value. The
single token's `claude_usage` record is never read for a pool decision or copied
into one. A site that signs Claude in with an API key never uses the pool.
While rotation is on, a usable pool token is enough for Claude stages to start:
no single token is needed, and admin Settings shows Claude ready from the pool.

**Managing the pool from Settings.** The Claude engine panel lists the pool's
tokens with their usage, holds and the one in use, through the routes under
`/api/settings/claude-pool`: `GET` the pool as this site sees it, `PUT
/rotation` with `{ rotation }` for this site's switch, `POST /tokens` with
`{ name, token }` to add, `PUT /tokens/:id` with `{ token }` to replace, `PUT
/tokens/:id/enabled` with `{ enabled }`, `POST /tokens/:id/check` for one usage
probe, and `DELETE /tokens/:id`, which deletes the entry's Vault secret too. Add
and Replace save nothing until the token passes the subscription-token format
check and a usage probe Anthropic answers, and refuse a token another entry
already holds; Add takes the first free `sleekdrops_claude_pool_NN`, up to five.
Every reply is the pool view, with no part of any value, and every change logs
one line naming the entry id.

### A missing credential fails loudly

A Claude stage with no token used to fall back to Gemini and log a warning
nobody reads. The panel said Opus 5, every session row said `gemini-2.5-flash`,
and articles came out of the cheap model unnoticed — for as long as it took
somebody to compare the two screens. There is no automatic downgrade now:
`modelFor` refuses, the article fails with the missing-credential message on
it, and `GET /api/settings` reports which engines actually hold a credential so
the Settings page can warn before anything is queued. A Codex stage is held to
the same rule, and both name the kind of credential their platform chose: an
API key that is missing is not excused by a token that is set. A login or key
the provider refuses reads the same way, so the pipeline does not retry it.

## Verification: every stage opens the web

Every stage that asks a model something gets live web access, with the same rules (`verificationRules`) and the same budget: at most 8 searches and 5 page reads.
A stale price or spec can then be caught wherever it turns up, not only by going back to research.
The topic picker and the image agent are the exceptions: they choose among what they were handed and write no fact into a page.

On Claude that is two in-process MCP tools (`src/llm/searchTools.ts`):
`web_search` over the same search the sweeps use, and `read_page` to read a
source rather than a snippet. Claude's own hosted WebSearch and WebFetch stay
off. On Gemini it is Google Search grounding, which
costs the forced-JSON response type — those stages ask for JSON in the prompt
and lean on `extractJson`, which already handles a fenced reply. On Codex it is
the CLI's own web search: these tools are in-process, and the Codex CLI
cannot be handed them.

**A specific still reaches a page only from the research.**
The reviewer and the approver fail any fact the research does not carry, and the Sources list is numbered from it.
So the outliner, the writer and the editor get a third tool on Claude, `record_fact`.
It takes the fact, the page, the publisher, the page's date and the source tier, and accepts the fact only when that page was opened with `read_page` in the same run: a search snippet is not a source.
It takes at most 5 facts a run and replies with the citation number to use, numbered after every existing source, or on a site that cites in plain words, asks for the source by name.
After the stage, what it recorded is added to the end of `research.facts` (`withFoundFacts` in `src/content/foundFacts.ts`), marked with the stage that found it, in the same write as the outline, draft or edit.
`dossierSources` numbers those facts after every other source, so the markers already in a draft keep their meaning.
Each run logs one `found facts recorded` line with what it recorded and what it was refused, and why.
Gemini and Codex cannot say which pages a run read, so on those engines the writing stages are told to use only facts the research already carries, and nothing is added.

The keyword strategist, the angle editor, the approver and the two sub-editors (compliance and graphics) search only to check.
They are told never to add a fact the research does not carry, and the approver still settles every claim against the research alone.

Every agent that gathers, writes or reviews also carries the source rules (`sourceDiscipline`): competing articles are competitive intelligence, never source material, and never get named, quoted, linked or paraphrased in the body.

`searchPolicy.test.ts` asserts the rule against the agent sources: every stage that asks a model searches and carries the rules and the source discipline, and only the outliner, the writer and the editor are offered `record_fact`.

## Web access: search and page reading

Two services can answer a search, asked in this order (`src/tools/webSearch.ts`):

1. **Web access**, when `WEB_ACCESS_URL` is set: a self-hosted
   agent-web-access service, called with the bearer token in `WEB_ACCESS_TOKEN`
   (`src/tools/webAccess.ts`). It also reads pages, with a real browser where a
   page needs one.
2. **SearXNG** at `SEARXNG_URL`, the private service in `apps/searxng`, for
   every search web access cannot answer. Without `WEB_ACCESS_URL` it answers
   them all.

One kind of search turns that order around: a photo from the free libraries is
looked for in the libraries' own searches first, which SearXNG asks, because a
general engine blocks after a few image searches in a row and those do not.

- At most three searches run at once in one process, and one a model asked for
  goes ahead of the sweeps in the queue.
- Web access keeps a pace so that search engines do not block it. A search that
  meets the limit waits for the time the service names: up to 90 seconds in a
  sweep, 10 seconds when a model asked, because one Claude run has 10 minutes in
  all. After that SearXNG answers it.
- Searches ask for the live web only (`scope: web`). The service's own index
  holds the pages this agent has read, and would hand them back as new results.
- To a search engine the words "this week" are only words, and it answers with
  pages that are months old. The topic scout looks for what is new, so one of its
  queries that says "this week", "this weekend" or "right now" is kept to the
  last week, and one that says "this month" to the last month. When that finds
  nothing or fails, the query is asked again without the period. A betting
  platform's queries are never kept to a period: there the words are about the
  match, and a period drops the leagues' own fixture pages, which often carry an
  older day or none.
- A result carries the day it was published where a service knows it, and a page
  the moment it was read, so a stage can tell news from an old page and time the
  price it saw. Web access keeps a page for a few hours, so that moment can be
  earlier than the request. Where a search and the page itself give different
  days a research sweep keeps the later one, because a page that is kept current
  can still carry the day it first went up. A day still to come is left out: it
  is the day of the match a page is about, not of the page.
- A result whose address is on no real site is left out. SearXNG has handed back
  Google's that way (`http:///url?...`), and nobody can open or cite one. An
  answer in which no result is usable is a failed search, and after web access
  SearXNG is asked. The service did answer, so this does not count towards
  leaving it alone.
- A research sweep opens the first two results of each search and puts up to
  6,000 characters of each page in the prompt: the parts that mention what the
  search asked for, under their headings (`src/lib/passages.ts`), because a page
  begins with its menus and what it measured stands further down. A page that
  mentions none of it gives its beginning. `read_page` gives a model the first
  12,000 characters, or with `find` the parts that mention what it is looking for.
- A page that is gone, empty or refused by its site stays unread. When the
  service itself has trouble, the page is read directly, as it is without web
  access.
- A page or photo address that points inside a network is never read, by web
  access or directly: localhost, names such as `searxng` or `*.internal`,
  loopback, private, link-local and other non-public IP addresses, a name that
  resolves to one, and a redirect to any of them. The model is told the address
  is not a public web page (`src/tools/publicAddress.ts`).
- After two failures in a row the service is left alone for five minutes, unless
  there is no SearXNG to ask instead.
- A run that used the web says so in its session's summary: how many searches
  each service answered, what kept web access from the others, and how many of
  its pages could be read (`src/tools/webUse.ts`). It is what tells a thin topic
  from a search that was down. A run cut off from outside, as by a deploy, leaves
  no such line, and a search Gemini or Codex makes itself is not in that count.

What the log says:

| Line | Meaning |
| --- | --- |
| `web searches answered` | how many searches each service answered, and how many of them without results; one line per sweep, model search or image search. A query asked again without its period counts once, by the last answer |
| `web access pace reached` | the pace limit was met, and when it ends |
| `web access search failed; asking SearXNG instead` | one search web access could not answer, and why |
| `web access set aside after repeated failures` | nobody asks web access for five minutes |
| `nothing found within the period; asking without it` | a topic scout query found nothing in the week or month it names |
| `search within the period failed; asking without it` | a topic scout query could not be searched within the week or month it names, and why |
| `web_search_failed` | how many searches no service answered, and why; an answer counts when none of its results is usable, and one from SearXNG also when it is empty and its engines did not respond |
| `pages could not be read` | how many pages of a research sweep stayed unread, and the first reason |

## Autonomy: what runs by itself

- **Topic scout**: runs on a schedule (Settings → *Autonomous topic scout*,
  default daily; in-process scheduler, no external cron needed). Manual and
  scheduled searches are inserted into the same durable queue and processed
  in order. It skips an automatic request while 30+ suggestions sit untriaged
  or another search is queued/running. A search abandoned by a recycled
  process is put back on the queue automatically.
- **Starting articles**: off by default. Set *Automated articles per day*
  (`auto_articles_per_day`, 0-10) with *Publish mode* on `auto` and the scheduler
  starts that many a day on its own (`pipeline/dailyArticles.ts`), as long as the
  worker and the topic scout are on. The day is the calendar day of the site's
  first edition, cut into one slot per article: a site set to 3 gets one in each
  eight hours. One is in progress at a time, and a new one starts at least an hour
  after the last new article or failure.
  - The topic picker chooses among suggestions from finished searches: articles,
    guides and roundups suggested in the last 7 days, and previews whose event is
    between 18 hours and 7 days away. If it cannot answer, the first in line is
    taken. When it is the Claude usage limit that stops it, no topic is taken that
    time.
  - A topic the pipeline turns down (too little evidence, no product to link, or a
    draft that keeps failing assembly) is replaced by the next pick, up to 4 tries
    for each article due so far that day, and so is an article you cancel. To stop
    for the day, set the number to 0.
  - Any other failure, such as an engine fault, a timeout or a missing credential,
    is run again after an hour, 3 attempts in all. The day's last topic still gets
    its own, so a day can end up to two tries over. An article run again after
    midnight counts towards the day it was started on, so it can go out on top of
    the new day's own.
  - An article the web search stopped keeps its topic and is run again every 3
    hours until the search is back, for up to a day. Those runs are not counted,
    and no other topic is started meanwhile.
  - An article the approver holds waits for you and does not count as published.
    Another topic takes its place, until 2 wait for each article due so far that day.
  - With no suitable topic waiting, the topic scout searches again after 6 hours
    instead of its usual interval. The Pipeline page says where the day stands.
- **Article pipeline**: fully autonomous once a topic is approved, by you or by
  the scheduler — the worker polls Postgres (the light pub/sub) and drives every
  stage to completion.
- **Publishing**: gated on your approval by default (`publish_mode=approval`);
  flip to `auto` for the approver to decide or `draft` to park the post unpublished.
- **Post art backfill**: on a site that gets drawn art (PunterGang), published
  posts without a picture get their art 3 at a time, at most every 30 minutes,
  and the site rebuilds when any was stored. See [PunterGang art](#puntergang-art).

## Publish targets: one per platform

Every platform publishes into the pipeline's own database - the Supabase
project `DATABASE_URL` names - where the `posts` and `affiliate_links` tables
hold every platform's rows, each tagged with its `platform_id`. What differs
per platform is its site: each rebuilds its own and is checked against its own
site URL. A platform's profile names the environment variables that hold
these (never the values), and `src/platform/publishTarget.ts` reads them at
publish time. Nothing falls back: a missing variable fails the publish with
`publish target for <platform>: <VARIABLE> is not set`, before anything is
written, and a platform whose site URL is the same as another platform's is
refused rather than published into it.

| | SleekDrops | PeakOdds |
|---|---|---|
| GitHub repo (`owner/repo`) | `GITHUB_REPO` | `PEAKODDS_GITHUB_REPO` |
| Site origin | `SITE_URL` | `PEAKODDS_SITE_URL` |
| Rebuild | `GITHUB_TOKEN`: `content-updated` repository dispatch to `GITHUB_REPO` | `GITHUB_TOKEN`: `peakodds-content-updated` repository dispatch to `PEAKODDS_GITHUB_REPO` |
| Development site origin (admin link only) | `SLEEKDROPS_DEV_SITE_URL` | `PEAKODDS_DEV_SITE_URL` |

The development site origin is where the site's `develop` branch deploys
(`https://develop.sleekdrops.pages.dev` and `https://develop.puntergang.pages.dev`).
Its name is built by `platformEnvName` (`src/platform/envName.ts`) as
`<PLATFORM_ID>_DEV_SITE_URL`.
Nothing publishes through it: `GET /api/platforms` reports it, with the live
origin, as each site's development and production links and the branch each
deploys from (`develop` and `main`, from `src/platform/siteBranches.ts`).
Unset or not an http(s) URL, the link is reported with a null `url`.

`GITHUB_TOKEN` is shared. The content tables live in the same database as the
pipeline (migration 019 creates them, 022 shares them between platforms and
023 takes PeakOdds' previews), so whatever database the agent runs against is
the one every platform's publish goes live from.
`GITHUB_REPO` and `SITE_URL` no longer have built-in defaults: a SleekDrops
deployment must set both (`AshishAcharya083/sleekdrops` and
`https://sleekdrops.com` in production), or every SleekDrops publish fails
naming the one that is missing. Each platform's dispatch carries an event type
of its own (`dispatchEventType` in its publish target), so the workflow that
deploys one brand's site never runs for the other's publish. A platform that
names a rebuild hook variable instead must hold an http(s) URL there, and it is
treated as a secret: no message quotes it. None does today: a Cloudflare deploy
hook only rebuilds a project Cloudflare builds from git, and this repository
uploads its builds from GitHub Actions.

Both tables are keyed by `(platform_id, slug)`, so two platforms can each have
a post or a `/go/` link of the same slug, and every read, hero swap and delete
names the platform whose row it means. Every post also names its
`edition_id`, an affiliate link names one only when it is not for every
edition, and a post's `category` must be one of its own platform's
`platforms.categories`, checked by a trigger on every insert and on every
update that sets `category` or `platform_id`.

Each site build reads the same Supabase project through its Data API with the
public publishable key, and keeps only its own platform's rows: `apps/sleekdrops`
(SleekDrops) filters on `platform_id=eq.sleekdrops` in
`apps/sleekdrops/src/lib/content-source.mjs`, and `apps/peakodds` on
`platform_id=eq.peakodds` in `apps/peakodds/src/lib/content-source.ts`.
So each site's `/go/` links and posts come only from its own rows, whatever
slugs the other platform uses.

### Event-bound pieces

An article with `event_starts_at` set (a match preview) is refused at publish
from kick-off on, with an error naming the event time, however it reached the
publish stage. Before kick-off the publisher writes `event_starts_at` and
`odds_as_at` (ISO 8601 UTC) onto its post row, so a site can show "This
preview has expired" once the event starts; a corrected kick-off time is a
change that rebuilds the site. The two columns are written only for an
event-bound piece, so a SleekDrops post leaves both empty.

### Provisioning PeakOdds (operator follow-up)

None of this blocks a build or a test - PeakOdds publishes fail with the
message above until it is done.

1. Set `PEAKODDS_SITE_URL` to the origin the site deploys to and
   `PEAKODDS_GITHUB_REPO` to the repository whose workflow deploys it on a
   `peakodds-content-updated` dispatch. `GITHUB_TOKEN` must be allowed to
   dispatch to that repository too.
2. Add both to wherever the agent runs (`apps/agent/.env` locally). Its posts
   go into the pipeline's own database, so there is nothing to create for them.

### Importing PeakOdds' legacy posts

Before every platform published into the pipeline's database, PeakOdds had a
content database of its own. Set `PEAKODDS_CONTENT_DATABASE_URL` to that
database's connection string and the agent copies its posts into the shared
`posts` table at boot, after migrating and seeding the platforms and before
any worker starts (`src/platform/peakodds/legacyPostImport.ts`). It is an
optional, one-off import source, never a place anything is published to.

- Each post lands with `platform_id` `peakodds` and the edition its row's
  `edition_id` column names.
  A table without that column falls back to an `edition` (or `editionId`) key
  in the post's frontmatter, which PeakOdds' publisher never wrote, so its rows
  are usually all skipped.
- A post whose edition is missing or is not one of PeakOdds' editions is
  skipped and logged by slug, as is a post the shared table refuses (a category
  PeakOdds does not publish under, say); the rest still land.
- `event_starts_at` and `odds_as_at` come with a post only when both the old
  table and the shared table have them; the shared table has neither today.
- A PeakOdds post already in the shared table, copied earlier or published
  since, is never overwritten, and SleekDrops' posts are never read or
  touched. Booting again copies only what is still missing, so the variable
  is safe to leave set.
- A database that cannot be reached or has no `posts` table is a warning
  naming the variable, and boot carries on; the next boot tries again.
- Affiliate links are not copied.

The boot log's `legacy posts imported` line counts what was `read`,
`inserted`, `already_present` and `skipped`.
A skipped post is skipped again on every boot, so `skipped` may never reach 0.
The variable can be removed once a boot inserts nothing and every slug the
skip warnings name has been fixed in the old database or accepted as left
behind.

## Social distribution

Publishing an article queues it for every connected social channel instead of
posting inline. Publish is re-entered by `/api/articles/:id/republish`, by a
retry-from-stage and by the editorial feedback loop, so an inline post would
fire again for the same slug every time; `distribution_queue` is unique on
`(slug, channel_connection_id)`, which makes the second pass and every pass
after it a no-op. A piece parked as a draft enqueues nothing, on the same
reading of `publish_mode` that keeps the rebuild dispatch from firing.

- **Per platform, never across.** An article is queued only for the
  channels of its own platform (`channel_connections.platform_id`), and an
  item pairing one platform's article with another's channel is never claimed.
  A social account belongs to one platform: connecting a Page another platform
  already posts through is refused (409). Pasted credentials, placement
  settings and the Facebook body-link budget are each platform's own settings.
- **The distribution gate.** Each platform's `distribution_enabled` setting
  switches its enqueueing, posting and insights reads. A platform with no such
  row is off. SleekDrops' row is `true`. PeakOdds' stays off until the operator
  has confirmed its Facebook Page is age-restricted to 18+ and
  country-restricted to the audiences it serves; only then should its
  `distribution_enabled` be set to `true`.
- **Social posting setup.** Each platform's `social_posting` setting (one
  keyed settings row, read over defaults by `distribution/socialPosting.ts`)
  says what it posts, when and how: the post types and categories it shares,
  its time zone and posting hours, a daily limit per account, a minimum gap
  between posts on one account, voice notes for its captions, hashtags and the
  networks they go on. A platform that never saved one posts every post type
  and category, 07:00-21:00 Australia/Melbourne, at most 4 a day per account,
  90 minutes apart, with no voice notes and no hashtags (Instagram chosen for
  when some are added). `GET`/`PUT /api/distribution/social-posting` read and
  save it for the signed-in platform, with the choices it may pick from: post
  types from its brand profile, its own categories and the networks a channel
  spec exists for. A save is validated whole and refused with the field it
  names (`daily_limit: must be a whole number from 1 to 24`); a refusal changes
  nothing, and each save logs one outcome line. Settings > Distribution edits
  it under "Social posting". PunterGang's setup can be saved, but its
  distribution stays off until its gambling rules for social posts are added;
  voice notes do not stand in for them.
- **What is queued.** An article whose post type or category the setup leaves
  out is not queued: `enqueuePublishedArticle` returns `skipped: 'filtered'`,
  described as `not distributed (post type <type> not selected)` or
  `(category <category> not selected)`, and logs the platform, article and
  reason.
- **When it posts.** Each item is queued with a `scheduled_at` from
  `nextPostingSlot` (`distribution/schedule.ts`, pure, with the clock
  injected): the earliest moment inside the posting hours, on the site's own
  clock across daylight-saving changes, at least the minimum gap after the
  latest item posted or scheduled on that channel, on a local day still under
  the daily limit, else the next day's opening. The worker re-checks at claim:
  an item whose slot has moved (hours, limit or gap changed since, or a retry
  backoff ending at night) goes back to `pending` at its new slot without
  spending an attempt or failing, so a retry never posts outside the hours.
- **Voice notes and hashtags.** The caption writer gets a site's voice notes
  as a delimited style note that may shape tone only; the authorship and
  headline checks still run on what comes back. The disclosure, the link line
  or link-in-bio cue and the first-comment cue are composed as before.
  Hashtags are appended only on the chosen networks, only into the room left
  under the network's caption limit and tag limit, dropped from the end when
  they do not fit, with a `hashtags dropped for want of room` log line.
- **Organic only.** Posting is organic. The Facebook client refuses any Graph
  path outside the Page, post and token endpoints it uses, so an ad, a boost or
  a promotion cannot be created from here.
- **Readiness gate.** An item is handed to a provider only once
  `<site>/blog/<slug>` - on the channel's own platform's site URL - returns
  200 and serves the `og:title` and `og:image` of its article as it stands
  at the check, so a hero or title changed while the item waited for its slot
  is matched once the site serves it, and an older build keeps the gate shut.
  An item whose article is gone is checked against the values it was queued
  with. The site is a static build: for about 90
  seconds after publish that URL is a 404 or the previous piece, and the link
  preview a network fetches first is the one it caches. The gate re-checks
  every 15s and gives up after 10 minutes, which fails the item rather than
  posting it.
- **Retries.** Bounded at five provider calls with exponential backoff (60s
  doubling to an hour) and a terminal `failed` state. An attempt is spent
  immediately before the call, so a worker that dies mid-post cannot spend the
  same one twice. A provider may throw `PermanentProviderError` to fail now.
- **Providers.** A network is one file implementing `SocialProvider`
  (`authenticate`, `refreshToken`, `post`, `fetchInsights`), bound to its name
  in the registry (`distribution/providers.ts`) at boot in `index.ts` - out
  loud rather than by an import side effect, because the registry is what the
  worker's claim filter reads. Nothing in the queue, the worker or the schema
  names a network, and the worker only claims work for a provider that is
  actually registered.
- **Credentials.** A connection stores a `token_ref` - the *name* of a secret -
  resolved at post time from the `channel_credentials` settings row, else from
  the environment variable that name maps to (`facebook-page-token` →
  `FACEBOOK_PAGE_TOKEN`), which is how a deployment's secret store arrives.
  Only names reserved for channel secrets resolve from the environment: the
  env form must start with the network's own name (`FACEBOOK_`) or `CHANNEL_`,
  and must not be a variable the agent reads as its own configuration
  (`FACEBOOK_APP_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, ...), so a `token_ref`
  can never forward a platform secret to a network. No
  token value is stored in Postgres by this code, written to `last_error` or
  logged, and `/api/settings` never returns the credentials row. Token expiry
  staleness is derived in `distribution/channels.ts` and reported by
  `GET /api/distribution`.
- **Hero provenance.** `articles.hero_image_source` records `operator`, `found`
  or `generated` at all three hero paths. Only a hero we generated is offered
  to a provider for native upload: uploading grants the network a sublicensable
  licence, which is not ours to grant in a photograph the image agent found.
- **Per-channel rendering.** `distribution/render` composes the post a
  provider sends - it never writes copy of its own. The caption is headline,
  then the first-comment cue when that is the placement, then the affiliate
  disclosure when the keyword plan's intent is a monetised one; the cue and the
  disclosure are registered house text (`SOCIAL_HOUSE_BLOCKS`), so the
  repetition metrics skip them and they are never what a caption limit cuts.
  The generated headline is scored by `detectSlop()` - a trip buys the model
  one regeneration with the hits handed back, and a second trip falls back to
  the dek deterministically. Copy is rendered per channel against that
  channel's caption limit (`render/channels.ts`), so a 300-character network is
  one more entry rather than a rewrite.
- **Image ladder.** A hero we generated is uploaded as it is; a `found` or
  `operator` hero is replaced by a fresh 1200x630 social card through the same
  `generateImage` path the image agent uses; if that fails there is no image
  and the placement resolves to `in_body`, where the link preview carries the
  post instead. The destination URL is UTM-tagged with the placement that was
  actually used.
- **The Facebook Page adapter.** `distribution/providers/facebook.ts` is the
  only Facebook-aware module in the platform; everything else addresses the
  Page through `SocialProvider`. It posts on Standard Access with a Page token
  from a Meta sign-in or one the operator mints, scoped for
  `pages_manage_posts`, `pages_read_engagement` and `pages_manage_engagement`
  (the third is the first comment - see the root README for the setup). `first_comment` uploads the payload's image to
  `/{page}/photos` and then posts the URL on the post's `comments` edge;
  `in_body` posts to `/{page}/feed` with `link` set so Meta scrapes the card off
  our own page. Every call reads the token back through `debug_token` and writes
  the expiry onto the connection; a token Meta has stopped honouring sets
  `needs_reauth` instead of failing silently, and no error message or log line
  carries a token - calls are authorised with a bearer header rather than a
  query parameter, and everything the adapter writes down is scrubbed of it.
- **The Instagram adapter.** `distribution/providers/instagram.ts` posts to an
  Instagram professional account as the Facebook Page it is linked to: the
  connection's external account id is the Instagram user id, and its credential
  is that Page's token, kept under `instagram-account-token` (or the
  `INSTAGRAM_ACCOUNT_TOKEN` a deployment mounts). Both adapters share one Graph
  client, `distribution/providers/metaGraph.ts` - the organic-only path check,
  the bearer header, the call timeout and the token classification. A post
  first reads `content_publishing_limit` and, at the daily limit, waits an hour
  and checks again without creating anything or spending one of the item's
  attempts (`ProviderWaitError`); it then creates a media container from the
  payload's `image_url` and caption, polls the container a bounded number of
  times until its status is `FINISHED`, publishes it on `media_publish`, and
  records the media id and its permalink on the queue row (`remote_url`,
  migration 032). Instagram has no text-only post and no first comment: every
  placement resolves to `in_body`, and an item with no image we may upload is
  held (`no_safe_image`) rather than posted without one. The caption leads with
  the affiliate disclosure so it sits inside the first 125 characters the feed
  shows, keeps to 2,200 characters, 30 hashtags and 20 mentions, and ends with
  a `Full guide: link in bio.` line over the tagged article address as plain
  text. A rejected token sets `needs_reauth` exactly as a Page's does. Insights
  are read through the same collector as Facebook's and stored as reach, likes,
  comments, saves and shares (`distribution_metrics`, migration 032).
- **The Instagram image.** Instagram takes a JPEG between 4:5 and 1.91:1 of at
  most 8 MB. `distribution/render/jpeg.ts` is the only module that imports the
  image library (`sharp`): it crops the hero or the social card to that frame,
  scales it to at most 1,440 px wide and steps the quality down until it fits.
  The result is uploaded under the site's own social folder with a name of its
  own (`social/<platform>/<slug>-<channel>-<suffix>.jpg`, from
  `tools/heroImages.ts`), never over an existing object.
- **The body-link budget.** Meta caps a non-subscribing Page at roughly two
  organic link posts a month (`FACEBOOK_BODY_LINK_CAP`, default 2), so a body
  link is a counted resource. The count is derived from the posted `in_body`
  rows for that Page this month rather than kept in a counter, so it cannot
  drift from what actually went out; when it is spent the item is re-composed
  with the link in the first comment rather than spent on a rejection. A genuine
  quota error from the API beats the local count and is remembered for the rest
  of the month (`facebook_body_link_budget`), because the cap's rollout is a
  test and the rows can be behind it.
- **The ladder, and what a hold is.** A hero we generated is uploaded natively;
  a `found` or `operator` hero is replaced by the payload's generated social
  card; no image we may upload falls back to `in_body`, which still earns the
  card; and no image *plus* a spent budget parks the item in `held`, where the
  panel shows it, rather than posting a caption with no link anywhere. A
  provider asks for that by throwing `ProviderHoldError`, which the worker
  treats as neither a success nor a failure.
- **A degraded post.** The first comment is a second write that can fail on its
  own, and a post that is live with no link is worse than either placement. A
  comment that will not go up after its retries is answered by appending the URL
  to the caption through the post edit endpoint, and the row is marked
  `degraded` with what happened. Nothing after the post is created ever throws:
  a retry there would put the same article on the Page twice.
- **Rendered once, then kept.** An adapter renders at post time through
  `renderForItem`, which writes the result back onto the queue row (payload and
  placement together) and reads it back on every later attempt. Rendering is
  deliberately not idempotent - the copy call runs warm and a rights-unsafe
  hero buys a fresh card - so a retry that re-rendered would say something
  other than what an operator saw, and would buy a second image to say it with.
- **The admin Channels surface.** `distribution/admin.ts` is everything the
  panel's Channels tab reads and does, behind the same bearer as the rest of
  the API. `GET /api/distribution` lists every connection with its token tier
  (`ok`, `notice` inside 30 days, `warning` inside 7, `critical` inside 1,
  `expired`), a presence-only credential readback (stored or not, pasted in the
  panel or mounted by the deployment - never the value), its placement and the
  setting that decided it, the network's body-link budget where it rations one,
  and per-filter queue counts. `GET /api/distribution/channels/:id/queue?status=`
  filters one channel's queue (`held` includes an item waiting at the readiness
  gate, which retries by itself). `POST /api/distribution/channels` connects from
  a pasted token (checked with the network's `authenticate` before anything is
  stored, then kept in `channel_credentials` under the adapter's
  `defaultTokenRef`) or from the name of a secret the deployment already mounts
  (a secret name another account's connection already uses is refused rather
  than overwritten);
  `PUT .../channels/:id/credential` replaces a token and refuses one for a
  different account; `DELETE .../channels/:id` disables rather than deletes, so
  the queue's history and insights survive, and forgets a pasted token. Manual
  recovery is `POST /api/distribution/items/:id/retry` (failed only),
  `.../release` (held only), `POST /api/distribution/items/bulk` for the bulk
  bar, and `PUT .../items/:id/placement`, which resets the payload to the
  baseline for the new placement so the next attempt composes it afresh. Retry
  and release grant a fresh round of attempts and a fresh readiness window: a
  person deciding to try again is a new decision, not the next backoff. A held
  row carries `hold_reason` (`no_safe_image` or `link_budget_exhausted`,
  migration 016), set from `ProviderHoldError`'s optional reason, so the panel
  can lead with the fix rather than the provider's sentence.
- **Continue with Facebook.** With `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET`
  set, an operator connects Pages from the Channels tab by signing in with Meta
  instead of minting a token (`distribution/metaSignIn.ts`).
  `GET /api/distribution/meta?origin=<panel origin>` says whether the sign-in is
  available, names whichever of the two settings is missing (never a value), and
  gives the redirect address to register in the Meta app under Facebook Login →
  Settings → Valid OAuth Redirect URIs: `<panel origin>/channels/meta-callback`.
  `POST /api/distribution/meta/sign-ins` writes a `channel_sign_ins` row (migration
  031) bound to the site and that redirect address, with a random state that
  works once and expires 10 minutes after it is issued on the database clock, and
  answers with Meta's dialog address for `FACEBOOK_GRAPH_VERSION`, asking for
  `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`,
  `pages_manage_engagement`, `read_insights`, `instagram_basic`,
  `instagram_content_publish`, `instagram_manage_insights` and
  `business_management`. Meta
  sends the operator back to the panel, which takes the code and state off the
  address bar and posts them to `POST /api/distribution/meta/sign-ins/exchange`:
  the state is used up, the code becomes a long-lived user token and that the
  Pages on `me/accounts`, whose Page tokens never expire, each with the
  Instagram professional account linked to it. Those stay on the sign-in row;
  the reply lists each Page's id, name, whether the operator can post to it
  (`CREATE_CONTENT`) and whether it is already connected, then the linked
  Instagram account's id and username with the Page it is linked to
  (`linkedPageId`) - and no token. A Page with no linked account lists none. A sign-in missing any of the Page permissions is refused naming what is
  missing; declining `business_management` is allowed, and declining an
  `instagram_` one still connects Pages but lists no Instagram account, and
  the reply names what was declined (`instagramDeclined`). `POST .../sign-ins/:id/connect` connects the
  ticked Pages and Instagram accounts through the same `connectChannel` a pasted
  token goes through, so the Page token lands in `channel_credentials` exactly as a pasted one does and
  a `needs_reauth` channel comes back with its credential replaced, then deletes
  the sign-in. An unknown, used, expired or other site's sign-in is refused with
  one message, and a row past its expiry is deleted by the next sign-in and by
  the distribution worker's reaper. The Meta app can stay in Development mode:
  anyone with a role on the app can sign in for the Pages they manage.
- **Placement is per network.** A new item's placement is read from
  `<provider>_link_placement` (seeded as `facebook_link_placement` from the
  existing default) and falls back to `distribution_link_placement`, so the
  body-link rule that makes the choice matter can differ by network. `PUT
  /api/settings` accepts the setting for any registered or connected network.

- **Reading a post back.** A separate scheduled job (`distribution/insights.ts`,
  its own interval so it can never hold up the queue that is posting) pulls the
  aggregate impressions, clicks and reactions for each posted item at a widening
  cadence - an hour, six, a day, three days, a week after the post - and then
  stops. Readings land in `distribution_metrics` keyed by queue item, and
  placement is joined from the queue row rather than copied onto the reading, so
  `GET /api/distribution` can report what each placement actually earned. A
  fetch that fails is logged and retried every 15 minutes until the window
  closes; it never touches the row's `last_error`, which is the account of the
  *post*.
- **The flag.** A `first_comment` item accumulating impressions with near-zero
  clicks sets `distribution_queue.insights_flag`. That is the signature of the
  one failure the API cannot report - a comment link the network rendered as
  unclickable plain text, where the comment posts fine and returns an id and the
  only symptom is referrals that never arrive. The flag is recomputed rather
  than latched, so a post whose clicks arrive late clears it - but from every
  counter the network has reported, not from the last reading alone. The
  counters are lifetime totals, so each is read at the highest it has reached,
  and a reading the network answered with nothing (stored as NULL, which is not
  zero) neither raises a flag nor withdraws one. That is also how the placement
  comparison adds a post up, so one empty response cannot drop a post's real
  impressions and clicks out of its placement. Only `first_comment` can carry
  the flag. Note the click side of the corroborating first-party analytics is
  consent-gated (`apps/sleekdrops/src/lib/analytics.ts`), so referral counts are a
  floor, not a total.

## Betting links

A platform whose monetisation is `betting` (PeakOdds) earns through betting-app
links staff manage by hand on the admin's Betting links tab. Each one is an
`affiliate_links` row of that platform with a `partner_name`, so the site's
`/go/<slug>` redirect resolves it like any other link. Pipeline-authored and
Amazon rows have no partner name and are not listed or editable there.
`src/db/bettingLinks.ts` holds the rules; the admin API routes are:

- `GET /api/betting-links` - the platform's betting links, by edition, partner
  name and slug: `{ betting_links }`
- `POST /api/betting-links` - add one from `{ slug, partner_name, default_url,
  edition_id }` and, optionally, its offer: `{ betting_link, rebuild }`. 409
  when the platform already has a `/go/` link with that slug, a
  pipeline-authored one included
- `PUT /api/betting-links/:slug` - change its partner name, destination and
  edition (the slug never changes), and any offer field it sends:
  `{ betting_link, rebuild }`
- `DELETE /api/betting-links/:slug` - the removed link as
  `{ betting_link, rebuild }`. 409, naming the posts, while any published post
  of the platform still links `/go/<slug>`
- `GET /api/betting-links/ad-slots` - how full each offer space of each
  edition is: `{ ad_slots }`

A betting link can carry an offer for the site's offer spaces, and each site
has Advertising settings (`GET`/`PUT /api/advertising`); see
[docs/betting-links.md](docs/betting-links.md). Every write asks for the site's
rebuild and reports it as `rebuild: { dispatched, dispatch_error }`; a failed
request never undoes the write.

The destination must be an https address with no Associates `tag=` that is not
itself a `/go/` link, and the edition one of the platform's own. Invalid input
is a 400, a slug the platform has no betting link for a 404, and every route
answers 409 for a platform that does not earn through betting links.

## Deals tab

A platform that offers deals (`offersDeals`, SleekDrops) lists and steers them
on the admin's Deals tab; `GET /api/platforms` reports it as `deals_enabled`.
`src/content/dealAdmin.ts` holds the request rules and `src/db/deals.ts` the
deals themselves; the admin API routes are:

- `GET /api/deals?limit=` - the platform's deals in every status, newest first,
  each with its price proof and `is_live`: `{ deals, has_more }`. `limit` is
  1-200, 50 when left out
- `POST /api/deals/:id/take-down` - marks the deal taken down by the operator
  and asks for the site's rebuild: `{ deal, rebuild: { dispatched,
  dispatch_error } }`. A failed rebuild request never undoes the take-down
- `GET /api/deals/settings` - the automatic deals switch and daily target:
  `{ deals_settings: { enabled, daily_target } }`
- `PUT /api/deals/settings` - saves `enabled`, `daily_target` (a whole number
  from 0 to 20) or both, keeping the field it leaves out; no rebuild

Invalid input is a 400, a deal the platform does not have a 404, and every
route answers 409 for a platform that does not offer deals.

## State model (PostgreSQL)

- `platforms` - one brand per row (SleekDrops is `sleekdrops`): byline,
  brand text, audience, categories, post types, article shapes, editorial
  rules, monetisation, blocked link domains and topic
  classes, scout queries, per-agent goals, the profile version in force, and
  its publish target as the *names* of the env variables holding the GitHub
  repo, site URL and rebuild hook (null = repository dispatch).
  Monetisation is one of `MONETISATION_MODES` in `src/platform/types.ts`:
  `amazon` earns through Amazon go-links built from the research (SleekDrops);
  `betting` earns only through go-links whose destination staff attached, with
  no Amazon link built or required (PeakOdds); `none` carries no affiliate links
- `editions` - one audience of a platform (SleekDrops has `au`): time zone,
  currency, locale, its own scout queries and a compliance footer. A new
  edition is a row, not a code or schema change
- `platform_profile_versions` - append-only history of every profile edit,
  with author and timestamp; `articles.profile_version` records which one an
  article was commissioned under
- Every `topics`, `articles`, `scout_runs`, `agent_sessions`,
  `product_offers`, `channel_connections` and `settings` row carries a
  required `platform_id` (no default), and topics, articles and scout runs an
  `edition_id`. SleekDrops is written by migration 018; any other platform in
  `src/platform/profiles.ts` is seeded at boot if absent, and from then on the
  database copy is the one that is edited. `src/platform/registry.ts` is the
  only lookup, and an unknown or missing platform id throws
- `topics` — scout suggestions; `suggested → approved/rejected` (unique per
  platform on normalized title = the "never repeat a topic" guard, alongside
  the published-posts check)
- `articles` — the work unit ("card"): stage, status, dossier/keyword plan/
  brief/draft/review/frontmatter/approval JSONB, revision round, error, failure
  class (`transient`/`outage`/`content`/`genuine`) and the attempts the last stage run took
- `agent_sessions` — one row per agent run: model, tokens in/out, cost USD,
  duration, summary/error
- `settings` — publish_mode, automated articles per day, per-agent models,
  revision cap, worker toggle, keyed by `(platform_id, key)`
- `shared_settings` — settings that apply to every platform at once, keyed by
  `key`: `llm_credentials` holds the AI Studio key, the Claude token, the
  Anthropic and OpenAI API keys and the ChatGPT login Codex signs in with
- `scout_runs` — durable topic-search jobs (`queued → running → done/failed`);
  heartbeat recovery re-queues work abandoned by a recycled instance
- `channel_connections` — one connected social account per row: provider,
  external account id, secret *references*, expiry, status
- `distribution_queue` — one item per (published slug, channel), carrying the
  rendered payload, placement, schedule, attempts and the remote post id;
  unique on `(slug, channel_connection_id)`
- `distribution_metrics` — aggregate impressions/clicks/reactions per posted
  item, joined back to the placement its row used; filled on a widening
  schedule (`insights_next_at`/`insights_done` on the queue row) that stops
  eight days after the post

The workers claim queued articles and topic searches atomically, run the
corresponding agent, record the session, and route the work onward. Stranded
`running` rows are re-queued automatically.

## Run it

```bash
pnpm db:up                                  # repo root — Postgres on :5544
cp apps/agent/.env.example apps/agent/.env  # fill in keys
pnpm dev:agent                              # migrate + API + worker + admin UI on :8787
```

Required env: `GEMINI_API_KEY` (or Vertex on GCP) and `SEARXNG_URL` (a local
SearXNG, see [apps/searxng/README.md](../searxng/README.md)); add
`CLAUDE_CODE_OAUTH_TOKEN` to write prose on your Claude plan (or one of the
other engine credentials, see [the engines](#three-engines-routed-by-model-id)). For publishing,
each platform's publish target - for SleekDrops `DATABASE_URL` (the Supabase
Session pooler URI), `GITHUB_REPO`, `SITE_URL` and `GITHUB_TOKEN` (repo
dispatch); see [Publish targets](#publish-targets-one-per-platform). For hero
images, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. For the admin panel,
`SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (see
[Admin sign-in](#admin-sign-in)). Optional: `WEB_ACCESS_URL` with
`WEB_ACCESS_TOKEN` (see [Web access](#web-access-search-and-page-reading)).

### Admin sign-in

Operators sign in to the admin panel with Google through Supabase Auth; there
is no shared admin token. Every `/api` route except `GET /api/health` needs
`Authorization: Bearer <Supabase access token>`, checked by one middleware,
`src/api/operatorAuth.ts`. It asks Supabase's `GET /auth/v1/user` with
`SUPABASE_PUBLISHABLE_KEY` and lets the request through only for a Google
sign-in with a confirmed email that is in the `admin_operators` table. An
accepted token is remembered for 60 seconds; a refusal is never remembered.
A missing, invalid or expired token answers 401, and a sign-in that is not
let in (not Google, an unconfirmed email or one not on the list) answers 403.
When Supabase or the allow-list cannot be reached the request answers 503, as
does every route but health without `SUPABASE_URL` or
`SUPABASE_PUBLISHABLE_KEY`. Each refusal is logged once with the Supabase user
id and the reason, never the email or the token. `GET /api/me` answers
`{ "email" }`. `GET /api/health` touches neither the database nor Supabase.

To let someone in, add their Google email as a row of `admin_operators` in
Supabase's Table Editor (case does not matter); delete the row to lock them
out within a minute. The table is closed to the Data API. Supabase itself
needs the Google provider turned on (Authentication → Sign In / Providers) and
`<panel origin>/auth/callback` in Authentication → URL Configuration →
Redirect URLs, for each address the panel is opened at
(`http://localhost:8787/auth/callback` locally; the Vite dev server's page has
no sign-in settings, so sign in on the page the agent serves).

The allow-list also stops sign-ups before Supabase creates anyone, through
the Before User Created hook `public.hook_before_user_created` (migration
042). It lets a new Supabase user be created only for a Google sign-in whose
email is in `admin_operators` (case does not matter). It refuses any other
email, any other provider and a sign-in with no email with a 403, so a
stranger never gets a Supabase user or a session. The panel then shows "This
Google account is not on the admin allow-list." on the sign-in screen. Only
Supabase Auth's own role may run the function or read the list for it. Each
newly accepted token is logged once as `admin sign-in accepted` with its
`supabase_user_id`, never the email.

The hook does nothing until it is switched on, once in each Supabase project
an admin environment signs in through (an Owner or Administrator does it):
Authentication → Hooks → Add hook → Before User Created, choose Postgres,
schema `public`, function `hook_before_user_created`, and save. It does not
remove users created before it was switched on: delete any you do not
recognise under Authentication → Users. The server check above stays the
backstop for those users and for any project where the hook is off.

`pnpm db:up` gives you a throwaway local database, and publishing against it
writes that database's `posts` table - nothing reaches the live site. Point
`DATABASE_URL` at the Supabase project to work on production data, but never
while Hera's Test environment runs the agent (see
[Hosting on Hera Cloud](#hosting-on-hera-cloud)).

`DATABASE_URL` has no built-in default. Left unset, the `pg` driver resolves
the connection from `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` and
falls back to `localhost:5432` - the standard port a sidecar or service-container
Postgres listens on. Port 5544 is only the host-side mapping `pnpm db:up`
publishes on a laptop, so it is never right inside a container. Boot - and
`pnpm db:migrate` - waits up to 30s for the database to answer before giving up,
so the agent may start before Postgres does.

## Telemetry (Hera Analytics)

Every admin API request and every pipeline stage or topic scout run reaches
Hera Analytics as a trace, with the Postgres queries and outgoing `fetch` calls
it made nested inside it, and every line written through `createLogger` is
exported as a log record tied to the trace it was written in.
`src/lib/telemetry.ts` owns all of it; `src/lib/telemetryBootstrap.ts` starts
it with `node --import` before `src/index.ts` loads, which `pnpm dev`,
`pnpm start` and the Dockerfile's `CMD` all do.

Turn it on by setting both of these, in `apps/agent/.env` locally or in the
container's runtime environment:

| Variable | Meaning |
| --- | --- |
| `DEVTEAM_ANALYTICS_HOST` | Hera Analytics origin; export goes to `<host>/v1/ingest/otlp/v1/traces` and `/v1/logs` |
| `DEVTEAM_ANALYTICS_SERVER_KEY` | the environment's write-only server key, sent as `X-DevTeam-Key` on every export - a credential, runtime only |
| `DEVTEAM_ENVIRONMENT` | `deployment.environment` (default `local`; the hosted environment's slug, `test` on Hera's Test) |
| `DEVTEAM_RELEASE_VERSION` | `service.version`; when empty, the first 7 characters of the commit |
| `DEVTEAM_COMMIT_SHA` | `devteam.commit_sha`, the full commit, left out when empty |

With either of the first two empty nothing is started and the only sign is one
`telemetry off` boot line.
Export never uses `DEVTEAM_ANALYTICS_INGEST_KEY`: that key ships in the admin
panel's browser bundle, and Hera Analytics treats what it sends as unverified
client data, so setting it alone leaves telemetry off.
On Hera Cloud the last three are set by Hera when the container runs (see
[Hosting on Hera Cloud](#hosting-on-hera-cloud)); nothing about a release is
baked into the image.

The same host and server key carry the agent's product events, such as an
assembly send-back, through `src/lib/productEvents.ts` to `<host>/v1/ingest/events`;
[docs/analytics-events.md](docs/analytics-events.md) lists them.

Every span and record carries `service.name = hulaki-agent`.
A request whose `X-Devteam-Trace-Id` header is exactly 32 hex characters - the
admin panel's analytics session - has it recorded as `session_id` on its span
and on every log line written while it runs, so a panel error leads to the
agent's own request.
Request spans are named by method and route template (`GET /api/articles/:id`);
`/api/health` is not traced, a successful health probe writes no `request`
log line (a failed one is logged once, with its status), and database and fetch calls outside a request or
a job span are not recorded, so idle worker polling exports nothing.
Background work gets its span from `withJobSpan` (`pipeline.stage` carries
`article_id`, `stage` and `platform_id`; `pipeline.scout` carries
`scout_run_id` and `platform_id`), and a failed run marks it as an error.
Each channel post is a `distribution.publish` span and each post insights
reading a `distribution.insights` span, one per queue item, never per poll.
Both carry `queue_item_id`, `provider`, `slug` and `placement`, plus
`platform_id` once the channel connection is loaded and `outcome` (posted,
waiting, retry, failed, blocked or held for a post; recorded, flagged,
unavailable or failed for a reading).
A post is an error only when it finally fails (connection gone, readiness
window run out, a permanent provider error or retries exhausted), with the
message stored on its queue row, or only the type and code of a Postgres error
that caused it; a reading is an error when its fetch fails or the database
throws.
Any throw is an error too.

What is kept out of spans: URL query strings (stripped from every URL
attribute), request and response header values (header capture is off, and the
user agent, client address and `Host`-derived attributes are dropped) and SQL
parameter values (pg enhanced reporting is off; the statement text with its
`$1` placeholders is kept).
A Postgres error, whose message can echo a bound value, is exported - as a span
status or a logged error field - only as its error type and SQLSTATE code.
The prompt and tool content the Google ADK writes onto its spans is dropped too.
Export runs in background batches, each request bounded by `EXPORT_TIMEOUT_MS`;
an unreachable ingest host never slows a request or a stage, and its errors go
to stderr as `telemetry export problem` lines, never back through the exporter.
SIGTERM and SIGINT flush what is pending inside the shutdown deadline.

## Hosting on Hera Cloud

`.devteam/app.yml` declares two hosted services. `agent` is the admin API, the
worker, the scheduler and the admin panel in one container, built from the
repository's root `Dockerfile`. `searxng` is the agent's private web and image
search, built from `apps/searxng/Dockerfile` (upstream SearXNG, pinned by
digest, running as its user 977); only the agent reaches it, at `SEARXNG_URL`,
and it needs `SEARXNG_SECRET` to start (see [apps/searxng/README.md](../searxng/README.md)).
The image builds from a clean checkout - the admin panel is built in its own
stage and only its `dist` is copied in - and runs as the unprivileged user 1000.
It installs the system CA bundle (`ca-certificates`): the slim base image has
none, and the Codex CLI needs it for every HTTPS call, a login refresh
included.

It has no database of its own on Hera.
`DATABASE_URL` is a setting like the others: the shared Supabase project's
Session pooler URI with `?sslmode=no-verify` (see `supabase/README.md`), the
one database both websites build from.
So a hosted run publishes into the same `posts` and `affiliate_links` tables
sleekdrops.com and PeakOdds read, and its rebuild dispatch puts the article
live, the way a run on the operator's machine does.
Boot migrates and seeds that database as it does locally.
The agent is hosted in one environment, Hera's Test, and only Test holds that
`DATABASE_URL`: two workers on one database pick up the same queue and the
scheduler would scout twice.
Development never gets it - it builds and tests branches, and the agent's tests
refuse any database that is not on the machine running them.

The Session pooler allows 15 clients in total, shared with both websites' builds
and operator tools, and the agent can run 2 copies.
`databaseConnections` (4) x the most copies (2) must stay well under 15; Hera
passes it to each copy as `DEVTEAM_DB_POOL_MAX`, which sets the pool's maximum
size.
`DATABASE_POOL_MAX` overrides it without a code change, and the pool holds 4
connections when neither is set, as on a laptop.
A connection idle for 10 seconds is closed so it hands its pooler slot back, and
a query finding every connection busy waits up to 10 seconds for one before it
fails.

| Setting | Why |
| --- | --- |
| `DATABASE_URL` | required: the shared Supabase Session pooler URI |
| `DEVTEAM_ANALYTICS_HOST` | required: where telemetry goes |
| `DEVTEAM_ANALYTICS_SERVER_KEY` | required: the write-only server key every span and log line is exported with |
| `DEVTEAM_ANALYTICS_INGEST_KEY` | required: the environment's ingest key, for the admin panel only - never used to export |
| `DEVTEAM_FLAGS_HOST`, `DEVTEAM_FEEDBACK_IDENTITY_SECRET` | optional: the admin panel's feedback audience and the secret that signs the operator's identity; without them the feedback widget stays hidden |
| `GITHUB_TOKEN` | required: every publish sends its rebuild dispatch with it (`repo` scope, or Contents read and write on this repository) |
| `GITHUB_REPO`, `SITE_URL` | SleekDrops' publish target; app.yml gives them defaults |
| `PEAKODDS_GITHUB_REPO`, `PEAKODDS_SITE_URL` | PeakOdds' publish target; app.yml gives them defaults (`https://puntergang.com` for the site) |
| `SLEEKDROPS_DEV_SITE_URL`, `PEAKODDS_DEV_SITE_URL` | optional: each site's development address, linked from the admin Overview; app.yml gives them the `develop` Pages aliases |
| `SUPABASE_URL`, `SUPABASE_IMAGES_BUCKET` | the hero-image bucket and the admin sign-in project; app.yml gives them defaults |
| `SUPABASE_PUBLISHABLE_KEY` | required: the project's publishable key, for the admin's Google sign-in; without it the API answers 503 |
| `DATABASE_POOL_MAX` | optional: the most connections one copy opens, over `databaseConnections` (4) |
| `SUPABASE_SERVICE_ROLE_KEY` | optional: without it the image stage skips itself |
| `SEARXNG_URL` | the private `searxng` service's address; app.yml gives it `http://searxng:8080`, and without it every web and image search web access does not answer fails closed |
| `WEB_ACCESS_URL`, `WEB_ACCESS_TOKEN` | optional: the https address and the bearer token of an agent-web-access service, asked before SearXNG and used to read pages; without them SearXNG answers every search and pages are read directly |
| `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `CLAUDE_MODEL`, `CODEX_AUTH_JSON`, `OPENAI_API_KEY`, `CODEX_MODEL`, `GEMINI_API_KEY` | optional: engine credentials and default models; a credential saved in admin Settings wins over them, and admin Settings picks the engine and its sign-in |
| `CLAUDE_USAGE_HOLD_AT`, `CLAUDE_USAGE_FRESH_MINUTES` | optional: when the Claude subscription token's usage pauses Claude work (default 0.95 of a window) and how old a usage reading may be before it is checked again (default 5 minutes) |

Hera also sets `DEVTEAM_ENVIRONMENT` (Test's slug, `test`), `DEVTEAM_RELEASE_VERSION`
and `DEVTEAM_COMMIT_SHA` at run time, so app.yml never declares them.
Test follows `develop`, so a deploy there is usually a commit with no version:
`service.version` falls back to the commit's first 7 characters and
`devteam.commit_sha` carries the whole commit.

`DEVTEAM_ANALYTICS_SOURCEMAP_KEY` is never listed: it uploads the panel's
source maps when it is built, and the running agent never needs it.

`apps/agent/src/architecture.test.ts` holds the spec and the Dockerfile to
these rules (`[repo.hosting-spec]`).

Hosted log lines can reach Hera Analytics twice.
The agent exports them over OTLP as `hulaki-agent`, and Hera also forwards a
sample of the container's stdout to the logs ingest under the service name
`agent`.
The forwarded copies carry `commit_sha` but not `deployment.environment` or
`service.version`, so filter on `hulaki-agent` to read each line once; the
duplicates are expected, not a fault.

### The boot telemetry check

With telemetry on and `DEVTEAM_ENVIRONMENT` naming a hosted environment (set,
and not `local`), boot proves telemetry reaches Hera Analytics before the new
version goes live (`src/lib/telemetryCheck.ts`).
Once the admin API listens, the agent sends one `GET /api/platforms` to itself
with no sign-in and a fresh 32-hex `X-Devteam-Trace-Id` (any answer, the
sign-in refusal included, counts), flushes, and
waits for the ingest to answer 2xx to the trace export carrying that request's
span (recorded with the id as `session_id`); a refused export is sent again.
Until then `/api/health` answers 503 with `telemetry check pending`, so Hera
does not mark the version ready, and the worker, scout, scheduler and
distribution loops have not started.
On success it logs `telemetry check passed` with the `session_id` and starts
them.
If the ingest has not accepted within `TELEMETRY_CHECK_TIMEOUT_MS` (120s, inside
app.yml's `startupSeconds` of 300), it logs one `telemetry check failed` line
with the reason and the ingest's status, and exits 1, so the deploy fails
instead of going live without telemetry.
Locally, or with telemetry off, no check runs and health and boot are as above.

The check proves the ingest accepted the span, not that it can be read back:
that needs a query-capable analytics key, which the container does not get.
After a deploy, read the span back in that environment's analytics by its
`session_id` from the `telemetry check passed` line.

To build and run the image yourself, give it what Hera would:

```bash
docker build -t hulaki-agent .
docker run -p 8787:8787 -e DATABASE_URL=... \
  -e SUPABASE_URL=... -e SUPABASE_PUBLISHABLE_KEY=... \
  -e DEVTEAM_ANALYTICS_HOST=... -e DEVTEAM_ANALYTICS_SERVER_KEY=... -e DEVTEAM_ANALYTICS_INGEST_KEY=... \
  -e DEVTEAM_ENVIRONMENT=test -e DEVTEAM_COMMIT_SHA=$(git rev-parse HEAD) hulaki-agent
```

## Tests

```bash
pnpm --filter @hulaki/agent test
```

Most suites are pure logic and need nothing running.
The API suites are contract tests over the real Hono app:
`server.test.ts` points at an unreachable database on purpose (tracing, auth,
the upload guards and the overview's degraded answer all resolve without a
working query), while `usage.db.test.ts` and `overview.db.test.ts` need a live
one - SQL that reads fine in review still only fails on a server, and a
partially failing overview only exists there - and skip themselves when no
`DATABASE_URL` answers.
The boot suites are the slow ones - about a minute of wall clock, most of it
one deliberate 30s wait - and the only ones that start real processes:
`index.db.test.ts` spawns the agent entrypoint and the `pnpm migrate` CLI the
way the container does, and `db/boot.db.test.ts` puts a TCP proxy in front of
Postgres to make it arrive late.
The cases that only need an unreachable database run anywhere; the ones that
have to reach a real one - late-arriving database, booting on `PG*` with no
`DATABASE_URL`, a rejected connection - skip themselves when no `DATABASE_URL`
answers, and each gives its spawned agent a throwaway database of its own,
because that child boots the whole pipeline and would otherwise recover and
claim the rows other suites are asserting on.
`db/pool.noDatabaseUrl.test.ts` covers what an unset `DATABASE_URL` resolves to
without connecting at all, so it runs everywhere.
`lib/telemetry.db.test.ts` boots the admin API under the telemetry bootstrap
against a local OTLP receiver and checks what it exports; other suites record
spans in memory through `lib/telemetryTesting.ts` and never export anywhere.
The Claude usage suites (`llm/claudeUsage.test.ts`, `llm/claudeUsage.db.test.ts`,
`pipeline/claudeUsageHold.db.test.ts` and `api/claudeUsage.db.test.ts`) answer
every usage probe with a stand-in for fetch and never start a model. The db ones
each make a database of their own, because the made-up subscription token they
save would make every other suite's model check stand down.
Give it a live database with `pnpm db:up` (then
`DATABASE_URL=postgres://sleekdrops:sleekdrops@localhost:5544/sleekdrops_agent`);
CI runs it against a Postgres service container.
Only a Postgres on the machine running the tests is ever used: every db suite
reads the host `DATABASE_URL` (or `PGHOST`) names before it connects, and skips,
naming that host, when it is not a loopback address or a Unix socket
(`db/testProbe.ts`). A sandbox holding the shared database's URL never has test
databases created or test rows written on it.

## Typical day

1. Topics tab → **Find new trending topics**.
2. Tick the topics worth writing → **Approve → write articles**.
3. Watch the Pipeline board; drafts + SEO scores are inspectable per article.
4. When an article reaches *waiting approval*, review the draft → **Approve & publish**.
5. ~90 seconds later it's live on sleekdrops.com.

With *Automated articles per day* set and *Publish mode* on `auto`, all of that
runs by itself, and step 4 is only for an article the approver held.

## The admin portal's analytics values

The admin panel is built inside this image with no deploy values, so the agent
writes them into the panel's `index.html` each time it serves it, as
`window.__DEVTEAM_ENV__` (`src/api/panelHtml.ts`), with `Cache-Control: no-store`:

| Key | From |
|---|---|
| `DEVTEAM_ANALYTICS_INGEST_KEY` | `config.adminPortal.analyticsIngestKey`, the browser-shipped key |
| `DEVTEAM_ANALYTICS_HOST` | `config.telemetry.analyticsHost` |
| `DEVTEAM_RELEASE_VERSION` | `config.telemetry.releaseVersion` |
| `DEVTEAM_COMMIT_SHA` | `config.telemetry.commitSha` |
| `DEVTEAM_FLAGS_HOST` | `config.adminPortal.flagsHost` |
| `SUPABASE_URL` | `config.supabase.url`, for the Google sign-in |
| `SUPABASE_PUBLISHABLE_KEY` | `config.supabase.publishableKey`, the public key |

Each is a string, empty when unset, JSON-escaped so it cannot end the script it
sits in. The page never carries the server key, the feedback identity secret
or the service-role key. The panel reads the object only through
`apps/admin/src/runtime-env.ts`.

`POST /api/operator-signature` (behind the sign-in, no `X-Platform` needed)
takes `{ "operator_id": "<id>" }` and answers
`{ "operator_signature": { "operator_id", "signature" } }`: the lowercase hex
HMAC-SHA256 of the id keyed with `DEVTEAM_FEEDBACK_IDENTITY_SECRET`
(`src/lib/operatorSignature.ts`). The panel passes it to its analytics
`identify()` call. Without the secret the route answers 503, and the panel
identifies the operator without a signature.
