// The page's analytics consent ([peakodds.consent]): the one place anything
// non-essential is started, through onConsent, and only after the reader
// accepts. It shows the consent banner until they choose, and runs the
// preferences form on the cookies page. Under a GPC or Do-Not-Track signal
// the banner stays hidden and the form shows analytics locked off.
import { EVENTS, trackEvent, type AnalyticsEnabledSource } from '../lib/analytics-events.ts';
import { guardedStore } from '../lib/browser-store.ts';
import { createConsent, type AnalyticsChoice } from '../lib/consent.ts';
import { hasPrivacySignal } from '../lib/privacy-signal.ts';

export const localStore = guardedStore(() => window.localStorage);

const privacySignal = hasPrivacySignal();
const consent = createConsent(localStore, () => new Date(), privacySignal);

/** Starts `start` once the reader accepts analytics; the function it returns runs if they withdraw. */
export const onConsent = consent.onConsent;

/** The reader's analytics choice, or null while they have made none. */
export const consentChoice = consent.choice;

/** Records the reader's choice, reporting it when it turned analytics on. */
function decide(choice: AnalyticsChoice, source: AnalyticsEnabledSource): void {
  if (consent.decide(choice)) trackEvent(EVENTS.analyticsEnabled, { source });
}

const preferences = document.querySelector<HTMLFormElement>('[data-consent-preferences]');
const banner = document.querySelector<HTMLElement>('[data-consent-banner]');

if (banner) {
  // The cookies page has the full controls, so the banner stays out of the way there.
  banner.hidden = consent.choice() !== null || preferences !== null;
  for (const button of banner.querySelectorAll<HTMLButtonElement>('[data-consent-choice]')) {
    button.addEventListener('click', () => {
      decide(button.dataset.consentChoice === 'granted' ? 'granted' : 'denied', 'banner');
      banner.hidden = true;
    });
  }
}

if (preferences) {
  const toggle = preferences.querySelector<HTMLButtonElement>('[data-consent-switch]');
  const state = preferences.querySelector<HTMLElement>('[data-consent-state]');
  const status = preferences.querySelector<HTMLElement>('[data-consent-status]');
  if (!toggle || !state || !status) throw new Error('The consent preferences form is missing its switch, state or status');

  const show = (choice: AnalyticsChoice) => {
    toggle.setAttribute('aria-checked', String(choice === 'granted'));
    state.textContent = choice === 'granted' ? 'On' : 'Off';
  };
  show(consent.choice() ?? 'denied');

  toggle.addEventListener('click', () => {
    show(toggle.getAttribute('aria-checked') === 'true' ? 'denied' : 'granted');
    status.textContent = '';
  });
  preferences.addEventListener('submit', (event) => {
    event.preventDefault();
    decide(toggle.getAttribute('aria-checked') === 'true' ? 'granted' : 'denied', 'preferences');
    status.textContent = 'Choices saved.';
  });
  if (privacySignal) status.textContent = "Your browser's privacy signal keeps analytics off.";
  else for (const control of preferences.querySelectorAll<HTMLButtonElement>('button')) control.disabled = false;
}
