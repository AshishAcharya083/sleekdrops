// Test support: a stand-in for Supabase Vault, which plain Postgres lacks,
// handed to llm/claudePool.ts through its deps.
import type { VaultStore } from './claudePool.js';

export interface VaultFake {
  vault: VaultStore;
  /** The secrets it holds, by name. */
  secrets: Map<string, string>;
  /** Every secret name a read asked for, in order. */
  asked: string[];
  /** Make every call fail from now on, as an unreachable Vault does. */
  breakVault(): void;
}

export function vaultFake(secrets: Record<string, string> = {}): VaultFake {
  const held = new Map(Object.entries(secrets));
  const asked: string[] = [];
  let broken = false;
  const failIfBroken = () => {
    if (broken) throw new Error('Vault is unreachable (test stand-in)');
  };
  return {
    secrets: held,
    asked,
    breakVault: () => {
      broken = true;
    },
    vault: {
      async read(names) {
        failIfBroken();
        asked.push(...names);
        return new Map(names.flatMap((name) => {
          const value = held.get(name);
          return value === undefined ? [] : [[name, value] as const];
        }));
      },
      async write(name, value) {
        failIfBroken();
        held.set(name, value);
      },
      async remove(name) {
        failIfBroken();
        held.delete(name);
      },
    },
  };
}
