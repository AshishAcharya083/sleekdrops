/** Counts as operator text, so one number reads the same on every tab. */

/** "1 override", "3 overrides"; `many` defaults to `one` + "s" and covers irregular plurals. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
