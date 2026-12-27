// The one way the agent turns a URL into the host a reader or a comparison
// sees ([code.url-helpers]): lower-cased, without a leading www. or the
// trailing dot of a fully qualified name.

/** The host of a parsed URL, lower-cased and without a leading www. or a trailing dot. */
export function hostLabel(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
}

/** Whether `host` is `domain` itself or one of its subdomains, such as shop.example.com on example.com. */
export function isOnDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}
