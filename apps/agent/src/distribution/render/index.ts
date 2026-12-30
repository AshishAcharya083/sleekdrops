// The per-channel renderer: one article plus one channel plus a wanted
// placement, in - one post, ready to send, out.
//
// Everything a provider would otherwise be tempted to compose itself lives
// here, for two reasons. The rights rule (never upload someone else's
// photograph) and the disclosure rule (present wherever the endorsement is
// made) are the same on every network, and a rule re-implemented per adapter
// is a rule that is eventually wrong on one of them. And the copy is measured
// rather than trusted - detectSlop() decides whether a generated headline
// ships - which is a ladder no adapter should own a second copy of.
//
// A provider therefore reads the payload and sends it. It never writes copy.
import { createLogger } from '../../lib/log.js';
import { MONETISED_INTENTS } from '../../content/contract.js';
import { loadPlatform } from '../../platform/registry.js';
import { expectedOpenGraph, storeRenderedPayload, taggedUrl, type SiteTarget } from '../queue.js';
import { socialPostingFor, type SocialPosting } from '../socialPosting.js';
import { channelSpec, placementFor, type ChannelSpec } from './channels.js';
import {
  AFFILIATE_DISCLOSURE,
  appendHashtags,
  composeCaption,
  composeLinkInBioCaption,
  FIRST_COMMENT_CUE,
  headlineBudget,
  LINK_IN_BIO_CUE,
  modelWriter,
  withinTagLimits,
  writeHeadline,
  type CopyWriter,
} from './copy.js';
import { resolveImage, type ImageDeps } from './image.js';
import type {
  DistributableArticle,
  DistributionItem,
  LinkPlacement,
  RenderedPayload,
} from '../types.js';

export { channelSpec, CHANNEL_SPECS, type ChannelSpec } from './channels.js';
export {
  AFFILIATE_DISCLOSURE,
  FIRST_COMMENT_CUE,
  LINK_IN_BIO_CUE,
  authorshipClaim,
  headlineTrip,
  type CopySource,
  type CopyWriter,
} from './copy.js';
export { resolveImage, SOCIAL_CARD_SIZE, type ImageDeps, type ImageStrategy } from './image.js';

const log = createLogger('distribution');

/** The parts of a site's social posting setup its captions are written with. */
export type CaptionStyle = Pick<SocialPosting, 'voice_notes' | 'hashtags' | 'hashtag_networks'>;

export interface RenderDeps extends ImageDeps {
  /** The copy call. A stub here is what makes the slop ladder testable. */
  writeCopy?: CopyWriter;
  /** The site's caption style, read from its social posting setup unless a test gives one. */
  captionStyleFor?: (platformId: string) => Promise<CaptionStyle>;
}

async function savedCaptionStyle(platformId: string): Promise<CaptionStyle> {
  return socialPostingFor(await loadPlatform(platformId));
}

/**
 * Whether this piece makes an endorsement the reader is owed a disclosure for.
 *
 * Read off the keyword plan's intent rather than off the presence of affiliate
 * links, because what the caption discloses is the endorsement the post makes,
 * and a commercial-investigation piece is an endorsement whether or not this
 * particular caption names a product.
 */
export function needsDisclosure(article: DistributableArticle): boolean {
  const intent = article.keyword_plan?.intent;
  return typeof intent === 'string' && MONETISED_INTENTS.has(intent);
}

/**
 * Compose one post for one channel, linking to the article on `target` - its
 * own platform's site.
 *
 * The order of work matters: the image is resolved first because it can take
 * the first-comment placement away, the placement then decides the cue and the
 * UTM tag, and only then is there a budget to write a headline against.
 *
 * One call is one model completion and, where the hero is not ours, one image.
 * An adapter posting a queued item calls `renderForItem` instead, which pays
 * for this once and keeps the result.
 */
export async function render(
  article: DistributableArticle,
  target: SiteTarget,
  channel: string | ChannelSpec,
  placement: LinkPlacement,
  deps: RenderDeps = {},
): Promise<RenderedPayload> {
  const spec = typeof channel === 'string' ? channelSpec(channel) : channel;
  const slug = article.slug;
  if (!slug) throw new Error(`article ${article.id} has no slug, so there is nothing to link to`);

  const image = await resolveImage(article, spec, placementFor(spec, placement), deps);
  const resolved = image.placement;
  const url = taggedUrl(target, slug, spec.name, resolved);

  // A network whose links cannot be clicked carries the address as text under
  // the link-in-bio cue, and has no first comment to point at.
  const cue = spec.linkInBio ? LINK_IN_BIO_CUE : resolved === 'first_comment' ? FIRST_COMMENT_CUE : null;
  const disclosure = needsDisclosure(article) ? AFFILIATE_DISCLOSURE : null;
  const bodyUrl = spec.linkInBio || resolved === 'in_body' ? url : null;

  const style = await (deps.captionStyleFor ?? savedCaptionStyle)(article.platform_id);
  const frontmatter = article.frontmatter ?? {};
  const copy = await writeHeadline(
    {
      platformId: article.platform_id,
      title: typeof frontmatter.title === 'string' ? frontmatter.title : article.title,
      dek: typeof frontmatter.dek === 'string' ? frontmatter.dek : '',
      keyword: article.keyword_plan?.primaryKeyword ?? '',
      channel: spec,
      budget: headlineBudget(spec, { cue, disclosure, url: bodyUrl }),
      voiceNotes: style.voice_notes,
    },
    deps.writeCopy ?? modelWriter,
  );
  const headline = spec.tagLimits ? withinTagLimits(copy.headline, spec.tagLimits) : copy.headline;

  const composed = spec.linkInBio
    ? composeLinkInBioCaption({ headline, disclosure, url })
    : composeCaption({ headline, cue, disclosure, url: bodyUrl });
  const tagged = style.hashtag_networks.includes(spec.name)
    ? appendHashtags(composed, style.hashtags, spec)
    : { caption: composed, dropped: [] };
  const logger = deps.log ?? log;
  if (tagged.dropped.length > 0) {
    logger.info('hashtags dropped for want of room', {
      platform_id: article.platform_id,
      article_id: article.id,
      slug,
      channel: spec.name,
      dropped: tagged.dropped.length,
      kept: style.hashtags.length - tagged.dropped.length,
    });
  }

  logger.info('rendered social copy', {
    slug,
    channel: spec.name,
    copy: copy.source,
    image: image.strategy,
    placement: resolved,
    placement_changed: resolved !== placement,
  });

  return {
    caption: tagged.caption,
    url,
    placement: resolved,
    commentText: spec.supportsFirstComment ? url : null,
    imageUrl: image.imageUrl,
    imageSource: image.imageSource,
    renderedAt: new Date().toISOString(),
    expected: expectedOpenGraph(article, target),
  };
}

/**
 * The payload for one queued item: rendered on the first attempt, read back on
 * every one after it.
 *
 * `render` is deliberately not idempotent - the copy call runs warm so a
 * regeneration is a different sentence rather than the same dice, and a hero
 * we may not upload buys a fresh social card - so an adapter that called it
 * per attempt would change what a waiting item says between a failure and its
 * retry, and pay for another image each time round. The first result is
 * written back onto the row (payload and placement together), and that is what
 * ships.
 */
export async function renderForItem(
  item: DistributionItem,
  article: DistributableArticle,
  target: SiteTarget,
  deps: RenderDeps = {},
): Promise<RenderedPayload> {
  if (item.payload?.renderedAt) return item.payload;
  const payload = await render(article, target, item.provider, item.placement, deps);
  await storeRenderedPayload(item.id, payload);
  return payload;
}
