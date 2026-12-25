// The one way the agent turns a URL into the host a reader or a comparison
// sees ([code.url-helpers]): lower-cased, without a leading www.

/** The host of a parsed URL, lower-cased and without a leading www. */
export function hostLabel(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, '');
}
