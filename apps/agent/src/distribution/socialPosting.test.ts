import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  DAILY_LIMIT_ERROR,
  DAILY_LIMIT_MAX,
  HASHTAGS_MAX,
  MIN_GAP_MAX_MINUTES,
  VOICE_NOTES_MAX_CHARS,
  defaultSocialPosting,
  HASHTAG_ERROR,
  HASHTAGS_COUNT_ERROR,
  MIN_GAP_ERROR,
  parseSocialPostingUpdate,
  POSTING_HOURS_ERROR,
  SOCIAL_POSTING_BODY_ERROR,
  socialPostingSkip,
  SocialPostingError,
  TIME_ZONE_ERROR,
  UNKNOWN_CATEGORY_ERROR,
  UNKNOWN_NETWORK_ERROR,
  UNKNOWN_POST_TYPE_ERROR,
  VOICE_NOTES_LENGTH_ERROR,
  VOICE_NOTES_LINK_ERROR,
  VOICE_NOTES_MENTION_ERROR,
} = await import('./socialPosting.js');

// The same literals as apps/admin/src/social-posting.test.ts, which pins the
// admin form's mirrored copy.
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

test('the limits match the ones the admin form checks before it saves', () => {
  assert.deepEqual({ DAILY_LIMIT_MAX, MIN_GAP_MAX_MINUTES, VOICE_NOTES_MAX_CHARS, HASHTAGS_MAX }, LIMITS);
});

const SITE = { postTypes: ['article', 'guide', 'roundup'], categories: ['Tech', 'Home'] };

const VALID = {
  post_types: ['guide'],
  categories: ['Tech', 'Home'],
  time_zone: 'Australia/Sydney',
  start_hour: 8,
  end_hour: 20,
  daily_limit: 3,
  min_gap_minutes: 120,
  voice_notes: 'Plain and dry. Lead with the one thing the guide found.',
  hashtags: ['sleekdrops', 'buying_guide'],
  hashtag_networks: ['instagram', 'facebook'],
};

/** The refusal a body with `fields` changed gets. */
function refusal(fields: Record<string, unknown>): string {
  try {
    parseSocialPostingUpdate({ ...VALID, ...fields }, SITE);
  } catch (err) {
    assert.ok(err instanceof SocialPostingError);
    assert.equal(err.status, 400);
    return err.message;
  }
  assert.fail('the body was saved');
}

test('a site that never saved its setup posts everything it publishes, 07:00-21:00 Melbourne, 4 a day, 90 minutes apart', () => {
  assert.deepEqual(defaultSocialPosting(SITE), {
    post_types: ['article', 'guide', 'roundup'],
    categories: ['Tech', 'Home'],
    time_zone: 'Australia/Melbourne',
    start_hour: 7,
    end_hour: 21,
    daily_limit: 4,
    min_gap_minutes: 90,
    voice_notes: '',
    hashtags: [],
    hashtag_networks: ['instagram'],
  });
});

test('a complete setup saves as sent', () => {
  assert.deepEqual(parseSocialPostingUpdate(VALID, SITE), VALID);
});

test('a hashtag may be typed with its # and is stored without it, once', () => {
  const saved = parseSocialPostingUpdate({ ...VALID, hashtags: ['#deals', 'deals', ' #Tech_2026 '] }, SITE);
  assert.deepEqual(saved.hashtags, ['deals', 'Tech_2026']);
});

test('a time zone is stored under its canonical name', () => {
  assert.equal(parseSocialPostingUpdate({ ...VALID, time_zone: 'australia/melbourne' }, SITE).time_zone, 'Australia/Melbourne');
});

test('each refused field is named in the refusal', () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ time_zone: 'Australia/Sidney' }, `time_zone: ${TIME_ZONE_ERROR}`],
    [{ start_hour: 20, end_hour: 20 }, `start_hour: ${POSTING_HOURS_ERROR}`],
    [{ start_hour: 21, end_hour: 7 }, `start_hour: ${POSTING_HOURS_ERROR}`],
    [{ daily_limit: 0 }, `daily_limit: ${DAILY_LIMIT_ERROR}`],
    [{ daily_limit: 25 }, `daily_limit: ${DAILY_LIMIT_ERROR}`],
    [{ daily_limit: 2.5 }, `daily_limit: ${DAILY_LIMIT_ERROR}`],
    [{ min_gap_minutes: -1 }, `min_gap_minutes: ${MIN_GAP_ERROR}`],
    [{ min_gap_minutes: 721 }, `min_gap_minutes: ${MIN_GAP_ERROR}`],
    [{ voice_notes: 'a'.repeat(501) }, `voice_notes: ${VOICE_NOTES_LENGTH_ERROR}`],
    [{ hashtags: ['best deals'] }, `hashtags.0: ${HASHTAG_ERROR}`],
    [{ hashtags: ['ok', 'aussie-deals'] }, `hashtags.1: ${HASHTAG_ERROR}`],
    [{ hashtags: Array.from({ length: 31 }, (_, n) => `tag${n}`) }, `hashtags: ${HASHTAGS_COUNT_ERROR}`],
    [{ post_types: ['guide', 'preview'] }, `post_types.1: ${UNKNOWN_POST_TYPE_ERROR}`],
    [{ categories: ['Football'] }, `categories.0: ${UNKNOWN_CATEGORY_ERROR}`],
    [{ hashtag_networks: ['tiktok'] }, `hashtag_networks.0: ${UNKNOWN_NETWORK_ERROR}`],
  ];
  for (const [fields, expected] of cases) assert.equal(refusal(fields), expected, JSON.stringify(fields));
});

test('voice notes with a link or an @mention are refused as the admin form refuses them', () => {
  const expected = { link: `voice_notes: ${VOICE_NOTES_LINK_ERROR}`, mention: `voice_notes: ${VOICE_NOTES_MENTION_ERROR}` };
  for (const [notes, refused] of VOICE_NOTE_EXAMPLES) {
    if (refused === null) assert.equal(parseSocialPostingUpdate({ ...VALID, voice_notes: notes }, SITE).voice_notes, notes);
    else assert.equal(refusal({ voice_notes: notes }), expected[refused], notes);
  }
});

test('a hashtag is accepted or refused as the admin form decides', () => {
  for (const [tag, accepted] of HASHTAG_EXAMPLES) {
    if (accepted) assert.deepEqual(parseSocialPostingUpdate({ ...VALID, hashtags: [tag] }, SITE).hashtags, [tag]);
    else assert.equal(refusal({ hashtags: [tag] }), `hashtags.0: ${HASHTAG_ERROR}`, tag);
  }
});

test('a body that is not an object is refused as a whole', () => {
  assert.throws(() => parseSocialPostingUpdate(null, SITE), { message: SOCIAL_POSTING_BODY_ERROR });
});

test('the limits themselves are allowed', () => {
  const saved = parseSocialPostingUpdate(
    { ...VALID, start_hour: 0, end_hour: 24, daily_limit: 24, min_gap_minutes: 0, voice_notes: 'a'.repeat(500) },
    SITE,
  );
  assert.equal(saved.daily_limit, 24);
  assert.equal(parseSocialPostingUpdate({ ...VALID, daily_limit: 1, min_gap_minutes: 720 }, SITE).min_gap_minutes, 720);
});

test('a body missing a field or carrying an unknown one is refused', () => {
  const { voice_notes: _omitted, ...missing } = VALID;
  assert.throws(() => parseSocialPostingUpdate(missing, SITE), SocialPostingError);
  assert.throws(() => parseSocialPostingUpdate({ ...VALID, disclosure: '' }, SITE), /not editable/);
  assert.throws(() => parseSocialPostingUpdate(null, SITE), SocialPostingError);
});

test('an article is skipped when its post type or its category is not selected', () => {
  const setting = { post_types: ['guide'], categories: ['Tech'] };
  assert.equal(socialPostingSkip(setting, { post_type: 'guide', category: 'Tech' }), null);
  assert.deepEqual(socialPostingSkip(setting, { post_type: 'roundup', category: 'Tech' }), {
    field: 'post_type',
    value: 'roundup',
  });
  assert.deepEqual(socialPostingSkip(setting, { post_type: 'guide', category: 'Home' }), {
    field: 'category',
    value: 'Home',
  });
});
