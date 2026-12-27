// What may be fetched for a model. Every address here is one a web page, a
// search result or a model's reply could name, and each refused one is a way
// into the agent's own network or its host's metadata service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createRawServer, type AddressInfo } from 'node:net';
import { captureConsole } from '../lib/captureConsole.js';
import { SECOND_MS } from '../lib/timeUnits.js';
import {
  checkPublicAddress,
  fetchPublic,
  hasPublicHost,
  MAX_REDIRECT_HOPS,
  NOT_PUBLIC_ADDRESS_ERROR,
  NotPublicAddressError,
  requestAt,
} from './publicAddress.js';
import { PUBLIC_TEST_ADDRESS, resolvesPublicly, resolving } from './publicAddressFake.js';

/** Runs `check` with the refusals' warn lines kept out of the test output, and returns them. */
async function quietly(check: () => Promise<void>): Promise<string[]> {
  const output = captureConsole(['log', 'warn']);
  try {
    await check();
  } finally {
    output.restore();
  }
  return output.lines;
}

const refusalOf = (url: string, resolve = resolvesPublicly) =>
  checkPublicAddress(new URL(url), { resolve }).then(
    () => null,
    (err: unknown) => (err instanceof NotPublicAddressError ? err.reason : err),
  );

test('every address outside the public internet is refused, however the URL writes it', async () => {
  const internal = [
    'http://0.0.0.0/',
    'http://10.1.2.3/',
    'http://100.64.0.1/',
    'http://100.127.255.254/',
    'http://127.0.0.1:8080/',
    'http://127.255.255.254/',
    'http://169.254.169.254/latest/meta-data/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.0.0.8/',
    'http://192.168.1.1/',
    'http://198.18.0.1/',
    'http://198.19.255.255/',
    'http://224.0.0.1/',
    'http://240.0.0.1/',
    'http://255.255.255.255/',
    // The same addresses as the URL parser also reads them: hex, octal, a single integer, shortened.
    'http://0x7f.1/',
    'http://0177.0.0.1/',
    'http://2130706433/',
    'http://0xa9fea9fe/',
    'http://127.1/',
    'http://[::]/',
    'http://[::1]/',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'http://[febf::1]/',
    'http://[ff02::1]/',
    // IPv4 addresses inside IPv6 ones: mapped, compatible, NAT64 and 6to4.
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[::ffff:10.0.0.1]/',
    'http://[::127.0.0.1]/',
    'http://[64:ff9b::c0a8:101]/',
    'http://[2002:a00:1::]/',
  ];
  await quietly(async () => {
    for (const url of internal) assert.equal(await refusalOf(url), 'refused address range', url);
  });
});

test('names that only mean something inside a network are refused before they are looked up', async () => {
  const names = [
    'http://localhost/',
    'http://LOCALHOST:3000/',
    'http://localhost./',
    'http://admin.localhost/',
    'http://printer.local/',
    'http://metadata.google.internal/',
    'http://router.home.arpa/',
    'http://nas.lan/',
    'http://searxng:8080/',
    'http://agent/',
  ];
  const resolve = resolving();
  await quietly(async () => {
    for (const url of names) assert.equal(await refusalOf(url, resolve), 'refused name', url);
  });
  assert.deepEqual(resolve.asked, []);
});

test('public addresses and ordinary public names pass, and the connection goes to the address that was checked', async () => {
  for (const [url, address] of [
    ['https://8.8.8.8/', '8.8.8.8'],
    ['https://1.1.1.1./', '1.1.1.1'],
    ['https://172.32.0.1/', '172.32.0.1'],
    ['https://[2606:4700:4700::1111]/', '2606:4700:4700::1111'],
    ['https://[::ffff:8.8.8.8]/', '::ffff:808:808'],
    ['https://www.sony.com.au/headphones', PUBLIC_TEST_ADDRESS],
    ['http://shop.example:8080/x', PUBLIC_TEST_ADDRESS],
  ]) {
    assert.equal((await checkPublicAddress(new URL(url), { resolve: resolvesPublicly })).address, address, url);
  }
  assert.equal(hasPublicHost(new URL('https://cdn.acme.example/cooler.jpg')), true);
});

test('a public name that resolves to any internal address, or to nothing, is refused', async () => {
  const resolve = resolving({
    'loopback.example': ['127.0.0.1'],
    'metadata.example': [PUBLIC_TEST_ADDRESS, '169.254.169.254'],
    'mapped.example': ['::ffff:127.0.0.1'],
    'nowhere.example': [],
  });
  await quietly(async () => {
    assert.equal(await refusalOf('https://loopback.example/', resolve), 'refused address range');
    assert.equal(await refusalOf('https://metadata.example/', resolve), 'refused address range');
    assert.equal(await refusalOf('https://mapped.example/', resolve), 'refused address range');
    assert.equal(await refusalOf('https://nowhere.example/', resolve), 'unresolvable');
    assert.equal(await refusalOf('https://broken.example/', async () => Promise.reject(new Error('ENOTFOUND'))), 'unresolvable');
  });
});

test('a refusal says the address is not a public web page, and logs the host and why', async () => {
  let refusal: unknown;
  const lines = await quietly(async () => {
    refusal = await checkPublicAddress(new URL('http://169.254.169.254/latest/meta-data/')).catch((err: unknown) => err);
  });
  assert.ok(refusal instanceof NotPublicAddressError);
  assert.equal(refusal.message, `169.254.169.254 ${NOT_PUBLIC_ADDRESS_ERROR} (refused address range), so it was not read`);
  assert.equal(lines.length, 1);
  assert.deepEqual(
    (({ level, host, reason }) => ({ level, host, reason }))(JSON.parse(lines[0])),
    { level: 'warn', host: '169.254.169.254', reason: 'refused address range' },
  );
});

/** A site whose pages redirect as `redirects` says, and answer with their own address otherwise. */
function redirecting(redirects: Record<string, string>) {
  const asked: string[] = [];
  const site: typeof fetch = async (input) => {
    const url = String(input);
    asked.push(url);
    const location = redirects[url];
    return location ? new Response(null, { status: 302, headers: { Location: location } }) : new Response(url);
  };
  return { site, asked };
}

test('redirects are followed one hop at a time, each checked before it is asked for', async () => {
  const { site, asked } = redirecting({
    'https://a.example/': '/b',
    'https://a.example/b': 'https://c.example/page',
  });
  const resolve = resolving();

  const { response, url } = await fetchPublic(new URL('https://a.example/'), {}, { fetch: site, resolve });

  assert.equal(url.toString(), 'https://c.example/page');
  assert.equal(await response.text(), 'https://c.example/page');
  assert.deepEqual(asked, ['https://a.example/', 'https://a.example/b', 'https://c.example/page']);
  assert.deepEqual(resolve.asked, ['a.example', 'a.example', 'c.example']);
});

test('a redirect to a refused address or a name that resolves inside is never asked for', async () => {
  for (const [target, host] of [
    ['http://127.0.0.1/admin', '127.0.0.1'],
    ['http://searxng:8080/', 'searxng'],
    ['https://inside.example/', 'inside.example'],
    ['file:///etc/passwd', 'a.example'],
  ]) {
    const { site, asked } = redirecting({ 'https://a.example/': target });
    const resolve = resolving({ 'inside.example': ['10.0.0.2'] });
    await quietly(async () => {
      await assert.rejects(fetchPublic(new URL('https://a.example/'), {}, { fetch: site, resolve }), {
        message: `${host} ${NOT_PUBLIC_ADDRESS_ERROR} (redirect to a refused address), so it was not read`,
      });
    });
    assert.deepEqual(asked, ['https://a.example/'], target);
  }
});

test(`no more than ${MAX_REDIRECT_HOPS} redirects are followed`, async () => {
  const chain = Object.fromEntries(
    Array.from({ length: MAX_REDIRECT_HOPS + 1 }, (_, hop) => [`https://a.example/${hop}`, `https://a.example/${hop + 1}`]),
  );
  const { site, asked } = redirecting(chain);

  await assert.rejects(fetchPublic(new URL('https://a.example/0'), {}, { fetch: site, resolve: resolvesPublicly }), {
    message: `a.example redirected more than ${MAX_REDIRECT_HOPS} times`,
  });
  assert.equal(asked.length, MAX_REDIRECT_HOPS + 1);

  const { site: shorter } = redirecting(Object.fromEntries(Object.entries(chain).slice(0, MAX_REDIRECT_HOPS)));
  const { url } = await fetchPublic(new URL('https://a.example/0'), {}, { fetch: shorter, resolve: resolvesPublicly });
  assert.equal(url.toString(), `https://a.example/${MAX_REDIRECT_HOPS}`);
});

test('a request goes to the address it was given, under the name of the page it asks for', async () => {
  const seen: Array<string | undefined> = [];
  const server = createServer((req, res) => {
    seen.push(req.headers.host);
    res.end(`agent: ${req.headers['user-agent']}`);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  try {
    // No resolver knows this name: only the address given can have answered.
    const response = await requestAt(new URL(`http://shop.example:${port}/x`), { address: '127.0.0.1', family: 4 }, {
      headers: { 'User-Agent': 'SleekDropsBot' },
    });
    assert.equal(await response.text(), 'agent: SleekDropsBot');
  } finally {
    server.close();
  }
  assert.deepEqual(seen, [`shop.example:${port}`]);
});

// The timeout turns the old hang, a read that never settled, into a failure.
test('a reply a Response cannot hold, such as HTTP 700 or 999, fails the read instead of the process', { timeout: 5 * SECOND_MS }, async () => {
  for (const statusLine of ['HTTP/1.1 700 Odd', 'HTTP/1.1 999 Odd']) {
    const server = createRawServer((socket) => {
      socket.on('error', () => {});
      socket.end(`${statusLine}\r\nContent-Length: 13\r\n\r\nInternal data`);
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    server.unref();
    const { port } = server.address() as AddressInfo;
    try {
      await assert.rejects(requestAt(new URL(`http://shop.example:${port}/`), { address: '127.0.0.1', family: 4 }), {
        message: `shop.example answered with a response that cannot be read (HTTP ${statusLine.split(' ')[1]})`,
      });
    } finally {
      server.close();
    }
  }
});
