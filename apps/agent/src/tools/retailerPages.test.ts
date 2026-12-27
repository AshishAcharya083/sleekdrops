import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOUR_MS } from '../lib/timeUnits.js';
import { resolvesPublicly, resolving } from './publicAddressFake.js';
import {
  createRetailerPageReader,
  RetailerPaceError,
  type RetailerPageDeps,
  RobotsUnreachableError,
} from './retailerPages.js';
import type { RobotsFile } from './robots.js';

const KOGAN = { id: 'kogan' };
const PAGE = 'https://www.kogan.com/au/buy/fixture-vacuum';

const PRODUCT_HTML = `<html><head><title>Fixture vacuum</title>
<script type="application/ld+json">{"@type":"Product","offers":{"price":"249.00","priceCurrency":"AUD","availability":"InStock"}}</script>
</head><body><h1>Fixture vacuum</h1><p>Now $249.00</p></body></html>`;

/** A reader over fakes: robots.txt as given, every page answered by `respond`, and every read paced through `claims`. */
function reader(
  opts: { robots?: () => RobotsFile; respond?: () => Response; claims?: number[]; now?: () => number } = {},
  extra: Partial<RetailerPageDeps> = {},
) {
  const log = { robotsReads: 0, pageReads: 0, claims: 0, slept: [] as number[] };
  const claims = [...(opts.claims ?? [])];
  const deps: RetailerPageDeps = {
    resolve: resolvesPublicly,
    fetch: (async () => {
      log.pageReads += 1;
      return (opts.respond ?? (() => new Response(PRODUCT_HTML, { headers: { 'content-type': 'text/html' } })))();
    }) as typeof fetch,
    readRobots: async () => {
      log.robotsReads += 1;
      return (opts.robots ?? (() => ({ kind: 'allow_all' }) as RobotsFile))();
    },
    claimRead: async () => {
      log.claims += 1;
      return claims.shift() ?? 0;
    },
    sleep: async (ms) => {
      log.slept.push(ms);
    },
    now: opts.now ?? (() => Date.parse('2026-12-27T01:00:00Z')),
    ...extra,
  };
  return { pages: createRetailerPageReader(deps), log };
}

test("a page the retailer's robots.txt allows is read, with its offer, once robots.txt and the page each take a paced read", async () => {
  const { pages, log } = reader();
  const read = await pages.read(KOGAN, PAGE);
  assert.equal(read.kind, 'read');
  assert.equal(read.kind === 'read' && read.page.url, PAGE);
  assert.deepEqual(read.kind === 'read' && read.page.offers, [
    { priceCents: 24_900, currency: 'AUD', inStock: true, priceValidUntil: null, statedWasCents: null },
  ]);
  assert.equal(read.kind === 'read' && read.page.readAt, '2026-12-27T01:00:00.000Z');
  assert.deepEqual(log, { robotsReads: 1, pageReads: 1, claims: 2, slept: [] });
});

test("a retailer's robots.txt is kept for hours, so the next page costs one paced read", async () => {
  let now = Date.parse('2026-12-27T01:00:00Z');
  const { pages, log } = reader({ now: () => now });
  await pages.read(KOGAN, PAGE);
  await pages.read(KOGAN, `${PAGE}-2`);
  assert.equal(log.robotsReads, 1);
  now += 7 * HOUR_MS;
  await pages.read(KOGAN, `${PAGE}-3`);
  assert.equal(log.robotsReads, 2);
  assert.equal(log.claims, 2 + 1 + 2);
});

test('a page robots.txt disallows is refused without being fetched', async () => {
  const { pages, log } = reader({ robots: () => ({ kind: 'rules', text: 'User-agent: *\nDisallow: /au/buy/' }) });
  assert.deepEqual(await pages.read(KOGAN, PAGE), { kind: 'refused', why: 'robots' });
  assert.equal(log.pageReads, 0);
});

test('a robots.txt that could not be read fails the read for now, and is asked for again next time', async () => {
  const { pages, log } = reader({ robots: () => ({ kind: 'unreachable', why: 'HTTP 503' }) });
  const read = await pages.read(KOGAN, PAGE);
  assert.equal(read.kind, 'failed');
  assert.ok(read.kind === 'failed' && read.error instanceof RobotsUnreachableError);
  await pages.read(KOGAN, PAGE);
  assert.equal(log.robotsReads, 2);
  assert.equal(log.pageReads, 0);
});

test('a read waits its turn at the retailer, and gives up for now after too many turns', async () => {
  const waiting = reader({ claims: [4_000, 0, 2_500, 0] });
  assert.equal((await waiting.pages.read(KOGAN, PAGE)).kind, 'read');
  assert.deepEqual(waiting.log.slept, [4_000, 2_500]);

  const busy = reader({ claims: Array.from({ length: 100 }, () => 1_000) });
  const read = await busy.pages.read(KOGAN, PAGE);
  assert.ok(read.kind === 'failed' && read.error instanceof RetailerPaceError);
  assert.equal(busy.log.pageReads, 0);
});

test('a missing page is gone, a refusing status or a private address is refused, and anything else fails', async () => {
  const status = (code: number) => reader({ respond: () => new Response('', { status: code }) }).pages.read(KOGAN, PAGE);
  assert.deepEqual(await status(404), { kind: 'gone', status: 404 });
  assert.deepEqual(await status(410), { kind: 'gone', status: 410 });
  for (const code of [401, 403, 451]) assert.deepEqual(await status(code), { kind: 'refused', why: 'status' }, `${code}`);
  assert.equal((await status(503)).kind, 'failed');

  const internal = reader({}, { resolve: resolving({ 'www.kogan.com': ['192.168.1.20'] }) });
  assert.deepEqual(await internal.pages.read(KOGAN, PAGE), { kind: 'refused', why: 'address' });
});

/** A reader whose site redirects `PAGE` to `to` with `status`, recording every address fetched. */
function redirecting(to: string, status = 301, robots?: () => RobotsFile) {
  const fetched: string[] = [];
  const { pages, log } = reader(robots ? { robots } : {}, {
    fetch: (async (input: string) => {
      fetched.push(input);
      return input === PAGE
        ? new Response(null, { status, headers: { location: to } })
        : new Response(PRODUCT_HTML, { headers: { 'content-type': 'text/html' } });
    }) as typeof fetch,
  });
  return { pages, log, fetched };
}

test('a redirect to the same product page is followed, as its own paced read', async () => {
  const { pages, log, fetched } = redirecting(`${PAGE}/?colour=red`);
  const read = await pages.read(KOGAN, PAGE);
  assert.equal(read.kind === 'read' && read.page.url, `${PAGE}/?colour=red`);
  assert.deepEqual(fetched, [PAGE, `${PAGE}/?colour=red`]);
  assert.equal(log.claims, 3);
});

test('a page that redirects to another product is gone, and the other page is never read', async () => {
  const { pages, fetched } = redirecting('https://www.kogan.com/au/buy/fixture-vacuum-2', 302);
  assert.deepEqual(await pages.read(KOGAN, PAGE), { kind: 'gone', status: 302 });
  assert.deepEqual(fetched, [PAGE]);
});

test("a redirect to an address the retailer's robots.txt disallows is refused without being read", async () => {
  const robots = (): RobotsFile => ({ kind: 'rules', text: 'User-agent: *\nDisallow: /*?' });
  const { pages, fetched } = redirecting(`${PAGE}?ref=deals`, 301, robots);
  assert.deepEqual(await pages.read(KOGAN, PAGE), { kind: 'refused', why: 'robots' });
  assert.deepEqual(fetched, [PAGE]);
});
