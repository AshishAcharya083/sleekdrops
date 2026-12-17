// Cloudflare's Pages API attaches hostnames but does not create DNS records.
// Never take over existing records or infer a zone from arbitrary user input.
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// A Pages-only deploy can verify an existing mapping without DNS privileges.
// Never pass Cloudflare credentials to a public host or follow a redirect.
// The new upload may still be propagating when the Pages API returns.
async function verifyLive(hosts, zone, request, sitemap, pause) {
  if (!sitemap.includes('<loc>https://' + zone + '/')) throw Error('Invalid production sitemap for ' + zone);
  await Promise.all(hosts.map(async name => {
    for (const wait of [0, 3000, 6000, 12000, 24000]) {
      if (wait) await pause(wait);
      try {
        const response = await request('https://' + name + '/sitemap-0.xml', {
          redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
        });
        if (response.status === 200 && await response.text() === sitemap) {
          console.log(name, 'Pages active, published sitemap matches build. DNS unchanged.');
          return;
        }
      } catch { /* Retry transient network failures during propagation. */ }
    }
    throw Error('Could not verify the deployed sitemap on ' + name + '. Check DNS Edit and Pages routing.');
  }));
}

// Only a refused call or an invisible zone points at the token's scopes.
// Other failures, such as a conflicting record, carry their own remedy.
class CloudflareRefusalError extends Error {
  constructor(problem, zone) {
    super(problem + ' The deploy needs Zone > Zone > Read and Zone > DNS > Edit on the ' + zone +
      ' zone, plus Cloudflare Pages > Edit on CLOUDFLARE_API_TOKEN.');
    this.name = 'CloudflareRefusalError';
  }
}

const loadBuildSitemap = () => readFile('apps/peakodds/dist/sitemap-0.xml', 'utf8');

export async function provision(env, request = fetch, loadSitemap = loadBuildSitemap, pause = delay) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token,
    PROJECT_NAME: project, DNS_TOKEN } = env;
  const origin = new URL(env.SITE_URL);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' || origin.port) throw Error('Expected HTTPS origin.');
  const zone = origin.hostname.replace(/^www\./, '');
  if (zone.endsWith('.pages.dev')) {
    console.log(origin.hostname + ' is a pages.dev address. No custom domain to attach.');
    return;
  }
  if (!account || !token || !/^[a-z0-9-]+$/.test(project ?? '')) throw Error('Expected account, token and Pages project.');
  const hosts = [zone, 'www.' + zone];
  const target = project + '.pages.dev';
  const pages = '/accounts/' + account + '/pages/projects/' + project + '/domains';
  async function api(path, permission, data, method = data ? 'POST' : 'GET') {
    const response = await request('https://api.cloudflare.com/client/v4' + path, {
      method,
      headers: { Authorization: 'Bearer ' + (path.startsWith('/zones') && DNS_TOKEN || token),
        'Content-Type': 'application/json' },
      body: data && JSON.stringify(data),
      signal: AbortSignal.timeout(20000),
    });
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.success) {
      const problem = 'Cloudflare HTTP ' + response.status + ' (' + (json?.errors?.[0]?.code ?? 'unknown') +
        ') on the ' + permission + ' call for ' + zone + '.';
      const error = [401, 403].includes(response.status) ? new CloudflareRefusalError(problem, zone) : Error(problem);
      error.status = response.status;
      throw error;
    }
    if (json.result_info?.total_pages > 1) throw Error('Multiple pages of records returned. Inspect Cloudflare before continuing.');
    return json.result;
  }
  const domains = await api(pages, 'Cloudflare Pages Edit');
  const zones = await api('/zones?name=' + zone + '&account.id=' + account, 'Zone Read');
  const active = zones.find(z => z.name === zone && z.status === 'active');
  if (!active) throw new CloudflareRefusalError('No active zone for ' + zone + ' is visible in the Pages account.', zone);
  const dns = '/zones/' + active.id + '/dns_records';
  const plan = [];
  for (const name of hosts) {
    let rows;
    try {
      rows = await api(dns + '?name=' + name, 'DNS Edit');
    } catch (error) {
      // Only an unavailable DNS read can use the live check. Never suppress
      // failed writes, a broken scoped token or a known missing record.
      if (error.status !== 403 || DNS_TOKEN || plan.some(p => p.needsDns) ||
          !hosts.every(host => domains.some(d => d.name === host && d.status === 'active'))) throw error;
      console.log('DNS read denied. Verifying the production build on both active Pages domains.');
      return verifyLive(hosts, zone, request, await loadSitemap(), pause);
    }
    const routes = rows.filter(r => ['CNAME', 'A', 'AAAA'].includes(r.type));
    const conflict = routes.find(r => r.type !== 'CNAME' || r.content.toLowerCase().replace(/\.$/, '') !== target || !r.proxied);
    if (conflict) {
      throw Error('Conflicting route for ' + name + ': ' + conflict.type + ' ' + conflict.content +
        (conflict.proxied ? ' (proxied)' : ' (DNS only)') + '. Expected a proxied CNAME to ' + target + '. No DNS records changed.');
    }
    const domain = domains.find(d => d.name === name);
    if (['blocked', 'deactivated'].includes(domain?.status)) throw Error('Inspect Pages validation for ' + name);
    plan.push({name, domain, needsDns: !routes.length});
  }
  for (const {name, domain, needsDns} of plan) {
    const attached = domain ?? await api(pages, 'Cloudflare Pages Edit', {name});
    if (needsDns) await api(dns, 'DNS Edit', {type: 'CNAME', name, content: target, proxied: true, ttl: 1});
    const retried = domain?.status === 'error' &&
      await api(pages + '/' + name, 'Cloudflare Pages Edit', undefined, 'PATCH');
    const status = (retried || attached)?.status ?? 'unknown';
    console.log(name + ': Pages status ' + status + (domain ? '' : ', newly attached') +
      (retried ? ', validation retried' : '') + ', ' + (needsDns ? 'CNAME created' : 'DNS unchanged'));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await provision(process.env);
  } catch (error) {
    console.error('::error::' + error.message);
    process.exitCode = 1;
  }
}
