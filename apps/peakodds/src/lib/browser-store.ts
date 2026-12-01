// The site's one way into localStorage. Storage can throw - site data
// blocked, a private window, a full quota - so every call here degrades to
// "nothing stored" instead of breaking the page.

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  keys(): string[];
}

/** A store over the Storage `storage()` returns, whose calls never throw. */
export function guardedStore(storage: () => Storage): KeyValueStore {
  const attempt = <T>(use: (target: Storage) => T, fallback: T): T => {
    try {
      return use(storage());
    } catch {
      return fallback;
    }
  };
  return {
    getItem: (key) => attempt((target) => target.getItem(key), null),
    setItem: (key, value) => attempt((target) => target.setItem(key, value), undefined),
    removeItem: (key) => attempt((target) => target.removeItem(key), undefined),
    keys: () =>
      attempt((target) => Array.from({ length: target.length }, (_, index) => target.key(index) ?? ''), []).filter(
        (key) => key !== '',
      ),
  };
}

/** A view of `store` that keeps every key under `prefix`, so all of it can be cleared at once. */
export function prefixedStore(store: KeyValueStore, prefix: string): KeyValueStore {
  return {
    getItem: (key) => store.getItem(prefix + key),
    setItem: (key, value) => store.setItem(prefix + key, value),
    removeItem: (key) => store.removeItem(prefix + key),
    keys: () => store.keys().flatMap((key) => (key.startsWith(prefix) ? [key.slice(prefix.length)] : [])),
  };
}

/** Removes every key `store` holds. */
export function clearStore(store: KeyValueStore): void {
  for (const key of store.keys()) store.removeItem(key);
}
