# SearXNG search service

The agent's private web and image search, hosted on Hera Cloud as the `searxng` service in `.devteam/app.yml`.
It is upstream SearXNG, unmodified, pinned by digest in `Dockerfile`, with `settings.yml` turning on JSON output, turning off the public-instance limiter and keeping only Google, Bing, DuckDuckGo and Brave for web results, Google Images, Bing Images, DuckDuckGo Images and Brave Images for images, and the free photo libraries Unsplash and Pexels, each through its own search.

Only the agent calls it, through `apps/agent/src/tools/webSearch.ts`, at the address in the agent's `SEARXNG_URL`.
Its health path, `/healthz`, answers without calling any search engine.

## Configuration

- `SEARXNG_SECRET` - SearXNG's secret key, a random value such as `openssl rand -hex 32`.
  It is read at run time and never written into `settings.yml` or the image; SearXNG refuses to start without it.

## Running it locally

```sh
docker build -t sleekdrops-searxng apps/searxng
docker run --rm -p 8888:8080 -e SEARXNG_SECRET="$(openssl rand -hex 32)" sleekdrops-searxng
```

Then set `SEARXNG_URL=http://localhost:8888` in `apps/agent/.env`.

## Updating SearXNG

Pick a newer `searxng/searxng` tag, replace the tag and its index digest in the `FROM` line, and check that a JSON search still answers: `curl 'http://localhost:8888/search?q=test&format=json'`.
