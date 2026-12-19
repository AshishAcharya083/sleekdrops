// [code.base-urls]: the one place PeakOdds trims a configured origin or base
// URL, so a path appended to it never starts with a double slash.

/** `configured` with surrounding whitespace and trailing slashes removed; '' when nothing is left. */
export function baseUrl(configured: string): string {
  return configured.trim().replace(/\/+$/, '');
}
