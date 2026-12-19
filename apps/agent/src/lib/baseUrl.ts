// The one way the agent normalises a configured origin or base URL
// ([code.base-urls]), so a path joined onto it never carries a double slash.

/** `value` trimmed, without trailing slashes. */
export function baseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}
