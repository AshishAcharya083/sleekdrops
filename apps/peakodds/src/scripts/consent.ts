// The page's analytics consent ([peakodds.consent]): the one place anything
// non-essential is started, through onConsent, and only after the reader
// accepts. It shows the consent banner until they choose, and runs the
// preferences form on the cookies page.
import { guardedStore } from '../lib/browser-store.ts';
import { createConsent, type AnalyticsChoice } from '../lib/consent.ts';

export const localStore = guardedStore(() => window.localStorage);

const consent = createConsent(localStore, () => new Date());

/** Starts `start` once the reader accepts analytics; the function it returns runs if they withdraw. */
export const onConsent = consent.onConsent;

/** The reader's analytics choice, or null while they have made none. */
export const consentChoice = consent.choice;

const preferences = document.querySelector<HTMLFormElement>('[data-consent-preferences]');
const banner = document.querySelector<HTMLElement>('[data-consent-banner]');

if (banner) {
  // The cookies page has the full controls, so the banner stays out of the way there.
  banner.hidden = consent.choice() !== null || preferences !== null;
  for (const button of banner.querySelectorAll<HTMLButtonElement>('[data-consent-choice]')) {
    button.addEventListener('click', () => {
      consent.decide(button.dataset.consentChoice === 'granted' ? 'granted' : 'denied');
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
    consent.decide(toggle.getAttribute('aria-checked') === 'true' ? 'granted' : 'denied');
    status.textContent = 'Choices saved.';
  });
  for (const control of preferences.querySelectorAll<HTMLButtonElement>('button')) control.disabled = false;
}
