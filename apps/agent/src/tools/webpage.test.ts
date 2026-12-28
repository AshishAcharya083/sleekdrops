// The page reader — the half of fact checking that opens the source. Text
// extraction is where this can quietly go wrong: a page whose script tags
// survive fills the prompt with JSON nobody asked for, and a page whose
// headings fuse into the body reads as one sentence to the model.
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { captureConsole } from '../lib/captureConsole.js';
import { SECOND_MS } from '../lib/timeUnits.js';
import { createWebAccess } from './webAccess.js';
import { NOT_PUBLIC_ADDRESS_ERROR, NotPublicAddressError } from './publicAddress.js';
import { resolvesPublicly, resolving } from './publicAddressFake.js';
import { failed, fakeWebAccess, unreachable, type WebAccessReply } from './webAccessFake.js';
import { fetchPageText, htmlToText, productReader } from './webpage.js';

const READ_AT = '2026-12-26T00:05:00.000Z';

function pageDeps(reply: WebAccessReply, secondsPerRead = 0) {
  let clock = Date.parse(READ_AT);
  const now = () => clock;
  const service = fakeWebAccess(() => {
    clock += secondsPerRead * SECOND_MS;
    return reply;
  });
  const readDirectly: string[] = [];
  const fakeSite: typeof fetch = async (input) => {
    clock += secondsPerRead * SECOND_MS;
    readDirectly.push(String(input));
    return new Response('<title>Direct</title><p>Read without the service.</p>', { headers: { 'Content-Type': 'text/html' } });
  };
  const webAccess = createWebAccess({ url: 'https://web-access.example', token: 'a-token', fetch: service.fetch, now });
  return { deps: { webAccess, fetch: fakeSite, now, resolve: resolvesPublicly }, service, readDirectly };
}

test('script, style and comment contents never reach the prompt', () => {
  const { text } = htmlToText(
    `<html><head><style>.a{color:red}</style></head>
     <body><script>var price = 999;</script><!-- draft: was $799 -->
     <p>The XM6 sells for $549.</p></body></html>`,
  );
  assert.match(text, /The XM6 sells for \$549\./);
  assert.doesNotMatch(text, /999/);
  assert.doesNotMatch(text, /color:red/);
  assert.doesNotMatch(text, /799/);
});

test('block boundaries survive as line breaks', () => {
  const { text } = htmlToText('<div>Battery</div><p>30 hours with ANC on.</p><p>Sony, 2026.</p>');
  assert.equal(text, 'Battery\n30 hours with ANC on.\nSony, 2026.');
});

test('a heading keeps its rank, wherever its words begin', () => {
  const { text } = htmlToText(
    `<header>Shop</header><h1>Power stations</h1><H2 class="name">
       <a href="/acme"><span>Acme 3000</span></a></H2><p>2,610 Wh</p><h3></h3><p>In stock</p><hr><h3 id="b">Noise<br>45 dB</h3>`,
  );
  assert.deepEqual(text.split(/\s*\n\s*/), ['Shop', '# Power stations', '## Acme 3000', '2,610 Wh', '###', 'In stock', '### Noise', '45 dB']);
});

test('named and numeric entities both decode, in the title and the body', () => {
  // Product pages are full of numeric entities — an em dash in a title, a
  // hair space inside a price — and left raw they read as punctuation codes.
  const { title } = htmlToText('<html><head><title>Sony &amp; Bose &#8212; compared</title></head></html>');
  assert.equal(title, 'Sony & Bose — compared');
  assert.equal(htmlToText('<p>&#x24;549 &#8212; in stock</p>').text, '$549 — in stock');
});

test('entities in the body are decoded', () => {
  const { text } = htmlToText('<p>Sony&nbsp;&amp;&nbsp;Bose &lt;$500</p>');
  assert.equal(text, 'Sony & Bose <$500');
});

test('a page with no readable content comes back empty, not broken', () => {
  assert.equal(htmlToText('<script>1</script>').text, '');
});

test('only http(s) URLs can be read', async () => {
  // A tool that followed file:// or data: would turn "verify this claim" into
  // a way to read the container.
  for (const url of ['file:///etc/passwd', 'data:text/html,<p>hi', 'ftp://example.com/x']) {
    await assert.rejects(fetchPageText(url), /only http\(s\) URLs/);
  }
  await assert.rejects(fetchPageText('not a url at all'), /not a URL/);
});

test('a page read through web access keeps its final address, title, text and dates', async () => {
  const { deps, service, readDirectly } = pageDeps({
    body: {
      final_url: 'https://www.sony.com/xm6',
      metadata: { title: 'WH-1000XM6', published_at: '2026-12-20T09:00:00Z' },
      content: '## Battery\n\n30 hours with ANC on.',
      next_offset: null,
      warnings: [],
      fetched_at: '2026-12-26T08:14:03.120+11:00',
    },
  });

  assert.deepEqual(await fetchPageText('https://sony.com/xm6', deps), {
    url: 'https://www.sony.com/xm6',
    title: 'WH-1000XM6',
    text: '## Battery\n\n30 hours with ANC on.',
    published: '2026-12-20',
    readAt: '2026-12-25T21:14:03.120Z',
  });
  assert.deepEqual(service.calls[0].body, { url: 'https://sony.com/xm6', max_chars: 12_000, format: 'markdown' });
  assert.deepEqual(readDirectly, []);
});

test('a page web access had to cut says so, like one read directly', async () => {
  const { deps } = pageDeps({
    body: { final_url: 'https://example.com/long', metadata: { title: 'Long' }, content: 'The first part.', next_offset: 11_980 },
  });

  const { text } = await fetchPageText('https://example.com/long', deps);

  assert.equal(text, 'The first part.\n\n[truncated at 12000 characters]');
});

test('a page read directly is cut at the same length, and says so', async () => {
  const long = 'A long page. '.repeat(1_000);
  const site: typeof fetch = async () => new Response(`<p>${long}</p>`, { headers: { 'Content-Type': 'text/html' } });

  const { text } = await fetchPageText('https://example.com/long', { fetch: site, resolve: resolvesPublicly });

  assert.equal(text, `${long.slice(0, 12_000)}\n\n[truncated at 12000 characters]`);
});

test('a page web access gives no time for was read just now, and a date it cannot read or still to come is left out', async () => {
  for (const published_at of ['last week', '2026-12-27T00:00:00Z']) {
    const { deps } = pageDeps({
      body: { final_url: 'https://example.com/spec', metadata: { title: 'Spec', published_at }, content: 'The spec.', fetched_at: 'earlier' },
    });

    assert.deepEqual(await fetchPageText('https://example.com/spec', deps), {
      url: 'https://example.com/spec',
      title: 'Spec',
      text: 'The spec.',
      readAt: READ_AT,
    });
  }
});

test('a page web access calls incomplete says so to whoever reads it', async () => {
  const warning = 'This page may be incomplete: the page runs 9 scripts and has only 40 characters of text.';
  const { deps } = pageDeps({
    body: { final_url: 'https://example.com/app', metadata: { title: 'App' }, content: 'Loading prices', next_offset: null, warnings: [warning] },
  });

  const { text } = await fetchPageText('https://example.com/app', deps);

  assert.equal(text, `Loading prices\n\n[${warning}]`);
});

test('a note on a page stays on one line, however it comes', async () => {
  const warnings = ['It may\n- look like\n  a list of results.', 'slow '.repeat(500)];
  const { deps } = pageDeps({
    body: { final_url: 'https://example.com/', metadata: { title: 'Page' }, content: 'Loading prices', next_offset: null, warnings },
  });

  const [, short, long] = (await fetchPageText('https://example.com/', deps)).text.split('\n\n');

  assert.equal(short, '[It may - look like a list of results.]');
  assert.equal(long.length, 302);
});

test('a page the site refuses to web access is not tried again from another address', async () => {
  const { deps, readDirectly } = pageDeps(failed(502, 'blocked', 'the site refused access (HTTP 403)'));

  await assert.rejects(fetchPageText('https://shop.example/', deps), {
    message: 'web access could not read the page: the site refused access (HTTP 403)',
  });
  assert.deepEqual(readDirectly, []);
});

const READ_DIRECTLY = { url: 'https://example.com/spec', title: 'Direct', text: 'Direct Read without the service.', readAt: READ_AT };

test('without web access a page is read directly, and nothing is logged', async () => {
  const { deps, readDirectly } = pageDeps(unreachable());
  const output = captureConsole(['log', 'warn']);
  try {
    assert.deepEqual(
      await fetchPageText('https://example.com/spec', { fetch: deps.fetch, now: deps.now, resolve: deps.resolve }),
      READ_DIRECTLY,
    );
  } finally {
    output.restore();
  }
  assert.deepEqual(readDirectly, ['https://example.com/spec']);
  assert.deepEqual(output.lines, []);
});

test('with the service switched off pages are read directly, and after two it is not asked for more', async () => {
  const { deps, service, readDirectly } = pageDeps(unreachable());
  const output = captureConsole(['warn']);
  try {
    for (let page = 1; page <= 4; page += 1) {
      assert.deepEqual(await fetchPageText('https://example.com/spec', deps), READ_DIRECTLY);
    }
  } finally {
    output.restore();
  }
  assert.equal(readDirectly.length, 4);
  assert.equal(service.calls.length, 2);
  assert.match(output.lines.join('\n'), /reading the page directly/);
});

test('a page read directly after web access failed is timed when it was read, not when web access was asked', async () => {
  const { deps } = pageDeps(unreachable(), 30);
  const output = captureConsole(['warn']);
  try {
    assert.equal((await fetchPageText('https://example.com/spec', deps)).readAt, '2026-12-26T00:06:00.000Z');
  } finally {
    output.restore();
  }
});

test('the product on a page can be told only while web access answers', async () => {
  const product = { name: 'Acme Cooler 2', images: ['https://www.acme.example/cooler.jpg'] };
  const read = productReader(pageDeps({ body: { product } }).deps);
  assert.deepEqual(await read?.('https://www.acme.example/cooler'), { ...product, sold: false });
  assert.equal(productReader(), null, 'web access is not set up here');

  const { deps } = pageDeps(unreachable());
  const output = captureConsole(['warn']);
  try {
    for (let page = 1; page <= 2; page += 1) await assert.rejects(async () => productReader(deps)?.('https://www.acme.example/cooler'));
  } finally {
    output.restore();
  }
  assert.equal(productReader(deps), null, 'two failures in a row set it aside');
});

test('an address that is not http(s) never reaches web access', async () => {
  const { deps, service } = pageDeps(unreachable());

  await assert.rejects(fetchPageText('file:///etc/passwd', deps), /only http\(s\) URLs/);
  assert.equal(service.calls.length, 0);
});

/** A server on this machine, as an internal service the agent can reach would be, and the paths asked of it. */
async function internalServer() {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url ?? '');
    res.setHeader('Content-Type', 'text/html');
    res.end('INTERNAL-ONLY admin data');
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/admin`, asked, close: () => server.close() };
}

test('an internal address is never read directly, with web access not set up or failing', async () => {
  const internal = await internalServer();
  const output = captureConsole(['log', 'warn']);
  try {
    const failing = pageDeps(unreachable());
    for (const deps of [{ webAccess: createWebAccess({ url: '', token: '' }) }, failing.deps]) {
      await assert.rejects(fetchPageText(internal.url, deps), (err) => {
        assert.ok(err instanceof NotPublicAddressError);
        assert.equal(err.message, `127.0.0.1 ${NOT_PUBLIC_ADDRESS_ERROR} (refused address range), so it was not read`);
        return true;
      });
    }
    assert.equal(failing.service.calls.length, 0, 'web access is not asked either');
  } finally {
    output.restore();
    internal.close();
  }
  assert.deepEqual(internal.asked, []);
  assert.doesNotMatch(output.lines.join('\n'), /INTERNAL-ONLY/);
});

test('a refused read logs one warn line with the host and the reason, and nothing of the page', async () => {
  const { deps } = pageDeps(unreachable());
  const output = captureConsole(['log', 'warn']);
  try {
    await assert.rejects(fetchPageText('http://searxng:8080/search?q=x', deps), NotPublicAddressError);
  } finally {
    output.restore();
  }
  assert.equal(output.lines.length, 1);
  const line = JSON.parse(output.lines[0]);
  assert.equal(line.level, 'warn');
  assert.equal(line.host, 'searxng');
  assert.equal(line.reason, 'refused name');
});

test('a public name that resolves inside the network reaches neither reader', async () => {
  for (const inside of ['127.0.0.1', '169.254.169.254']) {
    const { deps, service, readDirectly } = pageDeps(unreachable());
    const resolve = resolving({ 'shop.example': ['93.184.215.14', inside] });
    const output = captureConsole(['log', 'warn']);
    try {
      await assert.rejects(fetchPageText('https://shop.example/', { ...deps, resolve }), {
        message: `shop.example ${NOT_PUBLIC_ADDRESS_ERROR} (refused address range), so it was not read`,
      });
      await assert.rejects(fetchPageText('https://shop.example/', { fetch: deps.fetch, resolve }), NotPublicAddressError);
    } finally {
      output.restore();
    }
    assert.equal(service.calls.length, 0);
    assert.deepEqual(readDirectly, []);
  }
});

test('a public page that redirects inside the network is refused without reading what is there', async () => {
  const asked: string[] = [];
  const site: typeof fetch = async (input) => {
    asked.push(String(input));
    return String(input) === 'https://example.com/spec'
      ? new Response(null, { status: 302, headers: { Location: 'http://10.0.0.7/admin' } })
      : new Response('INTERNAL-ONLY admin data', { headers: { 'Content-Type': 'text/html' } });
  };
  const output = captureConsole(['log', 'warn']);
  try {
    await assert.rejects(fetchPageText('https://example.com/spec', { fetch: site, resolve: resolvesPublicly }), {
      message: `10.0.0.7 ${NOT_PUBLIC_ADDRESS_ERROR} (redirect to a refused address), so it was not read`,
    });
  } finally {
    output.restore();
  }
  assert.deepEqual(asked, ['https://example.com/spec']);
});

test('a page read directly follows its redirects to where it ends', async () => {
  const site: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, 'manual', 'fetch is never left to follow a redirect itself');
    return String(input) === 'https://example.com/old'
      ? new Response(null, { status: 301, headers: { Location: '/spec' } })
      : new Response('<title>Spec</title><p>The spec.</p>', { headers: { 'Content-Type': 'text/html' } });
  };

  const page = await fetchPageText('https://example.com/old', { fetch: site, resolve: resolvesPublicly, now: () => Date.parse(READ_AT) });

  assert.deepEqual(page, { url: 'https://example.com/spec', title: 'Spec', text: 'Spec The spec.', readAt: READ_AT });
});

test('a page web access says it ended up inside the network at is refused', async () => {
  const { deps } = pageDeps({
    body: { final_url: 'http://metadata.google.internal/computeMetadata/v1/', metadata: { title: 'Meta' }, content: 'secret', next_offset: null },
  });
  const output = captureConsole(['log', 'warn']);
  try {
    await assert.rejects(fetchPageText('https://example.com/spec', deps), {
      message: `metadata.google.internal ${NOT_PUBLIC_ADDRESS_ERROR} (redirect to a refused address), so it was not read`,
    });
  } finally {
    output.restore();
  }
});

test('a page web access ended up at under a public name that resolves inside the network is refused', async () => {
  for (const inside of ['127.0.0.1', '169.254.169.254']) {
    const { deps } = pageDeps({
      body: { final_url: 'https://moved.example/admin', metadata: { title: 'Admin' }, content: 'INTERNAL-ONLY admin data', next_offset: null },
    });
    const resolve = resolving({ 'moved.example': [inside] });
    const output = captureConsole(['log', 'warn']);
    try {
      await assert.rejects(fetchPageText('https://example.com/spec', { ...deps, resolve }), {
        message: `moved.example ${NOT_PUBLIC_ADDRESS_ERROR} (redirect to a refused address), so it was not read`,
      });
    } finally {
      output.restore();
    }
  }
});

test('the product on an internal page is never asked of web access', async () => {
  const { deps, service } = pageDeps({ body: { product: { name: 'Acme Cooler 2', images: [] } } });
  const output = captureConsole(['log', 'warn']);
  try {
    await assert.rejects(async () => productReader(deps)?.('http://192.168.1.1/cooler'), NotPublicAddressError);
  } finally {
    output.restore();
  }
  assert.equal(service.calls.length, 0);
});
