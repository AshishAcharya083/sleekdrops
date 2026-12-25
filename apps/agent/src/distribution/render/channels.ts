// What one social network can hold, as far as composing copy for it goes.
//
// The renderer is per channel rather than per post because the two networks
// this abstraction has to survive contact with are 200x apart on the only
// dimension that changes the copy: Facebook will take 63,206 characters and
// Bluesky takes 300. Copy written once and shared would be written for the
// generous one and silently truncated on the strict one - and the fixtures a
// caption cannot drop (the disclosure, the placement cue) are what a naive
// truncation cuts first, because they come last.
//
// So a channel is a small record, the renderer budgets against it, and a new
// network is one more entry here.
import { MIB_BYTES } from '../../lib/byteUnits.js';
import type { LinkPlacement } from '../types.js';
import type { JpegFit } from './jpeg.js';

export interface ChannelSpec {
  /** The `channel_connections.provider` value this spec is for. */
  name: string;
  /** Characters a caption may run to on this network. */
  captionLimit: number;
  /**
   * Whether the network has a first comment to put a link in at all. False
   * resolves every placement to 'in_body', because a cue pointing at a comment
   * that cannot exist is a post with no destination.
   */
  supportsFirstComment: boolean;
  /**
   * Links in a caption are not clickable here, so the caption carries the
   * article address as plain text under a link-in-bio line, and the
   * disclosure leads the caption rather than following the headline.
   */
  linkInBio?: boolean;
  /**
   * The network has no text-only post: an item with no image we may upload is
   * held for an operator rather than posted without one.
   */
  imageRequired?: boolean;
  /** The network takes a photo only as a JPEG inside this frame and size. */
  photo?: JpegFit;
  /** Characters shown before the caption is cut off: the disclosure must sit inside them. */
  visibleCaptionChars?: number;
  /** The most hashtags and @mentions one caption may carry. */
  tagLimits?: { hashtags: number; mentions: number };
}

/**
 * The networks we know the shape of. Facebook and Instagram are the ones
 * connected today; the other two are the candidates the adapter interface was
 * validated against, and they are here because a 300-character channel is
 * exactly the case this module exists to make cheap.
 *
 * Instagram's numbers are its content publishing API's: a 2,200-character
 * caption with at most 30 hashtags and 20 mentions, cut off after about 125
 * characters in the feed, and a JPEG of at most 8 MB between 4:5 and 1.91:1.
 */
/** The largest photo Instagram's content publishing API accepts. */
export const INSTAGRAM_PHOTO_MAX_BYTES = 8 * MIB_BYTES;

export const CHANNEL_SPECS: readonly ChannelSpec[] = [
  { name: 'facebook', captionLimit: 63_206, supportsFirstComment: true },
  {
    name: 'instagram',
    captionLimit: 2_200,
    supportsFirstComment: false,
    linkInBio: true,
    imageRequired: true,
    photo: { minAspect: 4 / 5, maxAspect: 1.91, maxBytes: INSTAGRAM_PHOTO_MAX_BYTES, maxWidth: 1440 },
    visibleCaptionChars: 125,
    tagLimits: { hashtags: 30, mentions: 20 },
  },
  { name: 'threads', captionLimit: 500, supportsFirstComment: true },
  { name: 'bluesky', captionLimit: 300, supportsFirstComment: true },
];

/**
 * What an unregistered channel is assumed to be: the strictest limit we know
 * of and no comment to post into. Both halves fail safe - copy that fits 300
 * characters fits every network above it, and a link in the body always lands
 * somewhere, where a link in a comment the network does not have does not.
 */
export const UNKNOWN_CHANNEL_LIMIT = 300;

export function channelSpec(name: string): ChannelSpec {
  return (
    CHANNEL_SPECS.find((spec) => spec.name === name) ?? {
      name,
      captionLimit: UNKNOWN_CHANNEL_LIMIT,
      supportsFirstComment: false,
    }
  );
}

/** The placement this channel can actually honour. */
export function placementFor(spec: ChannelSpec, wanted: LinkPlacement): LinkPlacement {
  return spec.supportsFirstComment ? wanted : 'in_body';
}
