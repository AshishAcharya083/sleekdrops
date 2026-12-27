// The one clock a SleekDrops build reads ([code.build-clock]). Pages,
// components and data modules take the build's current time only from
// buildNow(), so every page built in one run agrees on what has ended. What
// changes after the build is marked with a data-* attribute and decided in the
// browser (scripts/deal-expiry.ts).

let startedAt: number | undefined;

/** The moment this build first read the clock; every later call in the same build answers the same moment. */
export function buildNow(clock: () => number = Date.now): Date {
  startedAt ??= clock();
  return new Date(startedAt);
}
