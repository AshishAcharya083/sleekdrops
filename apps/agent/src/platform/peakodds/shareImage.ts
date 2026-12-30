// The picture PunterGang's post pages share: every post page names its own
// share image as its og:image - the post's art cropped to 1200x630, or the
// sport glyph without art - never the image store's copy of the art.
import type { PageShareImage } from '../shareImages.js';

/**
 * The absolute address of a PunterGang post's share image, or null when the
 * edition it is published under is not known.
 *
 * Mirrors apps/peakodds/src/lib/share-image.ts (shareImageHref). That app's
 * share-image.test.ts and this one's shareImage.test.ts assert the same
 * literals.
 */
export const puntergangShareImage: PageShareImage = (site, slug) =>
  site.edition ? `${site.siteUrl}/share/${site.edition}/${slug}.png` : null;
