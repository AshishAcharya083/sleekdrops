import assert from 'node:assert/strict';
import test from 'node:test';
import { provision } from './provision.mjs';

const permissions = /Zone > Zone > Read and Zone > DNS > Edit on the puntergang\.com zone, plus Cloudflare Pages > Edit/;
const env = { SITE_URL: 'https://puntergang.com', CLOUDFLARE_ACCOUNT_ID: 'account', CLOUDFLARE_API_TOKEN: 'pages', PROJECT_NAME: 'puntergang', DNS_TOKEN: 'dns' };

function fixture() {
  const domains = [], records = [], writes = [];
  async function request(url, options) {
    const { pathname, searchParams } = new URL(url);
    const pages = pathname.includes('/domains');
    assert.equal(options.headers.Authorization, pages ? 'Bearer pages' : 'Bearer dns');
    if (options.method === 'PATCH') {
      const domain = domains.find(d => pathname.endsWith('/domains/' + d.name));
      domain.status = 'pending';
      return Response.json({success: true, result: domain});
    }
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      const created = pages ? {...body, status: 'pending'} : body;
      (pages ? domains : records).push(created);
      writes.push(body);
      return Response.json({success: true, result: created});
    }
    const result = pages ? domains : pathname.endsWith('/zones')
      ? [{name: 'puntergang.com', id: 'z', status: 'active'}]
      : records.filter(r => r.name === searchParams.get('name'));
    return Response.json({success: true, result});
  }
  return { request, domains, records, writes };
}

test('attach both hostnames before routing them, then leave correct records alone', async (t) => {
  const { request, records, writes } = fixture();
  const log = t.mock.method(console, 'log', () => {});
  await provision(env, request);
  await provision(env, request);
  assert.equal(writes.length, 4);
  assert.deepEqual(records.map(r => r.name), ['puntergang.com', 'www.puntergang.com']);
  assert.ok(records.every(r => r.type === 'CNAME' && r.proxied && r.content === 'puntergang.pages.dev'));
  assert.deepEqual(log.mock.calls.map(call => call.arguments.join(' ')), [
    'puntergang.com: Pages status pending, newly attached, CNAME created',
    'www.puntergang.com: Pages status pending, newly attached, CNAME created',
    'puntergang.com: Pages status pending, DNS unchanged',
    'www.puntergang.com: Pages status pending, DNS unchanged',
  ]);
});

test('a conflicting www record stops the entire plan before any write', async () => {
  const { request, records, writes } = fixture();
  records.push({name: 'www.puntergang.com', type: 'A', content: '192.0.2.1', proxied: false});
  await assert.rejects(provision(env, request), error =>
    /Conflicting route for www\.puntergang\.com: A 192\.0\.2\.1 \(DNS only\)/.test(error.message) &&
    !permissions.test(error.message));
  assert.equal(writes.length, 0);
});

test('a rejected DNS request names the token permissions the deploy needs', async () => {
  const {request} = fixture();
  await assert.rejects(provision(env, (url, options) => url.includes('/dns_records')
    ? Response.json({ success: false }, { status: 403 }) : request(url, options)), permissions);
});

test('a zone the token cannot see names the token permissions the deploy needs', async () => {
  const {request} = fixture();
  await assert.rejects(provision(env, (url, options) => url.includes('/zones?')
    ? Response.json({ success: true, result: [] }) : request(url, options)), permissions);
});

test('a Cloudflare server error is reported without blaming the token', async () => {
  const {request} = fixture();
  await assert.rejects(provision(env, (url, options) => url.includes('/dns_records')
    ? Response.json({ success: false }, { status: 500 }) : request(url, options)),
  error => /HTTP 500/.test(error.message) && !permissions.test(error.message));
});

test('retry a failed validation after creating the missing DNS record', async (t) => {
  const {request, domains, records} = fixture();
  const log = t.mock.method(console, 'log', () => {});
  domains.push({name: 'puntergang.com', status: 'error'});
  let retried = false;
  await provision(env, (url, options) => {
    if (options.method === 'PATCH') {
      assert.ok(url.endsWith('/domains/puntergang.com'));
      assert.equal(records[0].name, 'puntergang.com');
      retried = true;
    }
    return request(url, options);
  });
  assert.ok(retried);
  assert.equal(log.mock.calls[0].arguments[0],
    'puntergang.com: Pages status pending, validation retried, CNAME created');
});

test('a temporary Pages URL needs no custom domain or DNS calls', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  await provision({ SITE_URL: 'https://temporary.pages.dev' }, () => assert.fail('unexpected Cloudflare call'));
  assert.match(log.mock.calls[0].arguments[0], /temporary\.pages\.dev .*No custom domain to attach/);
});

const sitemap = '<urlset><url><loc>https://puntergang.com/au</loc></url></urlset>';
function restricted({ status = 'active', reply = () => new Response(sitemap), token = '' } = {}) {
  const { request, domains, writes } = fixture();
  domains.push({name: 'puntergang.com', status: 'active'}, {name: 'www.puntergang.com', status});
  const probes = [];
  async function fetchMock(url, options) {
    if (url.includes('/dns_records')) return Response.json({success: false}, {status: 403});
    if (url.includes('/zones?')) return Response.json({success: true, result: [{name: 'puntergang.com', id: 'z', status: 'active'}]});
    if (url.startsWith('https://api.cloudflare.com/')) return request(url, options);
    probes.push([url, options.redirect, options.headers]);
    return reply(url, probes.length);
  }
  const run = () => provision({...env, DNS_TOKEN: token}, fetchMock, () => sitemap, async () => {});
  return {run, probes, writes};
}

test('a read-restricted deploy proves both active routes with the current sitemap and no credentials', async () => {
  const {run, probes, writes} = restricted();
  await run();
  assert.deepEqual(probes, [
    ['https://puntergang.com/sitemap-0.xml', 'error', undefined],
    ['https://www.puntergang.com/sitemap-0.xml', 'error', undefined],
  ]);
  assert.deepEqual(writes, []);
});

test('allow brief propagation but reject a different build or a redirect on www', async () => {
  const transient = restricted({reply: (_, n) => new Response(n === 1 ? 'old' : sitemap)});
  await transient.run();
  assert.equal(transient.probes.length, 3);
  for (const bad of [() => new Response('old'), () => Response.redirect('https://puntergang.com/')]) {
    const {run} = restricted({reply: url => url.includes('www.') ? bad() : new Response(sitemap)});
    await assert.rejects(run, /www.puntergang.com.*DNS Edit/);
  }
});

test('a non-active domain or a rejected dedicated DNS token must fail without a probe', async () => {
  for (const options of [{status: 'pending'}, {token: 'dns'}]) {
    const {run, probes, writes} = restricted(options);
    await assert.rejects(run, /403.*DNS Edit/);
    assert.deepEqual(probes, []);
    assert.deepEqual(writes, []);
  }
});
