// A post's share image: its 'wide' artwork from postArtwork on the sport's
// fill and the halftone, as a 1200 x 630 SVG that scripts/render-share-images.mjs
// turns into the PNG Open Graph and X cards show. Like the artwork, it holds
// no text, logo or photo. The SVG is painted from the same tokens.css values
// and global.css art-* rules the page uses, resolved to plain colours because
// an image renderer has no page stylesheet to inherit them from.
import { postArtwork } from './artwork.ts';
import { sportFill, sportInSentence } from './listing.ts';
import type { PeakOddsPost } from './posts.ts';

export const SHARE_IMAGE_SIZE = { width: 1200, height: 630 } as const;

/** The folder under the built site the images are written to. */
export const SHARE_IMAGE_DIR = 'share';

/** Halftone dots on an 11px grid, as --texture-halftone draws them on the page. */
const HALFTONE_STEP = 11;
const HALFTONE_DOT_RADIUS = 1.45;

const ROOT_BLOCK = /(?:^|[\s}]):root\s*\{([^}]*)\}/;
const CUSTOM_PROPERTY = /(--[\w-]+)\s*:\s*([^;]+);/g;
const ART_RULE = /(\.art-[\w-]+(?:\s*,\s*\.art-[\w-]+)*)\s*\{([^}]*)\}/g;
const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;
/** A var() call, its fallback holding at most one level of parentheses, such as another var(). */
const VAR_CALL = /var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\([^()]*\))*))?\)/;

/** Site-relative path of a post's share image: '/share/au/<slug>.png'. */
export function shareImageHref(post: Pick<PeakOddsPost, 'editionId' | 'slug'>): string {
  return `/${SHARE_IMAGE_DIR}/${post.editionId}/${post.slug}.png`;
}

/** The share image's alt text: what it shows, since it carries no words. */
export function shareImageAlt(post: Pick<PeakOddsPost, 'sport'>): string {
  return `A flat ${sportInSentence(post.sport)} illustration on a paper disc, on a dotted background`;
}

export interface SiteStyles {
  /** styles/tokens.css, as written. */
  readonly tokensCss: string;
  /** styles/global.css, as written. */
  readonly globalCss: string;
}

/** The post's share image as a standalone SVG naming only plain colours. Deterministic for the same input. */
export function shareImageSvg(post: Pick<PeakOddsPost, 'sport' | 'slug'>, styles: SiteStyles): string {
  const { width, height } = SHARE_IMAGE_SIZE;
  const stylesheet = resolveCustomProperties(
    `.share-fill{fill:${sportFill(post.sport)}}.share-dot{fill:var(--color-halftone)}${artworkRules(styles.globalCss)}`,
    rootCustomProperties(styles.tokensCss),
  );
  // With no size of its own, the nested artwork fills the image and keeps its
  // 21:8 shape, centred top to bottom on the sport's fill.
  const artwork = postArtwork(post, 'wide').replace(/^<svg /, '<svg xmlns="http://www.w3.org/2000/svg" ');
  const half = HALFTONE_STEP / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<style>${stylesheet}</style>` +
    `<defs><pattern id="halftone" width="${HALFTONE_STEP}" height="${HALFTONE_STEP}" patternUnits="userSpaceOnUse">` +
    `<circle class="share-dot" cx="${half}" cy="${half}" r="${HALFTONE_DOT_RADIUS}"/></pattern></defs>` +
    `<rect class="share-fill" width="${width}" height="${height}"/>` +
    `<rect width="${width}" height="${height}" fill="url(#halftone)"/>` +
    artwork +
    '</svg>'
  );
}

/** The custom properties of the stylesheet's first :root block: the light palette every page starts from. */
function rootCustomProperties(tokensCss: string): ReadonlyMap<string, string> {
  const block = ROOT_BLOCK.exec(tokensCss.replace(CSS_COMMENT, ''))?.[1];
  if (block === undefined) throw new Error('tokens.css has no :root block to take the share image colours from');
  return new Map([...block.matchAll(CUSTOM_PROPERTY)].map((match) => [match[1], match[2].trim()]));
}

/** Every .art-* rule in global.css, as written. */
function artworkRules(globalCss: string): string {
  const rules = [...globalCss.replace(CSS_COMMENT, '').matchAll(ART_RULE)].map(
    (match) => `${match[1].replace(/\s+/g, ' ')}{${match[2].trim().replace(/\s+/g, ' ')}}`,
  );
  if (rules.length === 0) throw new Error('global.css has no art-* rules to paint the share image with');
  return rules.join('');
}

/** The CSS with every var() replaced by its value, a value or fallback that is itself a var() resolved in turn. Throws on a property neither defined nor given a fallback. */
function resolveCustomProperties(css: string, properties: ReadonlyMap<string, string>): string {
  let resolved = css;
  for (let match = VAR_CALL.exec(resolved); match !== null; match = VAR_CALL.exec(resolved)) {
    const [call, name, fallback] = match;
    const value = properties.get(name) ?? fallback?.trim();
    if (value === undefined) throw new Error(`tokens.css does not define ${name}, which the share image uses`);
    resolved = resolved.slice(0, match.index) + value + resolved.slice(match.index + call.length);
  }
  return resolved;
}
