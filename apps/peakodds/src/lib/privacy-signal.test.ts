// [repo.mirrored-code]: apps/sleekdrops/src/lib/privacy-signal.test.ts pins the
// SleekDrops copy to these same examples, so a change to either copy fails
// until both agree. Apps never import each other, even in tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasPrivacySignal } from './privacy-signal.ts';

const EXAMPLES: readonly [string, object | undefined, boolean][] = [
  ['no navigator', undefined, false],
  ['no signal', {}, false],
  ['Global Privacy Control on', { globalPrivacyControl: true }, true],
  ['Global Privacy Control off', { globalPrivacyControl: false }, false],
  ['Do Not Track "1"', { doNotTrack: '1' }, true],
  ['Do Not Track "yes"', { doNotTrack: 'yes' }, true],
  ['Do Not Track "0"', { doNotTrack: '0' }, false],
  ['Do Not Track unspecified', { doNotTrack: 'unspecified' }, false],
  ['Do Not Track null', { doNotTrack: null }, false],
];

function withNavigator<T>(nav: object | undefined, read: () => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
  try {
    return read();
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
}

test('a GPC or Do Not Track signal is read as the SleekDrops copy reads it', () => {
  for (const [name, nav, expected] of EXAMPLES) assert.equal(withNavigator(nav, hasPrivacySignal), expected, name);
});
