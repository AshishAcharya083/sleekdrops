// Art director - gives every post on a site that draws its own art a picture
// of its own, in the site's one house style:
//   1. CONCEPT: the model reads the article and writes one scene to draw, and
//      its alt text, steering away from the concepts on the latest posts.
//   2. DRAW: the platform's image model draws it in the house style, falling
//      back to Nano Banana once (generateImageWithFallback).
//   3. CHECK: a vision check holds the drawing to the platform's bans. A
//      drawing turned down is drawn once more, told why, then given up on.
// The accepted picture is uploaded to our own bucket under the platform's
// folder, and its URL and an alt text labelled as an AI illustration go back
// as the post's hero.
//
// Like the image stage it serves, it degrades, never blocks: any failure but
// the Claude usage hold, which is passed on for the stage to wait out, comes
// back as no art, with a summary and one warn line saying why.
import { z } from 'zod';
import { toJpeg, type JpegFit } from '../distribution/render/jpeg.js';
import { isClaudeUsageHold } from '../llm/claudeUsage.js';
import {
  generateImageWithFallback,
  imageMadeBy,
  type GeneratedImage,
  type ImageGenerator,
  type MadeImage,
} from '../llm/genai.js';
import { chatJson, schemaCheck, type ImageModel, type UsageTracker } from '../llm/index.js';
import { shapeOf } from '../llm/replyShape.js';
import { KIB_BYTES } from '../lib/byteUnits.js';
import { errorLogFields, errorText } from '../lib/errorText.js';
import { excerpt } from '../lib/excerpt.js';
import { createLogger, type Logger } from '../lib/log.js';
import { PUNTERGANG_ART_BANS, PUNTERGANG_ART_FIGURES, PUNTERGANG_HOUSE_STYLE } from '../platform/peakodds/artStyle.js';
import { PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';
import { listPosts } from '../tools/contentStore.js';
import { pipelineHeroObjectName } from '../tools/heroImages.js';
import { uploadPublicImage } from '../tools/storage.js';
import { quoteUntrusted, withAgentGoal, type PromptContext } from './context.js';
import { eventStartOf } from './researcher.js';
import type { ImageResult } from './imageAgent.js';
import type { ArticleRow } from '../pipeline/types.js';
import type { Edition } from '../platform/types.js';

const defaultLog = createLogger('art-director');

/** How a site's pictures are drawn, and what none of them may show. */
interface ArtDirection {
  houseStyle: string;
  figures: string;
  bans: readonly string[];
}

const ART_DIRECTIONS: ReadonlyMap<string, ArtDirection> = new Map([
  [PEAKODDS_PLATFORM_ID, { houseStyle: PUNTERGANG_HOUSE_STYLE, figures: PUNTERGANG_ART_FIGURES, bans: PUNTERGANG_ART_BANS }],
]);

/** Whether a site's posts get their pictures from the art director rather than a web photo. */
export const usesArtDirector = (platformId: string): boolean => ART_DIRECTIONS.has(platformId);

function artDirectionFor(platformId: string): ArtDirection {
  const direction = ART_DIRECTIONS.get(platformId);
  if (!direction) throw new Error(`${platformId} has no art direction, so the art director cannot draw for it`);
  return direction;
}

/** What every alt text the art director writes starts with: the picture is labelled as made by AI. */
export const AI_ILLUSTRATION_LABEL = 'AI illustration: ';
/** Some screen readers break a longer alt text into pieces. */
const MAX_ALT_CHARS = 125;
/** How many of the site's latest concepts a new one steers away from. */
const RECENT_CONCEPTS = 12;
/** A drawing turned down is drawn once more, then given up on. */
const DRAWS = 2;
const MAX_REASON_CHARS = 240;
const MAX_CONCEPT_SUMMARY_CHARS = 240;

/** What the check model is shown: the whole picture, uncropped, at a fraction of the tokens. */
const CHECK_VIEW: JpegFit = { minAspect: 0.5, maxAspect: 3, maxWidth: 1024, maxBytes: 300 * KIB_BYTES };

const artConceptSchema = z.object({
  concept: z
    .string()
    .trim()
    .min(1)
    .describe(
      'the scene to draw, in two to four sentences of plain visual words: who or what is in it, what is happening, ' +
        'the moment and the setting',
    ),
  alt: z
    .string()
    .trim()
    .min(1)
    .describe(
      `what the picture will show, for someone who cannot see it, in one plain sentence of at most ${MAX_ALT_CHARS - AI_ILLUSTRATION_LABEL.length} characters`,
    ),
});

type ArtConcept = z.infer<typeof artConceptSchema>;

const imageVerdictSchema = z.object({
  accept: z.boolean().describe('false when the picture shows anything on the list, true otherwise'),
  reason: z.string().trim().min(1).describe('one sentence: what breaks a rule and where, or why the picture is fine'),
});

/** What the check made of a picture. */
export type ImageVerdict = { accepted: true } | { accepted: false; reason: string };

/** What the art director reads of a piece: an article in the pipeline, or a post already on the site. */
export interface ArtBrief {
  slug: string;
  title: string;
  dek: string | null;
  sport: string;
  sections: readonly string[];
  eventStartsAt: Date | null;
  /** The article the picture is for, when it is drawn in the pipeline; null for a post already on the site. */
  articleId: string | null;
}

/** The outside world the art director reaches, each defaulting to the real call. */
export interface ArtDirectorDeps {
  uploadImage?: typeof uploadPublicImage;
  listPosts?: typeof listPosts;
  generateImage?: ImageGenerator;
  log?: Logger;
}

interface ArtRun {
  ctx: PromptContext;
  brief: ArtBrief;
  direction: ArtDirection;
  model: string;
  imageModel: ImageModel;
  tracker: UsageTracker;
  deps: ArtDirectorDeps;
  log: Logger;
}

const noArt = (summary: string): ImageResult => ({ heroImage: null, heroAlt: null, summary, source: null, webSearch: null });

/** An article in the pipeline as the art director reads it. */
export function artBriefOfArticle(article: ArticleRow): ArtBrief {
  return {
    slug: article.slug ?? article.id,
    title: article.outline?.seoTitle ?? article.title,
    dek: article.outline?.dek ?? null,
    sport: article.category,
    sections: (article.outline?.sections ?? []).map(({ heading }) => heading),
    eventStartsAt: eventStartOf(article),
    articleId: article.id,
  };
}

/** The image stage for a site that draws its own art: one checked picture for the article, or none. */
export function runArtDirector(
  ctx: PromptContext,
  article: ArticleRow,
  model: string,
  imageModel: ImageModel,
  tracker: UsageTracker,
  deps: ArtDirectorDeps = {},
): Promise<ImageResult> {
  return drawPostArt(ctx, artBriefOfArticle(article), model, imageModel, tracker, deps);
}

/** One checked picture for a piece, stored in the platform's folder, or no art and why. Rethrows the Claude usage hold. */
export async function drawPostArt(
  ctx: PromptContext,
  brief: ArtBrief,
  model: string,
  imageModel: ImageModel,
  tracker: UsageTracker,
  deps: ArtDirectorDeps = {},
): Promise<ImageResult> {
  const run: ArtRun = {
    ctx,
    brief,
    direction: artDirectionFor(ctx.platform.id),
    model,
    imageModel,
    tracker,
    deps,
    log: deps.log ?? defaultLog,
  };
  try {
    const concept = await writeConcept(run, await recentConcepts(run));
    const drawn = await drawCheckedArt(run, concept.concept);
    const { image, rejections } = drawn;
    if (!image) {
      return giveUp(run, `no art: the drawing was turned down ${DRAWS} times (${rejections.join(' | ')})`, { rejections });
    }
    const url = await (deps.uploadImage ?? uploadPublicImage)(
      pipelineHeroObjectName(ctx.platform.id, brief.slug, image.mimeType, image.data),
      image.data,
      image.mimeType,
    );
    const redrawn = rejections.length > 0 ? ` after a redraw (${rejections.join(' | ')})` : '';
    return {
      heroImage: url,
      heroAlt: `${AI_ILLUSTRATION_LABEL}${excerpt(concept.alt, MAX_ALT_CHARS - AI_ILLUSTRATION_LABEL.length)}`,
      summary: `drew art with ${imageMadeBy(image)}${redrawn} → ${url}. Concept: ${excerpt(concept.concept, MAX_CONCEPT_SUMMARY_CHARS)}`,
      source: 'generated',
      webSearch: null,
    };
  } catch (err) {
    if (isClaudeUsageHold(err)) throw err;
    return giveUp(run, `no art: ${errorText(err)}`, errorLogFields(err));
  }
}

/** No art, said once in the summary and once in a warn line. */
function giveUp({ ctx, brief, log }: ArtRun, summary: string, fields: object): ImageResult {
  log.warn('post is going out without art', {
    operation: 'draw_post_art',
    outcome: 'failed',
    platform_id: ctx.platform.id,
    slug: brief.slug,
    ...(brief.articleId ? { article_id: brief.articleId } : {}),
    reason: summary,
    ...fields,
  });
  return noArt(summary);
}

const withoutLabel = (alt: string): string =>
  alt.startsWith(AI_ILLUSTRATION_LABEL) ? alt.slice(AI_ILLUSTRATION_LABEL.length) : alt;

/** The concepts on the site's latest other posts, newest first. */
async function recentConcepts({ ctx, brief, deps }: ArtRun): Promise<string[]> {
  const posts = await (deps.listPosts ?? listPosts)(ctx.platform.id);
  return posts
    .filter((post) => post.slug !== brief.slug)
    .flatMap((post) => (post.hero_alt ? [withoutLabel(post.hero_alt)] : []))
    .slice(0, RECENT_CONCEPTS);
}

function artDirector({ platform }: PromptContext): string {
  return `${platform.brandText} ${platform.audience}

You are its art director: you choose the picture at the top of each article, which an illustrator then draws.`;
}

/** When the event starts, as its readers' clock says it. */
function eventStart(startsAt: Date, edition: Pick<Edition, 'locale' | 'timeZone'>): string {
  return new Intl.DateTimeFormat(edition.locale, {
    timeZone: edition.timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(startsAt);
}

function articleBrief({ brief, ctx }: ArtRun): string {
  return [
    `Title: ${brief.title}`,
    ...(brief.dek ? [`Summary: ${brief.dek}`] : []),
    `Sport: ${brief.sport}`,
    ...(brief.sections.length > 0 ? [`Its sections: ${brief.sections.join('; ')}`] : []),
    ...(brief.eventStartsAt ? [`The event it is about starts: ${eventStart(brief.eventStartsAt, ctx.edition)}`] : []),
  ].join('\n');
}

const asList = (lines: readonly string[]): string => lines.map((line) => `- ${line}`).join('\n');

async function writeConcept(run: ArtRun, recent: readonly string[]): Promise<ArtConcept> {
  const { ctx, direction, model, tracker } = run;
  return chatJson<ArtConcept>(
    {
      platformId: ctx.platform.id,
      model,
      system: withAgentGoal(ctx, 'image', artDirector(ctx)),
      temperature: 0.8,
      prompt: [
        `Write the concept for the picture at the top of this article: one scene, tied to
what the article is about, that an illustrator can draw. Show the sport, the
moment and the drama, never a plain portrait.`,
        quoteUntrusted('The article', articleBrief(run)),
        `Every picture on ${ctx.platform.name} is drawn in one house style:
${direction.houseStyle}

${direction.figures}`,
        `Never put any of these in the concept, not even in passing:
${asList(direction.bans)}`,
        ...(recent.length > 0
          ? [
              `These concepts are already on the site's latest articles, so make this one different: another scene, another
moment and another way of framing it.
${asList(recent)}`,
            ]
          : []),
        `Reply with JSON only:
${shapeOf(artConceptSchema)}`,
      ].join('\n\n'),
    },
    tracker,
    schemaCheck(artConceptSchema),
  );
}

/** What the image model is asked to draw; `turnedDown` is why the last drawing of it was turned down. */
function imagePrompt(direction: ArtDirection, concept: string, turnedDown: string | undefined): string {
  return [
    direction.houseStyle,
    `The scene: ${concept}`,
    direction.figures,
    `Never draw any of these:
${asList(direction.bans)}`,
    ...(turnedDown ? [`An earlier drawing of this scene was turned down: ${turnedDown} Draw it again without that.`] : []),
  ].join('\n\n');
}

/** The drawing that passed the check, or null when none did, and why each one before it was turned down. */
interface CheckedArt {
  image: MadeImage | null;
  rejections: string[];
}

/** Draw the concept until a drawing passes the check, at most DRAWS times. */
async function drawCheckedArt({ ctx, direction, model, imageModel, tracker, deps }: ArtRun, concept: string): Promise<CheckedArt> {
  const rejections: string[] = [];
  while (rejections.length < DRAWS) {
    const image = await generateImageWithFallback(imagePrompt(direction, concept, rejections.at(-1)), imageModel, {
      generateImage: deps.generateImage,
    });
    const verdict = await checkGeneratedImage(ctx, image, direction.bans, model, tracker);
    if (verdict.accepted) return { image, rejections };
    rejections.push(verdict.reason);
  }
  return { image: null, rejections };
}

/**
 * Hold a picture the agent generated for a site to that site's bans, before
 * anything stores it. A picture the check is unsure of is turned down.
 */
export async function checkGeneratedImage(
  ctx: PromptContext,
  image: GeneratedImage,
  bans: readonly string[],
  model: string,
  tracker: UsageTracker,
): Promise<ImageVerdict> {
  const view = await toJpeg(image.data, CHECK_VIEW);
  const verdict = await chatJson<z.infer<typeof imageVerdictSchema>>(
    {
      platformId: ctx.platform.id,
      model,
      system: `${ctx.platform.brandText} ${ctx.platform.audience}

You check every picture drawn for it before it goes on the site.`,
      temperature: 0,
      images: [{ label: 'The picture', jpeg: view.data }],
      prompt: `The picture above was drawn for the top of an article on ${ctx.platform.name}. Check it before it goes on the site.

Turn it down when it shows any of these, however small or far in the background:
${asList(bans)}

Reply with JSON only:
${shapeOf(imageVerdictSchema)}
A picture that breaks a rule must never reach the site, so turn it down whenever you are unsure.`,
    },
    tracker,
    schemaCheck(imageVerdictSchema),
  );
  return verdict.accept ? { accepted: true } : { accepted: false, reason: excerpt(verdict.reason, MAX_REASON_CHARS) };
}
