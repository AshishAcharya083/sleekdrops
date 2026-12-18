# The agent's private web search: the `searxng` service of .devteam/app.yml,
# reached only by the agent (tools/webSearch.ts in apps/agent). Upstream
# SearXNG, unmodified, with this folder's settings.yml.
#
# The secret key comes from SEARXNG_SECRET at run time and is never written
# into settings.yml or the image; SearXNG refuses to start without it.
# Pinned by digest: a new upstream build is a deliberate change here.
FROM docker.io/searxng/searxng:2026.12.12-24d2ed53d@sha256:2c7656ab9a5f6d50783c9345174d126c070de859ac784045b603b90db7effcd0

ENV SEARXNG_SETTINGS_PATH=/etc/searxng/settings.yml
COPY --chown=977:977 settings.yml /etc/searxng/settings.yml

# The image's own unprivileged searxng user; Hera Cloud refuses an image that runs as root.
USER 977:977
EXPOSE 8080
