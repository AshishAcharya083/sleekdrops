import assert from 'node:assert/strict';
import test from 'node:test';
import { provision } from './provision.mjs';

const env = { SITE_URL: 'https://puntergang.com', CLOUDFLARE_ACCOUNT_ID: 'account', CLOUDFLARE_API_TOKEN: 'pages', PROJECT_NAME: 'puntergang', DNS_TOKEN: 'dns' };

function fixture() {
  const domains = [], records = [], writes = [];
  async function request(url, options) {
    const { pathname, searchParams } = new URL(url);
    const pages = pathname.includes('/domains');
    assert.equal(options.headers.Authorization, pages ? 'Bearer pages' : 'Bearer dns');
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      (pages ? domains : records).push(body);
      writes.push(body);
    }
    const result = pages ? domains : pathname.endsWith('/zones')
      ? [{name: 'puntergang.com', id: 'z', status: 'active'}]
      : records.filter(r => r.name === searchParams.get('name'));
    return Response.json({success: true, result});
  }
  return { request, domains, records, writes };
}

test('attach both hostnames before routing them, then leave correct records alone', async () => {
  const { request, records, writes } = fixture();
  await provision(env, request);
  await provision(env, request);
  assert.equal(writes.length, 4);
  assert.deepEqual(records.map(r => r.name), ['puntergang.com', 'www.puntergang.com']);
  assert.ok(records.every(r => r.type === 'CNAME' && r.proxied && r.content === 'puntergang.pages.dev'));
});

test('a conflicting www record stops the entire plan before any write', async () => {
  const { request, records, writes } = fixture();
  records.push({name: 'www.puntergang.com', type: 'A'});
  await assert.rejects(provision(env, request), /Conflicting route/);
  assert.equal(writes.length, 0);
});

test('a rejected DNS request identifies the missing permission', async () => {
  const {request} = fixture();
  await assert.rejects(provision(env, (url, options) => url.includes('/dns_records')
    ? Response.json({ success: false }, { status: 403 }) : request(url, options)), /DNS Edit/);
});

test('retry a failed validation after creating the missing DNS record', async () => {
  const {request, domains, records} = fixture();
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
});

test('a temporary Pages URL needs no custom domain or DNS calls', async () => {
  await provision({ SITE_URL: 'https://temporary.pages.dev' }, () => assert.fail('unexpected Cloudflare call'));
});
