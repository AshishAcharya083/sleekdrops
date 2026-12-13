# SleekDrops agent platform, hosted on Hera Cloud as the `agent` service of
# .devteam/app.yml. One container: admin API + worker + scheduler + the admin
# panel, run with tsx exactly like ./up.sh does locally (migrations live in src/).
#
# It builds from a clean checkout: the admin panel is built in its own stage
# and only its dist is copied into the image. Nothing about a release or an
# environment is baked in - Hera sets DEVTEAM_RELEASE_VERSION,
# DEVTEAM_COMMIT_SHA and DEVTEAM_ENVIRONMENT when the container runs, with
# DATABASE_URL and the settings app.yml lists. See apps/agent/README.md.

FROM node:22-slim AS workspace
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.17.0 --activate
# Workspace manifests first so dependency layers cache across code changes.
# sleekdrops ships only its manifest - the lockfile needs it to resolve.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/agent/package.json apps/agent/
COPY apps/admin/package.json apps/admin/
COPY apps/sleekdrops/package.json apps/sleekdrops/
# pnpm hashes every patch registered in pnpm-workspace.yaml before it resolves
# anything, so the file has to be here even though neither filtered graph
# contains the patched package. See patches/README.md.
COPY patches patches/

FROM workspace AS admin
RUN pnpm install --frozen-lockfile --filter @hulaki/admin...
COPY apps/admin apps/admin
RUN pnpm --filter @hulaki/admin build
# The build writes hidden source maps for the upload to Hera Analytics
# (.github/workflows/upload-admin-sourcemaps.yml); the portal never serves them.
RUN find apps/admin/dist -name '*.map' -type f -delete

FROM workspace AS runtime
# The slim image has no CA certificates. Node and the Claude SDK carry their
# own, but the Codex CLI reads the system's, and without them every Codex run
# fails its TLS handshake.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN pnpm install --frozen-lockfile --filter @hulaki/agent...
COPY apps/agent apps/agent
COPY --from=admin /app/apps/admin/dist apps/admin/dist

ENV NODE_ENV=production
EXPOSE 8787
# The node image's own unprivileged user; Hera Cloud refuses an image that runs as root.
USER 1000
# node itself is PID 1, not pnpm: a container runtime sends SIGTERM to PID 1
# only, and pnpm answers it by exiting without passing it on, which kills the
# agent before its shutdown handler can hand its claims back to the queue.
# The telemetry bootstrap is imported before src/index.ts so http and pg are
# instrumented before the app loads them.
WORKDIR /app/apps/agent
CMD ["node", "--import", "tsx", "--import", "./src/lib/telemetryBootstrap.ts", "src/index.ts"]
