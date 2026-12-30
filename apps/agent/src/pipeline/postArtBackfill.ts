// Art for posts that went up before the art director drew any: a few at a
// time, the post whose event is oldest first, each picture checked like an
// article's and written into that post's frontmatter as its hero.
//
// A post the art director cannot draw for keeps no art, and the try is
// recorded: the posts never tried go first, and a failed one is tried again
// only POST_ART_RETRY_AFTER_HOURS later, so it never holds up the rest. The
// Claude usage hold is passed on: the posts not yet drawn wait for the next
// run.
import { drawPostArt, usesArtDirector, type ArtBrief, type ArtDirectorDeps } from '../agents/artDirector.js';
import { resolvePromptContext, type PromptContext } from '../agents/context.js';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger, type Logger } from '../lib/log.js';
import { markdownBlocks } from '../lib/markdownText.js';
import { platformImageModel, UsageTracker } from '../llm/index.js';
import { postsWithoutHero, recordPostArtAttempt, setPostHero, type PostWithoutHeroRow } from '../tools/contentStore.js';
import { storageConfigured } from '../tools/storage.js';
import { modelFor, STAGE_AGENT } from './runner.js';

const defaultLog = createLogger('post-art-backfill');

/** How long a post whose art failed waits before it is tried again. */
export const POST_ART_RETRY_AFTER_HOURS = 24;

/** The outside world the backfill reaches, each defaulting to the real call. */
export interface PostArtBackfillDeps extends ArtDirectorDeps {
  storageConfigured?: () => boolean;
  postsWithoutHero?: typeof postsWithoutHero;
  setPostHero?: typeof setPostHero;
  recordPostArtAttempt?: typeof recordPostArtAttempt;
  modelFor?: typeof modelFor;
  platformImageModel?: typeof platformImageModel;
  resolvePromptContext?: typeof resolvePromptContext;
  now?: () => Date;
  /** Where the run's model work is counted; a fresh one unless given, so a caller still has it when the run throws. */
  tracker?: UsageTracker;
}

/** What one post came to. */
export interface BackfilledPost {
  slug: string;
  /** The stored picture's URL, or null when the post still has no art. */
  heroImage: string | null;
  summary: string;
}

export interface PostArtBackfill {
  posts: BackfilledPost[];
  /** The model work the run took, for its caller to bill. */
  tracker: UsageTracker;
}

/** A post on the site as the art director reads it: its sections are the body's second-level headings. */
function artBriefOfPost(post: PostWithoutHeroRow): ArtBrief {
  return {
    slug: post.slug,
    title: post.title,
    dek: post.dek,
    sport: post.category,
    sections: markdownBlocks(post.body_md.split('\n'))
      .filter(({ kind, level }) => kind === 'heading' && level === 2)
      .map(({ text }) => text),
    eventStartsAt: post.event_starts_at,
    articleId: null,
  };
}

/** Give up to `limit` of a platform's published posts that have no art theirs, one after another. */
export async function backfillPostArt(
  platformId: string,
  limit: number,
  deps: PostArtBackfillDeps = {},
): Promise<PostArtBackfill> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`a backfill draws for 1 post or more, not ${limit}`);
  if (!usesArtDirector(platformId)) throw new Error(`${platformId} has no art direction, so its posts get no drawn art`);
  const tracker = deps.tracker ?? new UsageTracker();
  const log = deps.log ?? defaultLog;
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const durationMs = (): number => now().getTime() - startedAt.getTime();
  if (!(deps.storageConfigured ?? storageConfigured)()) {
    log.warn('post art backfill has no storage to put pictures in', {
      operation: 'post_art_backfill',
      outcome: 'refused',
      platform_id: platformId,
    });
    return { posts: [], tracker };
  }

  let posts: PostWithoutHeroRow[];
  try {
    posts = await (deps.postsWithoutHero ?? postsWithoutHero)(platformId, limit, POST_ART_RETRY_AFTER_HOURS);
  } catch (err) {
    log.error('post art backfill could not read the posts without art', {
      operation: 'post_art_backfill',
      outcome: 'failed',
      platform_id: platformId,
      duration_ms: durationMs(),
      ...errorLogFields(err),
    });
    throw err;
  }

  const done: BackfilledPost[] = [];
  if (posts.length > 0) {
    const [model, imageModel] = await Promise.all([
      (deps.modelFor ?? modelFor)(STAGE_AGENT.image, platformId),
      (deps.platformImageModel ?? platformImageModel)(platformId),
    ]);
    for (const post of posts) done.push(await backfillPost(platformId, post, model, imageModel, tracker, deps, log));
  }

  log.info('post art backfill finished', {
    operation: 'post_art_backfill',
    outcome: 'ok',
    platform_id: platformId,
    posts_drawn: done.filter(({ heroImage }) => heroImage !== null).length,
    posts_without_art: done.filter(({ heroImage }) => heroImage === null).length,
    duration_ms: durationMs(),
  });
  return { posts: done, tracker };
}

/** One post's art. A post left without art has the try recorded, so it waits its turn behind the posts not yet tried. */
async function backfillPost(
  platformId: string,
  post: PostWithoutHeroRow,
  model: string,
  imageModel: Awaited<ReturnType<typeof platformImageModel>>,
  tracker: UsageTracker,
  deps: PostArtBackfillDeps,
  log: Logger,
): Promise<BackfilledPost> {
  const drawn = await drawForPost(platformId, post, model, imageModel, tracker, deps, log);
  if (drawn.heroImage === null) await (deps.recordPostArtAttempt ?? recordPostArtAttempt)(platformId, post.slug);
  return drawn;
}

/** A failed context lookup or hero write leaves the post without art, like a drawing that failed. */
async function drawForPost(
  platformId: string,
  post: PostWithoutHeroRow,
  model: string,
  imageModel: Awaited<ReturnType<typeof platformImageModel>>,
  tracker: UsageTracker,
  deps: PostArtBackfillDeps,
  log: Logger,
): Promise<BackfilledPost> {
  const failed = (err: unknown, summary: string): BackfilledPost => {
    log.error('post art backfill could not give a post its art', {
      operation: 'post_art_backfill',
      outcome: 'failed',
      platform_id: platformId,
      slug: post.slug,
      ...errorLogFields(err),
    });
    return { slug: post.slug, heroImage: null, summary };
  };
  let ctx: PromptContext;
  try {
    ctx = await (deps.resolvePromptContext ?? resolvePromptContext)(platformId, post.edition_id);
  } catch (err) {
    return failed(err, 'no art: the post\'s site context could not be read');
  }
  const art = await drawPostArt(ctx, artBriefOfPost(post), model, imageModel, tracker, deps);
  if (!art.heroImage) return { slug: post.slug, heroImage: null, summary: art.summary };
  try {
    await (deps.setPostHero ?? setPostHero)(platformId, post.slug, { heroImage: art.heroImage, heroAlt: art.heroAlt });
  } catch (err) {
    return failed(err, 'no art: the picture could not be written into the post');
  }
  log.info('post art backfilled', { platform_id: platformId, slug: post.slug });
  return { slug: post.slug, heroImage: art.heroImage, summary: art.summary };
}
