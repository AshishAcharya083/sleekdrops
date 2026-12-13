# Working in this repository

One pnpm workspace for SleekDrops and PeakOdds. [README.md](README.md) explains how it fits together and where everything runs.

## The apps

- `apps/sleekdrops` - the public website, sleekdrops.com (Astro on Cloudflare Pages). Its handbook is [apps/sleekdrops/AGENTS.md](apps/sleekdrops/AGENTS.md), and its README holds the editorial rules.
- `apps/peakodds` - the PeakOdds website (Astro on Cloudflare Pages). See [apps/peakodds/README.md](apps/peakodds/README.md).
- `apps/agent` - the agent platform: the admin API, the pipeline worker and the scheduler that find topics, write articles and publish them. See [apps/agent/README.md](apps/agent/README.md).
- `apps/admin` - the admin panel. The agent serves it; it is never deployed on its own.

## Branches and releases

- Branch from `develop` and open your pull request into `develop`.
- Releases go from `develop` to `main` by merge commit.
- The production sites deploy from `main`; `develop` only updates their preview copies.

## One agent, one admin portal

The only agent, and the only admin portal, is the one hosted on Hera Cloud's Test environment: `.devteam/app.yml`, built from the root `Dockerfile`.
Never add another admin deployment - no Pages project, no second hosted service, no workflow that builds the panel to ship it.
`[repo.one-admin-portal]` in `apps/agent/src/architecture.test.ts` fails the checks if you do.
The old sleekdrops-admin.pages.dev addresses only redirect to the portal.

## The shared database

Both sites build from one Supabase database, and the agent publishes into it.
Its `DATABASE_URL` belongs only to Hera's Test environment and the operator's own machine.
Never give it to Hera's Development environment, a sandbox, a preview or a test.
The agent's tests refuse any Postgres that is not on the machine running them, and skip saying which host they refused.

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
