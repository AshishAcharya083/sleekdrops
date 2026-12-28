/** Counts and long texts as operator text, so each reads the same on every tab. */

/** "1 override", "3 overrides"; `many` defaults to `one` + "s" and covers irregular plurals. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** A share of 0-1 as "62%"; a share above zero that rounds to nothing reads "<1%". */
export function formatShare(share: number): string {
  if (share > 0 && share < 0.005) return '<1%';
  return `${Math.round(share * 100)}%`;
}

/** `text` on one line, cut after a whole word to at most `maxChars` with an ellipsis for the rest. */
export function excerpt(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars);
  const words = cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s.,:;–—-]+$/, '');
  return `${words || cut.slice(0, maxChars - 1)}…`;
}
