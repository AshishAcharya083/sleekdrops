// The reader's analytics consent ([peakodds.consent]). Nothing non-essential
// starts until they explicitly accept; a refusal is remembered as firmly as an
// acceptance, and either can be changed later from the cookies page. A GPC or
// Do-Not-Track signal keeps everything off whatever was chosen.
// scripts/consent.ts runs one of these per page over localStorage.
import type { KeyValueStore } from './browser-store.ts';

/** Where the choice is kept. It is essential storage: it records the choice itself. */
export const CONSENT_KEY = 'peakodds_consent';

/**
 * The version of the choice the reader is asked for. Bump it when what an
 * accept covers changes, so a choice made under the old wording counts as no
 * choice and the banner asks again. 2: Hera Analytics is named beside Google
 * Analytics; records from before carry no version.
 */
export const CONSENT_VERSION = 2;

export type AnalyticsChoice = 'granted' | 'denied';

/** Undoes what a consented start began: stops sending and clears what it stored. */
export type StopConsented = () => void;

/** Begins something that needs consent, returning how to undo it if consent is withdrawn. */
export type ConsentedStart = () => StopConsented;

export interface Consent {
  /** The choice in force, or null while the reader has made none. Always 'denied' under a privacy signal. */
  choice(): AnalyticsChoice | null;
  /**
   * Records the reader's choice, starting or stopping everything registered
   * with onConsent. True when it turned analytics on: the choice in force
   * before was not 'granted'.
   */
  decide(choice: AnalyticsChoice): boolean;
  /** Runs `start` once the reader has accepted - at once if they already have - and never under a privacy signal. */
  onConsent(start: ConsentedStart): void;
}

interface StoredChoice {
  readonly v: typeof CONSENT_VERSION;
  readonly analytics: AnalyticsChoice;
  /** When the reader chose, as an ISO time: the record of their consent. */
  readonly decidedAt: string;
}

/**
 * The reader's consent over `store`. `privacySignal` is the browser's GPC or
 * Do-Not-Track signal (lib/privacy-signal.ts): while it is on, nothing starts
 * and the choice in force is 'denied', whatever is stored or decided.
 */
export function createConsent(store: KeyValueStore, now: () => Date, privacySignal = false): Consent {
  let current = readChoice(store.getItem(CONSENT_KEY));
  const inForce = (): AnalyticsChoice | null => (privacySignal ? 'denied' : current);
  const starts: ConsentedStart[] = [];
  const running = new Map<ConsentedStart, StopConsented>();

  const run = (start: ConsentedStart) => {
    if (!running.has(start)) running.set(start, start());
  };

  return {
    choice: inForce,
    decide(choice) {
      const turnedOn = choice === 'granted' && current !== 'granted';
      const record: StoredChoice = { v: CONSENT_VERSION, analytics: choice, decidedAt: now().toISOString() };
      store.setItem(CONSENT_KEY, JSON.stringify(record));
      current = choice;
      if (choice === 'granted') {
        if (privacySignal) return false;
        starts.forEach(run);
        return turnedOn;
      }
      for (const stop of running.values()) stop();
      running.clear();
      return false;
    },
    onConsent(start) {
      starts.push(start);
      if (inForce() === 'granted') run(start);
    },
  };
}

/**
 * The choice a stored record holds. Anything unreadable, or saved under another
 * CONSENT_VERSION, counts as no choice, so the reader is asked again.
 */
function readChoice(raw: string | null): AnalyticsChoice | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || !('analytics' in parsed)) return null;
    if (!('v' in parsed) || parsed.v !== CONSENT_VERSION) return null;
    return parsed.analytics === 'granted' || parsed.analytics === 'denied' ? parsed.analytics : null;
  } catch {
    return null;
  }
}
