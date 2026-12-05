// Values derived from settings rows - the rows themselves, or an SDK client
// built from a stored credential - kept for a short while to spare the
// database. Every cache made here is registered, so the admin settings save
// drops them all at once with clearSettingsCaches() and a changed key reaches
// every path that depends on it without a restart.

export const SETTINGS_CACHE_TTL_MS = 30_000;

export interface SettingsCache<K, V> {
  /** The cached value for `key`, or `load()`'s once the entry is missing or older than the TTL. */
  get(key: K, load: () => Promise<V>): Promise<V>;
}

export interface SettingsCacheDeps {
  now?: () => number;
}

const registeredClears = new Set<() => void>();

export function settingsCache<K, V>(deps: SettingsCacheDeps = {}): SettingsCache<K, V> {
  const now = deps.now ?? Date.now;
  const entries = new Map<K, { value: V; loadedAt: number }>();
  // A load still reading the old row when a save clears the cache must not
  // put that old value back for another TTL.
  let generation = 0;
  const clear = (): void => {
    generation += 1;
    entries.clear();
  };
  registeredClears.add(clear);
  return {
    async get(key, load) {
      const entry = entries.get(key);
      if (entry && now() - entry.loadedAt < SETTINGS_CACHE_TTL_MS) return entry.value;
      const loadingGeneration = generation;
      const value = await load();
      if (loadingGeneration === generation) entries.set(key, { value, loadedAt: now() });
      return value;
    },
  };
}

/** Drop every settings-derived cache: called by the admin settings save. */
export function clearSettingsCaches(): void {
  for (const clear of registeredClears) clear();
}
