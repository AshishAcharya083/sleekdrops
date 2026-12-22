// Which image, if any, this post may carry - and what to do when the answer is
// none.
//
// The pipeline's first image strategy is web search, so the typical hero is a
// third party's photograph, vetted for watermarks and quality and nothing
// else. Uploading that natively to a network is a rights problem rather than a
// taste one: the terms take a sublicensable licence in what is uploaded, and
// that is not ours to grant in a photo we did not make. Displaying it on our
// own page under fair dealing is the risk the site already runs; granting a
// licence in it is a step further and this module never takes it.
//
// So the ladder is:
//   1. hero we generated  -> upload it as it is
//   2. anything else      -> render a fresh social card and upload that
//   3. the card failed    -> no image, and the placement resolves to 'in_body'
//      so the link preview carries the post instead of nothing carrying it
//
// A network that takes only a JPEG photo in a fixed frame (Instagram) gets the
// same image re-encoded to fit (render/jpeg.ts), uploaded under a name of its
// own; the image itself is chosen by the same ladder.
import { httpStatusError } from '../../lib/httpStatusError.js';
import { errorText } from '../../lib/errorText.js';
import { createLogger, type Logger } from '../../lib/log.js';
import { generateImageWithFallback, type ImageGenerator } from '../../llm/genai.js';
import { platformImageModel, type ImageModel } from '../../llm/index.js';
import { socialImageObjectName } from '../../tools/heroImages.js';
import { storageConfigured, uploadPublicImage } from '../../tools/storage.js';
import type { DistributableArticle, HeroImageSource, LinkPlacement } from '../types.js';
import { channelSpec, type ChannelSpec } from './channels.js';
import { toJpeg, type JpegFit } from './jpeg.js';

const distributionLog = createLogger('distribution');

/**
 * The card's target size. 1200x630 is the link-card size every network crops
 * to; the image model takes a named aspect ratio rather than pixels and 16:9
 * is its nearest, so the size is stated in the prompt and the result is
 * cropped by the network to the same frame a link preview would have used.
 */
export const SOCIAL_CARD_SIZE = { width: 1200, height: 630 } as const;

/** How long the download of a generated hero, for re-encoding, may take. */
const HERO_DOWNLOAD_TIMEOUT_MS = 20_000;

const JPEG = 'image/jpeg';

/** One generated image with the named model. Injected so a test never reaches an image model. */
export type CardRenderer = ImageGenerator;

/** One upload to our own bucket, returning the public URL. */
export type CardUploader = (
  objectName: string,
  data: Buffer,
  contentType: string,
) => Promise<string>;

/** The bytes behind an image URL: a generated hero being re-encoded for a photo network. */
export type ImageDownloader = (url: string) => Promise<Buffer>;

export interface ImageDeps {
  renderCard?: CardRenderer;
  uploadCard?: CardUploader;
  downloadImage?: ImageDownloader;
  /** The image model the article's platform generates with. */
  imageModelFor?: (platformId: string) => Promise<ImageModel>;
  log?: Logger;
}

/** Where the image we are about to post came from. */
export type ImageStrategy = 'hero' | 'card' | 'none';

export interface ResolvedImage {
  /** Only ever an image we made: the hero we generated, or the card we just did. */
  imageUrl: string | null;
  /**
   * Provenance of the article's own hero, whether or not it could be used. A
   * 'found' hero beside a non-null `imageUrl` is the card branch having done
   * its job, and it is what lets the panel say why a card was needed.
   */
  imageSource: HeroImageSource | null;
  strategy: ImageStrategy;
  /** The placement that is still available given what we ended up with. */
  placement: LinkPlacement;
}

/** The hero as frontmatter carries it - the same field the live page serves. */
function heroImage(article: DistributableArticle): string | null {
  const frontmatter = article.frontmatter ?? {};
  return typeof frontmatter.heroImage === 'string' ? frontmatter.heroImage : null;
}

function cardPrompt(article: DistributableArticle): string {
  const frontmatter = article.frontmatter ?? {};
  const title = typeof frontmatter.title === 'string' ? frontmatter.title : article.title;
  const dek = typeof frontmatter.dek === 'string' ? frontmatter.dek : '';
  return `Editorial social card illustrating an article titled "${title}".
${dek ? `The article is about: ${dek}` : ''}
Composition for a ${SOCIAL_CARD_SIZE.width}x${SOCIAL_CARD_SIZE.height} link card: wide, single clear subject, generous empty space, calm studio lighting, plain uncluttered background.
Absolutely NO text, NO letters, NO numbers, NO logos, NO watermarks, NO recognisable faces.`;
}

/** The hero's bytes, read back from the bucket it was published to. */
const downloadImage: ImageDownloader = async (url) => {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(HERO_DOWNLOAD_TIMEOUT_MS) });
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'TimeoutError' ? `no answer within ${HERO_DOWNLOAD_TIMEOUT_MS}ms` : errorText(err);
    throw new Error(`the hero image download failed: ${reason}`, { cause: err });
  }
  if (!res.ok) throw await httpStatusError('the image host', 'hero download', res);
  return Buffer.from(await res.arrayBuffer());
};

/**
 * Resolve the image and the placement together, because one decides the other:
 * a post with no image it may upload is a post that needs the link preview,
 * and the link preview only exists when the link is in the body.
 */
export async function resolveImage(
  article: DistributableArticle,
  channel: string | ChannelSpec,
  placement: LinkPlacement,
  deps: ImageDeps = {},
): Promise<ResolvedImage> {
  const spec = typeof channel === 'string' ? channelSpec(channel) : channel;
  const photo = spec.photo;
  const log = deps.log ?? distributionLog;
  const hero = heroImage(article);
  const imageSource = hero ? article.hero_image_source : null;
  const slug = article.slug ?? article.id;
  const none: ResolvedImage = { imageUrl: null, imageSource, strategy: 'none', placement: 'in_body' };
  const canUpload = Boolean(deps.uploadCard) || storageConfigured();
  const upload = deps.uploadCard ?? uploadPublicImage;

  if (hero && imageSource === 'generated') {
    if (!photo) return { imageUrl: hero, imageSource, strategy: 'hero', placement };
    if (!canUpload) {
      log.warn('no photo for this channel; Supabase Storage is not configured', { slug, channel: spec.name });
      return none;
    }
    try {
      const bytes = await (deps.downloadImage ?? downloadImage)(hero);
      const url = await uploadPhoto(article, spec.name, photo, bytes, upload);
      return { imageUrl: url, imageSource, strategy: 'hero', placement };
    } catch (err) {
      log.warn('the hero could not be made into a photo for this channel; rendering a card instead', {
        slug,
        channel: spec.name,
        error: errorText(err),
      });
    }
  }

  // Nothing to upload to: skip the generation rather than pay for an image
  // that has nowhere to live.
  if (!canUpload) {
    log.warn('no social card rendered; Supabase Storage is not configured', { slug, channel: spec.name });
    return none;
  }

  const imageModel = await (deps.imageModelFor ?? platformImageModel)(article.platform_id);
  try {
    const card = await generateImageWithFallback(cardPrompt(article), imageModel, {
      generateImage: deps.renderCard,
    });
    const url = photo
      ? await uploadPhoto(article, spec.name, photo, card.data, upload)
      : await upload(
          socialImageObjectName(article.platform_id, slug, spec.name, card.mimeType),
          card.data,
          card.mimeType,
        );
    log.info('social card rendered', {
      slug,
      channel: spec.name,
      image_model: card.model,
      fallback_from: card.fallback?.from,
      fallback_error: card.fallback?.error,
    });
    return { imageUrl: url, imageSource, strategy: 'card', placement };
  } catch (err) {
    // Never a reason not to post: the body link still earns a preview card
    // built from the page's own Open Graph tags.
    log.warn('social card failed; falling back to a body link', {
      slug,
      channel: spec.name,
      hero_image_source: imageSource,
      image_model: imageModel,
      error: errorText(err),
    });
    return none;
  }
}

/** `bytes` re-encoded as the JPEG this channel takes, uploaded under a name of its own. */
async function uploadPhoto(
  article: DistributableArticle,
  channel: string,
  fit: JpegFit,
  bytes: Buffer,
  upload: CardUploader,
): Promise<string> {
  const jpeg = await toJpeg(bytes, fit);
  return upload(socialImageObjectName(article.platform_id, article.slug ?? article.id, channel, JPEG), jpeg.data, JPEG);
}
