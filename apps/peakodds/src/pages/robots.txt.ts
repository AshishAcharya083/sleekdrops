import type { APIRoute } from 'astro';

// Every page may be crawled. The Sitemap line must be an absolute URL, so it
// is built from the site's origin (PEAKODDS_SITE_URL).
export const GET: APIRoute = ({ site }) => {
  if (!site) throw new Error('PEAKODDS_SITE_URL is not set, so robots.txt cannot name the sitemap.');
  const body = ['User-agent: *', 'Allow: /', '', `Sitemap: ${new URL('/sitemap-index.xml', site).href}`, ''].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
