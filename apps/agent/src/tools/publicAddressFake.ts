// Test support: name resolution without the network, for anything that reads a
// page or downloads a photo through tools/publicAddress.ts.
import type { PublicAddressDeps, ResolvedAddress } from './publicAddress.js';

type Resolve = NonNullable<PublicAddressDeps['resolve']>;

/** A public address: example.com's. */
export const PUBLIC_TEST_ADDRESS = '93.184.215.14';

const at = (address: string): ResolvedAddress => ({ address, family: address.includes(':') ? 6 : 4 });

/** Every name resolves to a public address, except those given, which resolve to theirs; a name given none resolves to nothing. */
export function resolving(names: Record<string, readonly string[]> = {}): Resolve & { asked: string[] } {
  const asked: string[] = [];
  const resolve = async (hostname: string) => {
    asked.push(hostname);
    return (names[hostname] ?? [PUBLIC_TEST_ADDRESS]).map(at);
  };
  return Object.assign(resolve, { asked });
}

/** Every name resolves to a public address. */
export const resolvesPublicly: Resolve = async () => [at(PUBLIC_TEST_ADDRESS)];
