import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SocialPosting, SocialPostingChoices } from './api.ts';
import {
  DAILY_LIMIT_MAX,
  END_HOURS,
  fromSocialPosting,
  HASHTAGS_MAX,
  hourLabel,
  isSocialPostingDirty,
  MIN_GAP_MAX_MINUTES,
  postingAwaitsGamblingRules,
  postTypeLabel,
  socialPostingErrors,
  socialPostingRefusal,
  socialPostingSaveBody,
  START_HOURS,
  toggleChoice,
  VOICE_NOTES_MAX_CHARS,
  type SocialPostingDraft,
} from './social-posting.ts';

const SAVED: SocialPosting = {
  post_types: ['article', 'guide'],
  categories: ['Tech', 'Home'],
  time_zone: 'Australia/Melbourne',
  start_hour: 7,
  end_hour: 21,
  daily_limit: 4,
  min_gap_minutes: 90,
  voice_notes: '',
  hashtags: ['deals'],
  hashtag_networks: ['instagram'],
};
const CHOICES: SocialPostingChoices = {
  post_types: ['article', 'guide', 'roundup'],
  categories: ['Tech', 'Home', 'Garden'],
  networks: ['facebook', 'instagram'],
};
const saved = fromSocialPosting(SAVED, CHOICES);
const draft = (patch: Partial<SocialPostingDraft>): SocialPostingDraft => ({ ...saved, ...patch });

// The same literals as apps/agent/src/distribution/socialPosting.test.ts, which
// pins the agent's copy this form mirrors.
const LIMITS = { DAILY_LIMIT_MAX: 24, MIN_GAP_MAX_MINUTES: 720, VOICE_NOTES_MAX_CHARS: 500, HASHTAGS_MAX: 30 };
const VOICE_NOTE_EXAMPLES: Array<[string, 'link' | 'mention' | null]> = [
  ['See https://example.org for tone', 'link'],
  ['Like sleekdrops.com.au does', 'link'],
  ['Ask hello@shop.com', 'link'],
  ['Write like @someone', 'mention'],
  ['Plain and dry. Lead with the one thing it found.', null],
];
const HASHTAG_EXAMPLES: Array<[string, boolean]> = [
  ['Tech_2026', true],
  ['café', true],
  ['not-ok', false],
  ['deals!', false],
];

test('the limits match the ones the agent refuses a save over', () => {
  assert.deepEqual({ DAILY_LIMIT_MAX, MIN_GAP_MAX_MINUTES, VOICE_NOTES_MAX_CHARS, HASHTAGS_MAX }, LIMITS);
});

test('voice notes with a link or an @mention are marked as the agent refuses them', () => {
  const expected = { link: /links/, mention: /@mentions/ };
  for (const [notes, refused] of VOICE_NOTE_EXAMPLES) {
    const marked = socialPostingErrors(draft({ voice_notes: notes })).voice_notes;
    if (refused === null) assert.equal(marked, undefined, notes);
    else assert.match(marked ?? '', expected[refused], notes);
  }
});

test('a hashtag is accepted or marked as the agent decides', () => {
  for (const [tag, accepted] of HASHTAG_EXAMPLES) {
    const marked = socialPostingErrors(draft({ hashtags: `#${tag}` })).hashtags;
    assert.equal(marked === undefined, accepted, tag);
  }
});

test('a post type reads with a capital first letter', () => {
  assert.equal(postTypeLabel('roundup'), 'Roundup');
});

test('posting hours run from 00:00 to 24:00 on the hour', () => {
  assert.equal(START_HOURS[0], 0);
  assert.equal(START_HOURS.at(-1), 23);
  assert.equal(END_HOURS[0], 1);
  assert.equal(END_HOURS.at(-1), 24);
  assert.equal(hourLabel(7), '07:00');
  assert.equal(hourLabel(24), '24:00');
});

test('the form shows what is saved, numbers and hashtags as text', () => {
  assert.equal(saved.daily_limit, '4');
  assert.equal(saved.min_gap_minutes, '90');
  assert.equal(saved.hashtags, '#deals');
  assert.deepEqual(saved.post_types, ['article', 'guide']);
});

test('a saved choice the site no longer offers is left out of the form', () => {
  const form = fromSocialPosting(
    { ...SAVED, post_types: ['article', 'review'], categories: ['Tech', 'Toys'], hashtag_networks: ['tiktok'] },
    CHOICES,
  );
  assert.deepEqual(form.post_types, ['article']);
  assert.deepEqual(form.categories, ['Tech']);
  assert.deepEqual(form.hashtag_networks, []);
});

test('the form is unsaved only when what would be sent differs', () => {
  assert.equal(isSocialPostingDirty(saved, saved), false);
  assert.equal(isSocialPostingDirty(draft({ post_types: ['guide', 'article'] }), saved), false, 'order alone');
  assert.equal(isSocialPostingDirty(draft({ hashtags: ' deals ' }), saved), false, 'the # and spaces alone');
  assert.equal(isSocialPostingDirty(draft({ daily_limit: '4 ' }), saved), false);
  assert.equal(isSocialPostingDirty(draft({ categories: ['Tech'] }), saved), true);
  assert.equal(isSocialPostingDirty(draft({ end_hour: 22 }), saved), true);
  assert.equal(isSocialPostingDirty(draft({ voice_notes: 'Dry, plain.' }), saved), true);
  assert.equal(isSocialPostingDirty(draft({ hashtags: '#deals #tech' }), saved), true);
});

test('a setup the agent would save has no field errors', () => {
  assert.deepEqual(socialPostingErrors(saved), {});
  assert.deepEqual(
    socialPostingErrors(
      draft({ start_hour: 0, end_hour: 24, daily_limit: '24', min_gap_minutes: '0', voice_notes: 'x'.repeat(500) }),
    ),
    {},
  );
  assert.deepEqual(socialPostingErrors(draft({ daily_limit: '1', min_gap_minutes: '720', time_zone: 'UTC' })), {});
});

test('each field the agent would refuse is marked before anything is sent', () => {
  const cases: [Partial<SocialPostingDraft>, keyof SocialPostingDraft, RegExp][] = [
    [{ time_zone: 'Mars/Olympus' }, 'time_zone', /Not a time zone/],
    [{ time_zone: ' ' }, 'time_zone', /Not a time zone/],
    [{ start_hour: 21, end_hour: 21 }, 'start_hour', /start before it ends/],
    [{ daily_limit: '0' }, 'daily_limit', /1 to 24/],
    [{ daily_limit: '25' }, 'daily_limit', /1 to 24/],
    [{ daily_limit: '2.5' }, 'daily_limit', /whole number/],
    [{ daily_limit: '' }, 'daily_limit', /whole number/],
    [{ min_gap_minutes: '721' }, 'min_gap_minutes', /0 to 720/],
    [{ min_gap_minutes: '-5' }, 'min_gap_minutes', /0 to 720/],
    [{ voice_notes: 'x'.repeat(502) }, 'voice_notes', /^2 characters over the 500 limit\.$/],
    [{ hashtags: '#good #not-ok' }, 'hashtags', /"not-ok" does not fit/],
    [{ hashtags: Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' ') }, 'hashtags', /At most 30/],
  ];
  for (const [patch, field, message] of cases) {
    const errors = socialPostingErrors(draft(patch));
    assert.match(errors[field] ?? '', message, `${JSON.stringify(patch)} marks ${field}`);
    assert.equal(Object.keys(errors).length, 1, `${JSON.stringify(patch)} marks only ${field}`);
  }
});

test('the save body carries numbers, and hashtags without their # once each', () => {
  assert.deepEqual(
    socialPostingSaveBody(
      draft({ daily_limit: '6', min_gap_minutes: '30', voice_notes: '  Warm. ', hashtags: '#deals, tech #deals' }),
    ),
    { ...SAVED, daily_limit: 6, min_gap_minutes: 30, voice_notes: 'Warm.', hashtags: ['deals', 'tech'] },
  );
});

test("the agent's refusal is shown under the field it names", () => {
  assert.deepEqual(socialPostingRefusal('daily_limit: must be a whole number from 1 to 24'), {
    field: 'daily_limit',
    message: 'Must be a whole number from 1 to 24.',
  });
  assert.deepEqual(socialPostingRefusal('post_types.1: not a post type this site publishes'), {
    field: 'post_types',
    message: 'Not a post type this site publishes.',
  });
  assert.equal(socialPostingRefusal('platform not found'), null);
  assert.equal(socialPostingRefusal('colour: not a field'), null);
});

test('ticking a choice keeps the order the site offers them in', () => {
  const order = CHOICES.post_types;
  assert.deepEqual(toggleChoice(['roundup'], 'article', true, order), ['article', 'roundup']);
  assert.deepEqual(toggleChoice(['article', 'roundup'], 'article', false, order), ['roundup']);
  assert.deepEqual(toggleChoice(['article'], 'article', true, order), ['article']);
});

test('only a betting site says its posting waits on gambling rules', () => {
  assert.equal(postingAwaitsGamblingRules({ monetisation: 'betting' }), true);
  assert.equal(postingAwaitsGamblingRules({ monetisation: 'amazon' }), false);
});
