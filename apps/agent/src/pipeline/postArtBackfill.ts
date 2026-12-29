// Art for posts that went up before the art director drew any: a few at a
// time, the post whose event is oldest first, each picture checked like an
// article's and written into that post's frontmatter as its hero.
//
// A post the art director cannot draw for keeps no art and is tried again on
// a later run. The Claude usage hold is passed on: the posts not yet drawn
// wait for the next run.
import { drawPostArt, usesArtDirector, type ArtBrief, type ArtDirectorDeps } from '../agents/artDirector.js';
import { resolvePromptContext } from '../agents/context.js';
import { createLogger } from '../lib/log.js';
import { markdownBlocks } from '../lib/markdownText.js';
import { platformImageModel, UsageTracker } from '../llm/index.js';
import { postsWithoutHero, setPostHero, type PostWithoutHeroRow } from '../tools/contentStore.js';
import { storageConfigured } from '../tools/storage.js';
import { modelFor, STAGE_AGENT } from './runner.js';

const defaultLog = createLogger('post-art-backfill');

/** The outside world the backfill reaches, each defaulting to the real call. */
export interface PostArtBackfillDeps extends ArtDirectorDeps {
  storageConfigured?: () => boolean;
  postsWithoutHero?: typeof postsWithoutHero;
  setPostHero?: typeof setPostHero;
  modelFor?: typeof modelFor;
  platformImageModel?: typeof platformImageModel;
  resolvePromptContext?: typeof resolvePromptContext;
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
  const tracker = new UsageTracker();
  if (!(deps.storageConfigured ?? storageConfigured)()) return { posts: [], tracker };

  const log = deps.log ?? defaultLog;
  const posts = await (deps.postsWithoutHero ?? postsWithoutHero)(platformId, limit);
  if (posts.length === 0) return { posts: [], tracker };
  const [model, imageModel] = await Promise.all([
    (deps.modelFor ?? modelFor)(STAGE_AGENT.image, platformId),
    (deps.platformImageModel ?? platformImageModel)(platformId),
  ]);

  const done: BackfilledPost[] = [];
  for (const post of posts) {
    const ctx = await (deps.resolvePromptContext ?? resolvePromptContext)(platformId, post.edition_id);
    const art = await drawPostArt(ctx, artBriefOfPost(post), model, imageModel, tracker, deps);
    if (art.heroImage) {
      await (deps.setPostHero ?? setPostHero)(platformId, post.slug, { heroImage: art.heroImage, heroAlt: art.heroAlt });
      log.info('post art backfilled', { platform_id: platformId, slug: post.slug });
    }
    done.push({ slug: post.slug, heroImage: art.heroImage, summary: art.summary });
  }
  return { posts: done, tracker };
}
