/**
 * A site's Advertising settings as the Settings tab edits them: the contact
 * email advertisers write to, and what an open offer space shows. The rules
 * mirror the agent's own refusals in apps/agent/src/db/advertising.ts
 * (advertisingSchema), so a save the agent would refuse is caught before it is
 * sent.
 */
import type { AdvertisingSaveReply, AdvertisingSettings } from './api';

/** What an open offer space shows. Mirrors apps/agent/src/db/advertising.ts (OPEN_SPACES_MODES); both sides' tests pin the same literals. */
export const OPEN_SPACES = ['house', 'hide'] as const;

export type OpenSpaces = (typeof OPEN_SPACES)[number];

export const OPEN_SPACES_LABELS: Record<OpenSpaces, string> = {
  house: "show 'Your brand here' with the contact email",
  hide: 'hide the space',
};

export function isOpenSpaces(value: unknown): value is OpenSpaces {
  return typeof value === 'string' && (OPEN_SPACES as readonly string[]).includes(value);
}

/** The form: the email as typed, '' for none. */
export interface AdvertisingDraft {
  contact_email: string;
  open_spaces: OpenSpaces;
}

/** The agent's limit on a stored address, as zod's max(254) applies it. */
export const MAX_CONTACT_EMAIL_LENGTH = 254;

// zod 3's email() pattern, which the agent's schema checks the trimmed address with.
const EMAIL_PATTERN = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$/i;

export const NEEDS_CONTACT_EMAIL = "Showing 'Your brand here' needs a contact email.";

export function fromAdvertising(settings: AdvertisingSettings): AdvertisingDraft {
  return { contact_email: settings.contact_email ?? '', open_spaces: settings.open_spaces };
}

export function isAdvertisingDirty(draft: AdvertisingDraft, saved: AdvertisingDraft): boolean {
  return draft.contact_email.trim() !== saved.contact_email.trim() || draft.open_spaces !== saved.open_spaces;
}

/** `ads@` the site's own domain, the address the placeholder and the error suggest. */
export function exampleContactEmail(siteUrl: string | null): string {
  return `ads@${siteHost(siteUrl) ?? 'example.com'}`;
}

function siteHost(siteUrl: string | null): string | null {
  if (!siteUrl || !URL.canParse(siteUrl)) return null;
  return new URL(siteUrl).hostname.replace(/^www\./, '') || null;
}

/** Why the agent would refuse the draft, or null when it would save it. */
export function advertisingProblem(draft: AdvertisingDraft, exampleEmail: string): string | null {
  const email = draft.contact_email.trim();
  if (email === '') return draft.open_spaces === 'house' ? NEEDS_CONTACT_EMAIL : null;
  if (email.length > MAX_CONTACT_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
    return `Enter a full email address, like ${exampleEmail}.`;
  }
  return null;
}

/** What the save bar says when a draft with a problem stops the save. */
export function blockedSaveHint(draft: AdvertisingDraft): string {
  return draft.contact_email.trim() === ''
    ? 'Add a contact email in Advertising, or hide open offer spaces.'
    : 'Fix the contact email in Advertising.';
}

export function advertisingSaveBody(draft: AdvertisingDraft): AdvertisingSettings {
  const email = draft.contact_email.trim();
  return { contact_email: email === '' ? null : email, open_spaces: draft.open_spaces };
}

/** A saved write's line in the save report: live once the rebuild was requested, not yet live when it was not. */
export function advertisingReportLine(reply: Pick<AdvertisingSaveReply, 'rebuild'>): {
  tone: 'ok' | 'warn';
  text: string;
} {
  if (reply.rebuild.dispatched) return { tone: 'ok', text: 'saved - site rebuild requested.' };
  return {
    tone: 'warn',
    text: `saved, but not live yet - the site rebuild request failed: ${reply.rebuild.dispatch_error ?? 'unknown'}.`,
  };
}
