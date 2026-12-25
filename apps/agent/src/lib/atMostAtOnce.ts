export type Limiter = <T>(work: () => Promise<T>, goesFirst?: boolean) => Promise<T>;

export function atMostAtOnce(limit: number): Limiter {
  const waiting: Array<() => void> = [];
  let free = limit;
  return async (work, goesFirst = false) => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => (goesFirst ? waiting.unshift(resolve) : waiting.push(resolve)));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}
