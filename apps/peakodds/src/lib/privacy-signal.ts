// The browser's own privacy signal - Global Privacy Control, or the older
// Do-Not-Track setting exposed on `navigator` - which keeps analytics off
// whatever the reader saved ([peakodds.consent]).
// Mirrors apps/sleekdrops/src/lib/privacy-signal.ts (hasPrivacySignal); this app's privacy-signal.test.ts
// and apps/sleekdrops/src/lib/privacy-signal.test.ts pin both copies to the same examples.

/** True when the browser is signalling Global Privacy Control or Do-Not-Track. */
export function hasPrivacySignal(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (nav.globalPrivacyControl === true) return true;
  const dnt =
    nav.doNotTrack ?? (typeof window !== 'undefined' ? (window as Window & { doNotTrack?: string }).doNotTrack : undefined);
  return dnt === '1' || dnt === 'yes';
}
