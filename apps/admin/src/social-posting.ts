/**
 * A site's social posting setup as the Settings tab edits it: which post types
 * and categories are shared, the posting hours, daily limit and gap, and the
 * voice notes and hashtags its captions carry. The rules mirror the agent's own
 * refusals, so a save the agent would refuse is caught under its field first.
 */
import type { SocialPosting, SocialPostingChoices } from './api';
import { plural } from './format.ts';
import type { PlatformInfo } from './platform';

// Mirrors apps/agent/src/distribution/socialPosting.ts (DAILY_LIMIT_MAX,
// MIN_GAP_MAX_MINUTES, VOICE_NOTES_MAX_CHARS, HASHTAGS_MAX and the hashtag and
// voice-note patterns); both sides' tests pin the same literals.
export const DAILY_LIMIT_MAX = 24;
export const MIN_GAP_MAX_MINUTES = 720;
export const VOICE_NOTES_MAX_CHARS = 500;
export const HASHTAGS_MAX = 30;
const HASHTAG = /^[\p{L}\p{N}_]+$/u;
const LINK = /\b(?:https?:\/\/|www\.)\S|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|au|io|co|app|dev|me|info|biz|ly)\b/i;
const MENTION = /(?:^|[^\w@])@\w/;

export type SocialPostingField = keyof SocialPosting;

const FIELDS: readonly SocialPostingField[] = [
  'post_types',
  'categories',
  'time_zone',
  'start_hour',
  'end_hour',
  'daily_limit',
  'min_gap_minutes',
  'voice_notes',
  'hashtags',
  'hashtag_networks',
];

/** The form: numbers and hashtags as typed. */
export interface SocialPostingDraft {
  post_types: string[];
  categories: string[];
  time_zone: string;
  start_hour: number;
  end_hour: number;
  daily_limit: string;
  min_gap_minutes: string;
  voice_notes: string;
  hashtags: string;
  hashtag_networks: string[];
}

/** The hours posting may start at, and end at. */
export const START_HOURS: readonly number[] = Array.from({ length: 24 }, (_, hour) => hour);
export const END_HOURS: readonly number[] = Array.from({ length: 24 }, (_, hour) => hour + 1);

/** An hour on the site's clock: 7 → "07:00", 24 → "24:00". */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

/**
 * The form for what is saved. A choice the site no longer offers (a post type
 * taken out of its profile) is left out, so the next save does not carry it.
 */
export function fromSocialPosting(setting: SocialPosting, choices: SocialPostingChoices): SocialPostingDraft {
  return {
    ...setting,
    post_types: setting.post_types.filter((type) => choices.post_types.includes(type)),
    categories: setting.categories.filter((category) => choices.categories.includes(category)),
    hashtag_networks: setting.hashtag_networks.filter((network) => choices.networks.includes(network)),
    daily_limit: String(setting.daily_limit),
    min_gap_minutes: String(setting.min_gap_minutes),
    hashtags: setting.hashtags.map((tag) => `#${tag}`).join(' '),
  };
}

/** The hashtags as typed, split on spaces and commas, without their '#'. */
export function typedHashtags(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((tag) => tag.replace(/^#/, ''))
    .filter((tag) => tag !== '');
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

export function isSocialPostingDirty(draft: SocialPostingDraft, saved: SocialPostingDraft): boolean {
  return (
    !sameSet(draft.post_types, saved.post_types) ||
    !sameSet(draft.categories, saved.categories) ||
    !sameSet(draft.hashtag_networks, saved.hashtag_networks) ||
    draft.time_zone.trim() !== saved.time_zone.trim() ||
    draft.start_hour !== saved.start_hour ||
    draft.end_hour !== saved.end_hour ||
    draft.daily_limit.trim() !== saved.daily_limit.trim() ||
    draft.min_gap_minutes.trim() !== saved.min_gap_minutes.trim() ||
    draft.voice_notes.trim() !== saved.voice_notes.trim() ||
    typedHashtags(draft.hashtags).join(' ') !== typedHashtags(saved.hashtags).join(' ')
  );
}

function wholeNumberIn(text: string, min: number, max: number): boolean {
  if (!/^\d+$/.test(text.trim())) return false;
  const value = Number(text);
  return value >= min && value <= max;
}

/** Whether the browser knows `zone` as a time zone, as the agent's own check does. */
function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-AU', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Why the agent would refuse each field of the draft; a field it would save has no entry. */
export function socialPostingErrors(draft: SocialPostingDraft): Partial<Record<SocialPostingField, string>> {
  const errors: Partial<Record<SocialPostingField, string>> = {};
  const zone = draft.time_zone.trim();
  if (zone === '' || !isTimeZone(zone)) errors.time_zone = 'Not a time zone. Use a name like Australia/Melbourne.';
  if (draft.start_hour >= draft.end_hour) errors.start_hour = 'Posting has to start before it ends.';
  if (!wholeNumberIn(draft.daily_limit, 1, DAILY_LIMIT_MAX)) {
    errors.daily_limit = `Use a whole number from 1 to ${DAILY_LIMIT_MAX}.`;
  }
  if (!wholeNumberIn(draft.min_gap_minutes, 0, MIN_GAP_MAX_MINUTES)) {
    errors.min_gap_minutes = `Use a whole number of minutes from 0 to ${MIN_GAP_MAX_MINUTES}.`;
  }
  const notes = draft.voice_notes.trim();
  if (notes.length > VOICE_NOTES_MAX_CHARS) {
    errors.voice_notes = `${plural(notes.length - VOICE_NOTES_MAX_CHARS, 'character')} over the ${VOICE_NOTES_MAX_CHARS} limit.`;
  } else if (LINK.test(notes)) {
    errors.voice_notes = 'Leave links out of the voice notes.';
  } else if (MENTION.test(notes)) {
    errors.voice_notes = 'Leave @mentions out of the voice notes.';
  }
  const tags = typedHashtags(draft.hashtags);
  const misfit = tags.find((tag) => !HASHTAG.test(tag));
  if (misfit !== undefined) {
    errors.hashtags = `"${misfit}" does not fit: a hashtag is letters, digits and underscores only.`;
  } else if (new Set(tags).size > HASHTAGS_MAX) {
    errors.hashtags = `At most ${HASHTAGS_MAX} hashtags.`;
  }
  return errors;
}

export function socialPostingSaveBody(draft: SocialPostingDraft): SocialPosting {
  return {
    post_types: draft.post_types,
    categories: draft.categories,
    time_zone: draft.time_zone.trim(),
    start_hour: draft.start_hour,
    end_hour: draft.end_hour,
    daily_limit: Number(draft.daily_limit),
    min_gap_minutes: Number(draft.min_gap_minutes),
    voice_notes: draft.voice_notes.trim(),
    hashtags: [...new Set(typedHashtags(draft.hashtags))],
    hashtag_networks: draft.hashtag_networks,
  };
}

const REFUSED_FIELD = /^([a-z_]+)(?:\.\d+)?: (.+)$/s;

/** The field an agent refusal names, with what it said as a sentence; null when it names none. */
export function socialPostingRefusal(refusal: string): { field: SocialPostingField; message: string } | null {
  const match = REFUSED_FIELD.exec(refusal.trim());
  const field = FIELDS.find((candidate) => candidate === match?.[1]);
  if (!match || !field) return null;
  const said = match[2].trim();
  const sentence = said.charAt(0).toUpperCase() + said.slice(1);
  return { field, message: /[.!?]$/.test(sentence) ? sentence : `${sentence}.` };
}

/** A post type as the panel shows it: 'roundup' → "Roundup". */
export function postTypeLabel(postType: string): string {
  return postType.charAt(0).toUpperCase() + postType.slice(1);
}

/** `values` with `value` ticked or not, in the order the site offers its choices. */
export function toggleChoice(values: readonly string[], value: string, on: boolean, order: readonly string[]): string[] {
  const next = on ? [...values, value] : values.filter((existing) => existing !== value);
  return order.filter((choice) => next.includes(choice));
}

/** Whether the site's posting waits on gambling rules for social posts, so its setup says so. */
export function postingAwaitsGamblingRules(platform: Pick<PlatformInfo, 'monetisation'>): boolean {
  return platform.monetisation === 'betting';
}
