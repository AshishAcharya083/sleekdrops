# Working in this repository

One pnpm workspace for SleekDrops and PeakOdds. [README.md](README.md) explains how it fits together and where everything runs.

## The apps

- `apps/sleekdrops` - the public website, sleekdrops.com (Astro on Cloudflare Pages). Its handbook is [apps/sleekdrops/AGENTS.md](apps/sleekdrops/AGENTS.md), and its README holds the editorial rules.
- `apps/peakodds` - the PeakOdds website (Astro on Cloudflare Pages). See [apps/peakodds/README.md](apps/peakodds/README.md).
- `apps/agent` - the agent platform: the admin API, the pipeline worker and the scheduler that find topics, write articles and publish them. See [apps/agent/README.md](apps/agent/README.md).
- `apps/admin` - the admin panel. The agent serves it; it is never deployed on its own.
- `apps/searxng` - the agent's private SearXNG search service: a pinned upstream image and its settings, no package. See [apps/searxng/README.md](apps/searxng/README.md).

## Branches and releases

- Branch from `develop` and open your pull request into `develop`.
- Releases reach `main` only through `.github/workflows/promote-release.yml` (`[ci.release-promotion]`); never merge `develop` into `main` by hand.
  When Hera marks a release Released it publishes a GitHub Release for the release's `vX.Y.Z` tag, and the workflow moves `main` to that tag's commit: a fast-forward when it can, else a merge commit `Promote vX.Y.Z to main` from github-actions[bot].
  It promotes only a tag whose commit is on `develop`, never force-pushes, and changes nothing when `main` already holds the release, so a release marked Released late never moves `main` backwards.
  A merge conflict fails the run, listing the files, and nothing deploys.
  It then starts `deploy-production.yml` and `deploy-peakodds.yml` on `main` with the tag as `release_version`, so each reports exactly that release; a push made with the workflow token starts no push-triggered workflow, so a new production Pages deploy has to be added to that dispatch step.
  To promote a tag by hand, run "Promote a release to main" from `develop` with the tag.
  `main` must let GitHub Actions (github-actions[bot]) push to it: if `main` is protected, a repository admin adds it to the bypass list of `main`'s rule under Settings > Branches (or Settings > Rules > Rulesets) before the first release goes through.
  The workflow token may not push workflow files that no branch already holds, so promoting a release older than a workflow change on `develop` can fail the run, naming the files; promote a newer release whose workflow files match `develop`'s, or push the tag's commit to `main` with a token that has the workflows permission.
- The production sites deploy from `main`; `develop` only updates their preview copies.
- Hera's Test environment follows `develop`: every merge into `develop` deploys the hosted agent, and it runs against the shared database.
  A migration therefore reaches production data on merge - write it to be safe for the live tables.

## One agent, one admin portal

The only agent, and the only admin portal, is the one hosted on Hera Cloud's Test environment: `.devteam/app.yml`, built from the root `Dockerfile`.
Never add another admin deployment - no Pages project, no second hosted service, no workflow that builds the panel to ship it.
`[repo.one-admin-portal]` in `apps/agent/src/architecture.test.ts` catches the common forms: a pnpm build of `@hulaki/admin` outside the pull request checks, and a Pages upload of `apps/admin`.
The agent only answers cross-origin calls from pages on this machine, so a copy of the panel served anywhere else cannot drive it.
The old sleekdrops-admin.pages.dev addresses only redirect to the portal.

## The shared database

Both sites build from one Supabase database, and the agent publishes into it.
Its `DATABASE_URL` belongs only to Hera's Test environment and the operator's own machine.
Never give it to Hera's Development environment, a sandbox, a preview or a test.
The agent's tests refuse any Postgres that is not on the machine running them, and skip saying which host they refused.
Starting the app has no such guard: `./up.sh`, `pnpm agent`, `pnpm dev:agent`, `pnpm db:migrate` and the Docker image use whatever `DATABASE_URL` is exported, and an exported one beats `apps/agent/.env`.
Run them only with a `DATABASE_URL` on this machine, such as `postgres://sleekdrops:sleekdrops@localhost:5544/sleekdrops_agent` after `pnpm db:up`.

## Before you open a pull request

Run what `.github/workflows/pr-checks.yml` and `pr-checks-peakodds.yml` run:

```bash
pnpm install --frozen-lockfile
pnpm --filter @hulaki/sleekdrops check
pnpm --filter @hulaki/sleekdrops build   # reads published posts with SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY
pnpm --filter @hulaki/sleekdrops test
pnpm --filter @hulaki/agent check
pnpm db:up                               # a throwaway Postgres on this machine, port 5544
DATABASE_URL=postgres://sleekdrops:sleekdrops@localhost:5544/sleekdrops_agent pnpm --filter @hulaki/agent test
pnpm --filter @hulaki/admin build
pnpm --filter @hulaki/admin test
pnpm --filter @hulaki/peakodds check
pnpm --filter @hulaki/peakodds test
```

## Secrets

Secrets never go in the repository.
Engine keys and tokens live in Hera's Test environment config, or are pasted into the admin panel's Settings.
GitHub holds the deploy secrets. Keep every `.env` file out of git.
