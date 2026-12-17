// Cloudflare's Pages API attaches hostnames but does not create DNS records.
// Never take over existing records or infer a zone from arbitrary user input.
import { pathToFileURL } from 'node:url';

const zone = 'puntergang.com';
const hosts = [zone, 'www.' + zone];

export async function provision(env, request = fetch) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token,
    PEAKODDS_CLOUDFLARE_PROJECT_NAME: project, PUNTERGANG_DNS_TOKEN } = env;
  if (!account || !token || project !== 'puntergang') throw Error('Expected Cloudflare account, Pages token and puntergang project');
  const target = project + '.pages.dev';
  const pages = '/accounts/' + account + '/pages/projects/' + project + '/domains';
  async function api(path, permission, data, method = data ? 'POST' : 'GET') {
    const response = await request('https://api.cloudflare.com/client/v4' + path, {
      method,
      headers: { Authorization: 'Bearer ' + (path.startsWith('/zones') && PUNTERGANG_DNS_TOKEN || token),
        'Content-Type': 'application/json' },
      body: data && JSON.stringify(data),
      signal: AbortSignal.timeout(20000),
    });
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.success) {
      throw Error('Cloudflare HTTP ' + response.status + ' (' + (json?.errors?.[0]?.code ?? 'unknown') +
        '). Check ' + permission + ' for ' + zone);
    }
    if (json.result_info?.total_pages > 1) throw Error('Multiple pages of records returned. Inspect Cloudflare before continuing.');
    return json.result;
  }
  const domains = await api(pages, 'Cloudflare Pages Edit');
  const zones = await api('/zones?name=' + zone + '&account.id=' + account, 'Zone Read');
  const active = zones.find(z => z.name === zone && z.status === 'active');
  if (!active) throw Error('Expected an active puntergang.com zone in the Pages account. Check Zone Read.');
  const dns = '/zones/' + active.id + '/dns_records';
  const plan = [];
  for (const name of hosts) {
    const rows = await api(dns + '?name=' + name, 'DNS Edit');
    const routes = rows.filter(r => ['CNAME', 'A', 'AAAA'].includes(r.type));
    if (routes.some(r => r.type !== 'CNAME' || r.content.toLowerCase().replace(/\.$/, '') !== target || !r.proxied)) {
      throw Error('Conflicting route for ' + name + '. No DNS records changed.');
    }
    const domain = domains.find(d => d.name === name);
    if (['blocked', 'deactivated'].includes(domain?.status)) throw Error('Inspect Pages validation for ' + name);
    plan.push({name, domain, needsDns: !routes.length});
  }
  for (const {name, domain, needsDns} of plan) {
    if (!domain) await api(pages, 'Cloudflare Pages Edit', {name});
    if (needsDns) await api(dns, 'DNS Edit', {type: 'CNAME', name, content: target, proxied: true, ttl: 1});
    if (domain?.status === 'error') {
      await api(pages + '/' + name, 'Cloudflare Pages Edit', undefined, 'PATCH');
    }
    console.log(name, domain?.status ?? 'attached', needsDns ? 'CNAME created' : 'DNS unchanged');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await provision(process.env);
}
