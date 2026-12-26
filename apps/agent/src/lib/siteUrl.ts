// The one way the agent tells an address a reader can open from one on no real
// site.

const NAMES_A_HOST = /^https?:\/\/[^/]/i;

/**
 * An http(s) address as a URL, or null when it is on no real site. SearXNG can
 * hand back a Google result as "http:///url?...", which URL parsing takes for a
 * page on a host called "url": nobody can open it, and no article can cite it.
 */
export function siteUrl(address: string): URL | null {
  const text = address.trim();
  if (!NAMES_A_HOST.test(text) || !URL.canParse(text)) return null;
  const url = new URL(text);
  return url.hostname.includes('.') ? url : null;
}
