/** A count with its noun: "1 round", "2 rounds", "3 entries" with `many` given. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
