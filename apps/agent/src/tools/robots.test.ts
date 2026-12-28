import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotPublicAddressError } from './publicAddress.js';
import { resolvesPublicly, resolving } from './publicAddressFake.js';
import { readRobotsFile, type RobotsFile, robotsAllows } from './robots.js';

const rules = (text: string): RobotsFile => ({ kind: 'rules', text });

test('a page is allowed unless the group that applies to the bot disallows it', () => {
  const robots = rules(['User-agent: *', 'Disallow: /checkout', 'Disallow: /search?', ''].join('\n'));
  assert.equal(robotsAllows(robots, '/products/fixture-vacuum'), true);
  assert.equal(robotsAllows(robots, '/checkout/cart'), false);
  assert.equal(robotsAllows(robots, '/search?q=tv'), false);
  assert.equal(robotsAllows(robots, '/search'), true);
});

test("a group naming the bot replaces the group for every robot, whatever the name's case", () => {
  const robots = rules(['User-agent: *', 'Disallow: /', '', 'User-agent: sleekdropsbot', 'Disallow: /account'].join('\n'));
  assert.equal(robotsAllows(robots, '/products/fixture-vacuum'), true);
  assert.equal(robotsAllows(robots, '/account/orders'), false);
  assert.equal(robotsAllows(robots, '/products/fixture-vacuum', 'OtherBot'), false);
});

test('the longest matching rule wins, an allow wins a tie, and * and $ match as robots.txt means them', () => {
  const robots = rules(
    [
      'User-agent: *',
      'Disallow: /products/',
      'Allow: /products/*-deal',
      'Disallow: /*.pdf$',
      'Allow: /p/x',
      'Disallow: /p/x',
      'Disallow:',
    ].join('\n'),
  );
  assert.equal(robotsAllows(robots, '/products/fixture'), false);
  assert.equal(robotsAllows(robots, '/products/fixture-deal'), true);
  assert.equal(robotsAllows(robots, '/manual.pdf'), false);
  assert.equal(robotsAllows(robots, '/manual.pdf?download=1'), true);
  assert.equal(robotsAllows(robots, '/p/x'), true);
});

test('agents listed together share their rules, and comments are ignored', () => {
  const robots = rules(['User-agent: OtherBot', 'User-agent: SleekDropsBot # us', 'Disallow: /private # keep out'].join('\n'));
  assert.equal(robotsAllows(robots, '/private/page'), false);
  assert.equal(robotsAllows(robots, '/public/page'), true);
});

test('a missing robots.txt allows every page, and one that could not be read allows none', () => {
  assert.equal(robotsAllows({ kind: 'allow_all' }, '/anything'), true);
  assert.equal(robotsAllows({ kind: 'unreachable', why: 'HTTP 503' }, '/anything'), false);
});

const respondingWith = (response: () => Response) => {
  const asked: string[] = [];
  const fetchFake = (async (input: string | URL | Request) => {
    asked.push(String(input instanceof Request ? input.url : input));
    return response();
  }) as typeof fetch;
  return { fetch: fetchFake, asked };
};

test("a site's robots.txt is read from its root, and its status decides what a missing or failing one means", async () => {
  const page = new URL('https://www.kogan.com/au/buy/fixture/?colour=red');
  const served = respondingWith(() => new Response('User-agent: *\nDisallow: /cart'));
  assert.deepEqual(await readRobotsFile(page, { resolve: resolvesPublicly, fetch: served.fetch }), {
    kind: 'rules',
    text: 'User-agent: *\nDisallow: /cart',
  });
  assert.deepEqual(served.asked, ['https://www.kogan.com/robots.txt']);

  const read = (status: number) =>
    readRobotsFile(page, { resolve: resolvesPublicly, fetch: respondingWith(() => new Response('', { status })).fetch });
  assert.deepEqual(await read(404), { kind: 'allow_all' });
  assert.deepEqual(await read(403), { kind: 'allow_all' });
  assert.deepEqual(await read(429), { kind: 'unreachable', why: 'HTTP 429' });
  assert.deepEqual(await read(503), { kind: 'unreachable', why: 'HTTP 503' });
});

test('a robots.txt that cannot be fetched is unreachable, and one on a private address is refused', async () => {
  const page = new URL('https://www.myer.com.au/p/fixture');
  const failing = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  assert.deepEqual(await readRobotsFile(page, { resolve: resolvesPublicly, fetch: failing }), {
    kind: 'unreachable',
    why: 'TypeError',
  });
  await assert.rejects(
    readRobotsFile(page, { resolve: resolving({ 'www.myer.com.au': ['10.0.0.8'] }), fetch: failing }),
    NotPublicAddressError,
  );
});
