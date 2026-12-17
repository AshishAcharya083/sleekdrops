/**
 * The storage the Hera Analytics client is handed: localStorage, guarded so a
 * blocked or full store never throws into the SDK, and cut off for good once the
 * visitor withdraws.
 *
 * The SDK writes its queue back to storage as it shuts down - before and after
 * its final flush - so a client stopped on withdrawal would otherwise restore the
 * device id and the queue that withdrawal just deleted. Every client gets its own
 * instance, so a visitor who opts back in gets a fresh client whose writes land.
 *
 * Pure and injectable (the `./visit` pattern): the backing store is resolved
 * through a parameter, so the guards are tested against a plain Map.
 */

import type { VisitStorage } from './visit.ts';

export interface HeraStorage extends VisitStorage {
  /** Drop every later write. Reads and removals keep working. */
  withdraw(): void;
}

export function heraStorage(resolve: () => VisitStorage | null): HeraStorage {
  let withdrawn = false;
  const attempt = <T>(use: (store: VisitStorage) => T, fallback: T): T => {
    try {
      const store = resolve();
      return store === null ? fallback : use(store);
    } catch {
      /* storage blocked (private mode, site data off) or full */
      return fallback;
    }
  };
  return {
    getItem: (key) => attempt((store) => store.getItem(key), null),
    setItem: (key, value) => {
      if (!withdrawn) attempt((store) => store.setItem(key, value), undefined);
    },
    removeItem: (key) => attempt((store) => store.removeItem(key), undefined),
    withdraw: () => {
      withdrawn = true;
    },
  };
}
