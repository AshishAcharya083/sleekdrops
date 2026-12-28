// Each site's social posting setup: what it shares, when it posts and how its
// captions read. One `social_posting` row per platform in `settings`; a site
// that has never saved one reads as the defaults below, which post everything
// the site publishes, inside 07:00-21:00 Melbourne time.
//
// The choices a save is checked against are the site's own: its post types and
// categories come from its brand profile, and a network is one the channel
// specs know the shape of. Nothing here names a brand or a network.
import { z } from 'zod';
import { canonicalTimeZone } from '../content/contract.js';
import { getSetting, mergeSetting } from '../db/pool.js';
import { describeIssue } from '../lib/inputIssue.js';
import type { Platform } from '../platform/types.js';
import { registeredProviders } from './providers.js';
import { CHANNEL_SPECS } from './render/channels.js';

/** The settings key of a platform's social posting setup. */
export const SOCIAL_POSTING_SETTING = 'social_posting';

export interface SocialPosting {
  /** The post types that are shared. An article of any other type is not queued. */
  post_types: string[];
  /** The categories that are shared. */
  categories: string[];
  /** The IANA zone the posting hours are read in. */
  time_zone: string;
  /** The first hour (0-23) a post may go out, on the clocks of `time_zone`. */
  start_hour: number;
  /** The hour (1-24) posting stops; a post at this hour waits for the next day. */
  end_hour: number;
  /** Posts one account may make on one local day. */
  daily_limit: number;
  /** The least time between two posts on one account. */
  min_gap_minutes: number;
  /** How the site's captions should sound. Tone only. */
  voice_notes: string;
  /** Tags appended to a caption, without the '#'. */
  hashtags: string[];
  /** The networks the hashtags go on. */
  hashtag_networks: string[];
}

/** What a site may pick from. */
export interface SocialPostingChoices {
  post_types: string[];
  categories: string[];
  networks: string[];
}

export const DEFAULT_POSTING_TIME_ZONE = 'Australia/Melbourne';
// Mirrors apps/admin/src/social-posting.ts (DAILY_LIMIT_MAX, MIN_GAP_MAX_MINUTES,
// VOICE_NOTES_MAX_CHARS, HASHTAGS_MAX and the LINK, MENTION and HASHTAG
// patterns); both sides' tests pin the same literal examples.
export const DAILY_LIMIT_MAX = 24;
export const MIN_GAP_MAX_MINUTES = 720;
export const VOICE_NOTES_MAX_CHARS = 500;
export const HASHTAGS_MAX = 30;

export const SOCIAL_POSTING_BODY_ERROR = 'send the whole setup as a JSON object';
export const TIME_ZONE_ERROR = 'not a time zone - use a name like Australia/Melbourne';
export const POSTING_HOURS_ERROR = 'posting must start before it ends';
export const DAILY_LIMIT_ERROR = `must be a whole number from 1 to ${DAILY_LIMIT_MAX}`;
export const MIN_GAP_ERROR = `must be a whole number of minutes from 0 to ${MIN_GAP_MAX_MINUTES}`;
export const VOICE_NOTES_LENGTH_ERROR = `must be at most ${VOICE_NOTES_MAX_CHARS} characters`;
export const VOICE_NOTES_LINK_ERROR = 'must not contain a link';
export const VOICE_NOTES_MENTION_ERROR = 'must not contain an @mention';
export const HASHTAG_ERROR = 'a hashtag is letters, digits and underscores only';
export const HASHTAGS_COUNT_ERROR = `at most ${HASHTAGS_MAX} hashtags`;
export const UNKNOWN_POST_TYPE_ERROR = 'not a post type this site publishes';
export const UNKNOWN_CATEGORY_ERROR = 'not a category of this site';
export const UNKNOWN_NETWORK_ERROR = 'not a network posts can be shaped for';

/** A social posting save the operator can correct, with the status it answers. */
export class SocialPostingError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = 'SocialPostingError';
  }
}

/** Every network a hashtag choice may name: the ones a channel spec describes. */
const SPEC_NETWORKS: readonly string[] = CHANNEL_SPECS.map((spec) => spec.name);

/** A site that has never saved its setup: everything it publishes, 07:00-21:00 Melbourne, 4 a day, 90 minutes apart. */
export function defaultSocialPosting(platform: Pick<Platform, 'postTypes' | 'categories'>): SocialPosting {
  return {
    post_types: [...platform.postTypes],
    categories: [...platform.categories],
    time_zone: DEFAULT_POSTING_TIME_ZONE,
    start_hour: 7,
    end_hour: 21,
    daily_limit: 4,
    min_gap_minutes: 90,
    voice_notes: '',
    hashtags: [],
    hashtag_networks: ['instagram'],
  };
}

/**
 * The networks the panel offers hashtags on: those posts can go out on today,
 * and any the site already chose.
 */
export function socialPostingChoices(
  platform: Pick<Platform, 'postTypes' | 'categories'>,
  setting: Pick<SocialPosting, 'hashtag_networks'>,
): SocialPostingChoices {
  const offered = new Set([...registeredProviders(), ...setting.hashtag_networks]);
  return {
    post_types: [...platform.postTypes],
    categories: [...platform.categories],
    networks: SPEC_NETWORKS.filter((network) => offered.has(network)),
  };
}

/** A web address in any of the forms a caption would turn into a link. */
const LINK = /\b(?:https?:\/\/|www\.)\S|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|au|io|co|app|dev|me|info|biz|ly)\b/i;
/** An @ opening a word, as a network reads a mention. */
const MENTION = /(?:^|[^\w@])@\w/;
const HASHTAG = /^[\p{L}\p{N}_]+$/u;

const hourSchema = (max: number) => z.number().int().min(0).max(max);

/** The fields that stand without knowing the site. */
const baseSchema = z.object(
  {
    post_types: z.array(z.string()),
    categories: z.array(z.string()),
    time_zone: z
      .string()
      .trim()
      .transform((value, ctx) => {
        const zone = canonicalTimeZone(value);
        if (zone === null) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: TIME_ZONE_ERROR });
          return z.NEVER;
        }
        return zone;
      }),
    start_hour: hourSchema(23),
    end_hour: hourSchema(24).refine((hour) => hour >= 1, { message: 'must be from 1 to 24' }),
    daily_limit: z.number({ message: DAILY_LIMIT_ERROR }).int(DAILY_LIMIT_ERROR).min(1, DAILY_LIMIT_ERROR).max(DAILY_LIMIT_MAX, DAILY_LIMIT_ERROR),
    min_gap_minutes: z
      .number({ message: MIN_GAP_ERROR })
      .int(MIN_GAP_ERROR)
      .min(0, MIN_GAP_ERROR)
      .max(MIN_GAP_MAX_MINUTES, MIN_GAP_ERROR),
    voice_notes: z
      .string()
      .trim()
      .max(VOICE_NOTES_MAX_CHARS, VOICE_NOTES_LENGTH_ERROR)
      .refine((notes) => !LINK.test(notes), { message: VOICE_NOTES_LINK_ERROR })
      .refine((notes) => !MENTION.test(notes), { message: VOICE_NOTES_MENTION_ERROR }),
    hashtags: z
      .array(
        z
          .string()
          .trim()
          .transform((tag) => tag.replace(/^#/, ''))
          .refine((tag) => HASHTAG.test(tag), { message: HASHTAG_ERROR }),
      )
      .max(HASHTAGS_MAX, HASHTAGS_COUNT_ERROR)
      .transform((tags) => [...new Set(tags)]),
    hashtag_networks: z.array(z.string()),
  },
  { message: SOCIAL_POSTING_BODY_ERROR },
);

function memberOf(allowed: readonly string[], message: string) {
  return (values: readonly string[], ctx: z.RefinementCtx, field: keyof SocialPosting) => {
    values.forEach((value, index) => {
      if (!allowed.includes(value)) ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [field, index] });
    });
  };
}

function updateSchema(platform: Pick<Platform, 'postTypes' | 'categories'>) {
  const postTypes = memberOf(platform.postTypes, UNKNOWN_POST_TYPE_ERROR);
  const categories = memberOf(platform.categories, UNKNOWN_CATEGORY_ERROR);
  const networks = memberOf(SPEC_NETWORKS, UNKNOWN_NETWORK_ERROR);
  return baseSchema.strict().superRefine((setting, ctx) => {
    postTypes(setting.post_types, ctx, 'post_types');
    categories(setting.categories, ctx, 'categories');
    networks(setting.hashtag_networks, ctx, 'hashtag_networks');
    if (setting.start_hour >= setting.end_hour) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: POSTING_HOURS_ERROR, path: ['start_hour'] });
    }
  });
}

/** A PUT body: every field, checked against the site's own choices. */
export function parseSocialPostingUpdate(
  body: unknown,
  platform: Pick<Platform, 'postTypes' | 'categories'>,
): SocialPosting {
  const result = updateSchema(platform).safeParse(body);
  if (!result.success) throw new SocialPostingError(describeIssue('', result.error.issues[0]));
  return result.data;
}

/**
 * The site's setup, every field it never saved read as the default. A stored
 * value that no longer parses is a broken row, not a preference: it throws.
 */
export async function socialPostingFor(
  platform: Pick<Platform, 'id' | 'postTypes' | 'categories'>,
): Promise<SocialPosting> {
  const stored = await getSetting<unknown>(platform.id, SOCIAL_POSTING_SETTING, null);
  const defaults = defaultSocialPosting(platform);
  if (stored === null) return defaults;
  const parsed = baseSchema.partial().safeParse(stored);
  if (!parsed.success) {
    throw new Error(
      `the ${SOCIAL_POSTING_SETTING} setting of ${platform.id} is unreadable: ${describeIssue('', parsed.error.issues[0])}`,
    );
  }
  return { ...defaults, ...parsed.data };
}

/** Save the site's setup over whatever it had. */
export async function saveSocialPosting(platformId: string, setting: SocialPosting): Promise<SocialPosting> {
  await mergeSetting(platformId, SOCIAL_POSTING_SETTING, { ...setting }, []);
  return setting;
}

/** The article fields a site's setup filters on. */
export const SOCIAL_POSTING_FILTERS = ['post_type', 'category'] as const;

export type SocialPostingFilter = (typeof SOCIAL_POSTING_FILTERS)[number];

export function isSocialPostingFilter(value: unknown): value is SocialPostingFilter {
  return typeof value === 'string' && (SOCIAL_POSTING_FILTERS as readonly string[]).includes(value);
}

/** Why an article is not shared on the site's channels. */
export interface SocialPostingSkip {
  field: SocialPostingFilter;
  value: string;
}

/** The skip for an article the setup leaves out, or null when it is shared. */
export function socialPostingSkip(
  setting: Pick<SocialPosting, 'post_types' | 'categories'>,
  article: { post_type: string; category: string },
): SocialPostingSkip | null {
  if (!setting.post_types.includes(article.post_type)) return { field: 'post_type', value: article.post_type };
  if (!setting.categories.includes(article.category)) return { field: 'category', value: article.category };
  return null;
}
