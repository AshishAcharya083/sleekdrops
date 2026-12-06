# SleekDrops agent platform, for any container host.
# One container: admin API + worker + scheduler + the built admin panel,
# run with tsx exactly like ./up.sh does locally (migrations live in src/).
# Give it the same environment as apps/agent/.env: DATABASE_URL (the Supabase
# Session pooler URI), SUPABASE_SERVICE_ROLE_KEY, and the engine keys.
#
# The admin panel is copied in PREBUILT — run this first:
#   pnpm --filter @hulaki/admin build
# (building it in-image needs esbuild, whose Go runtime crashes under the
# QEMU amd64 emulation used for cross-builds from Apple Silicon).
FROM node:22-slim

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.17.0 --activate

# Workspace manifests first so dependency layers cache across code changes.
# admin/sleekdrops ship only their manifests — the lockfile needs them to resolve.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/agent/package.json apps/agent/
COPY apps/admin/package.json apps/admin/
COPY apps/sleekdrops/package.json apps/sleekdrops/
# pnpm hashes every patch registered in pnpm-workspace.yaml before it resolves
# anything, so the file has to be here even though the agent's filtered graph
# does not contain the patched package. See patches/README.md.
COPY patches patches/
RUN pnpm install --frozen-lockfile --filter @hulaki/agent...

COPY apps/agent apps/agent
COPY apps/admin/dist apps/admin/dist

# The release this image is, stamped on every span and log line it exports to
# Hera Analytics (see apps/agent/README.md). Pass them with
#   docker build --build-arg DEVTEAM_RELEASE_VERSION=$(git describe --tags) \
#     --build-arg DEVTEAM_COMMIT_SHA=$(git rev-parse HEAD) --build-arg DEVTEAM_ENVIRONMENT=dev .
# DEVTEAM_ANALYTICS_HOST and DEVTEAM_ANALYTICS_INGEST_KEY are deliberately not
# here: the key is a credential, so both are given when the container runs.
ARG DEVTEAM_RELEASE_VERSION=
ARG DEVTEAM_COMMIT_SHA=
ARG DEVTEAM_ENVIRONMENT=
ENV DEVTEAM_RELEASE_VERSION=$DEVTEAM_RELEASE_VERSION \
    DEVTEAM_COMMIT_SHA=$DEVTEAM_COMMIT_SHA \
    DEVTEAM_ENVIRONMENT=$DEVTEAM_ENVIRONMENT

ENV NODE_ENV=production
EXPOSE 8787
# node itself is PID 1, not pnpm: a container runtime sends SIGTERM to PID 1
# only, and pnpm answers it by exiting without passing it on, which kills the
# agent before its shutdown handler can hand its claims back to the queue.
# The telemetry bootstrap is imported before src/index.ts so http and pg are
# instrumented before the app loads them.
WORKDIR /app/apps/agent
CMD ["node", "--import", "tsx", "--import", "./src/lib/telemetryBootstrap.ts", "src/index.ts"]
