// The share images Open Graph and X cards show, each a 1200 x 630 PNG that
// scripts/render-share-images.mjs writes. A post with AI art shares that art,
// cropped to cover the image from its middle with nothing drawn over it, and
// its alt text names it an AI illustration. A post without art shares an SVG
// of its 'wide' artwork from postArtwork on the sport's fill and the halftone;
// like the artwork, it holds no text, logo or photo. Every other page shows the site's:
// the logo mark on cream and the halftone. The SVGs are painted from the same
// tokens.css values and global.css art-* rules the page uses, resolved to
// plain colours because an image renderer has no page stylesheet to inherit
// them from.
import { SITE_NAME } from '../data/site.ts';
import { postArtwork } from './artwork.ts';
import { sportFill, sportInSentence } from './listing.ts';
import type { PeakOddsPost } from './posts.ts';

export const SHARE_IMAGE_SIZE = { width: 1200, height: 630 } as const;

/** How a post's art fills its share image, as sharp's resize takes it: covering the whole image, cropped from the middle. */
export const ART_SHARE_IMAGE_FIT = { ...SHARE_IMAGE_SIZE, fit: 'cover', position: 'centre' } as const;

/** The folder under the built site the images are written to. */
export const SHARE_IMAGE_DIR = 'share';

/** What a page's share image is: its site path and the alt text naming what it shows. */
export interface ShareImage {
  readonly href: string;
  readonly alt: string;
}

/** The image of every page without its own: '/share/puntergang.png', beside the editions' folders. */
export const SITE_SHARE_IMAGE: ShareImage = {
  href: `/${SHARE_IMAGE_DIR}/${SITE_NAME.toLowerCase()}.png`,
  alt: `The ${SITE_NAME} ticket logo on a dotted cream background`,
};

/** How wide the logo mark is drawn on the site's share image. */
const SITE_LOGO_WIDTH = 432;

/** Halftone dots on an 11px grid, as --texture-halftone draws them on the page. */
const HALFTONE_STEP = 11;
const HALFTONE_DOT_RADIUS = 1.45;

const ROOT_BLOCK = /(?:^|[\s}]):root\s*\{([^}]*)\}/;
const CUSTOM_PROPERTY = /(--[\w-]+)\s*:\s*([^;]+);/g;
const ART_RULE = /(\.art-[\w-]+(?:\s*,\s*\.art-[\w-]+)*)\s*\{([^}]*)\}/g;
const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;
const SVG_OPEN_TAG = /<svg\b([^>]*)>/;
const VIEW_BOX = /\sviewBox="([^"]+)"/;
/** A var() call, its fallback holding at most one level of parentheses, such as another var(). */
const VAR_CALL = /var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\([^()]*\))*))?\)/;

/**
 * Site-relative path of a post's share image: '/share/au/<slug>.png'.
 * Mirrors apps/agent/src/platform/peakodds/shareImage.ts (puntergangShareImage),
 * whose shareImage.test.ts asserts the same literals as share-image.test.ts.
 */
export function shareImageHref(post: Pick<PeakOddsPost, 'editionId' | 'slug'>): string {
  return `/${SHARE_IMAGE_DIR}/${post.editionId}/${post.slug}.png`;
}

/** The share image's alt text: what it shows, since it carries no words. A post's art is named an AI illustration. */
export function shareImageAlt(post: Pick<PeakOddsPost, 'sport' | 'art'>): string {
  return post.art?.alt ?? `A flat ${sportInSentence(post.sport)} illustration on a paper disc, on a dotted background`;
}

/** A post's own share image. */
export function postShareImage(post: Pick<PeakOddsPost, 'editionId' | 'slug' | 'sport' | 'art'>): ShareImage {
  return { href: shareImageHref(post), alt: shareImageAlt(post) };
}

export interface SiteStyles {
  /** styles/tokens.css, as written. */
  readonly tokensCss: string;
  /** styles/global.css, as written. */
  readonly globalCss: string;
}

/** The share image of a post without art, as a standalone SVG naming only plain colours. Deterministic for the same input. */
export function shareImageSvg(post: Pick<PeakOddsPost, 'sport' | 'slug'>, styles: SiteStyles): string {
  const stylesheet = resolveCustomProperties(
    `.share-fill{fill:${sportFill(post.sport)}}.share-dot{fill:var(--color-halftone)}${artworkRules(styles.globalCss)}`,
    rootCustomProperties(styles.tokensCss),
  );
  // With no size of its own, the nested artwork fills the image and keeps its
  // 21:8 shape, centred top to bottom on the sport's fill.
  const artwork = postArtwork(post, 'wide').replace(/^<svg /, '<svg xmlns="http://www.w3.org/2000/svg" ');
  return halftoneImage(stylesheet, artwork);
}

/** The site's share image, SITE_SHARE_IMAGE: `logoSvg` (public/brand's logo mark) centred on cream and the halftone. */
export function siteShareImageSvg(styles: SiteStyles, logoSvg: string): string {
  const stylesheet = resolveCustomProperties(
    '.share-fill{fill:var(--color-cream)}.share-dot{fill:var(--color-halftone)}',
    rootCustomProperties(styles.tokensCss),
  );
  return halftoneImage(stylesheet, centredLogo(logoSvg));
}

/** A 1200 x 630 image: the share-fill, the halftone over it, then `content`. */
function halftoneImage(stylesheet: string, content: string): string {
  const { width, height } = SHARE_IMAGE_SIZE;
  const half = HALFTONE_STEP / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<style>${stylesheet}</style>` +
    `<defs><pattern id="halftone" width="${HALFTONE_STEP}" height="${HALFTONE_STEP}" patternUnits="userSpaceOnUse">` +
    `<circle class="share-dot" cx="${half}" cy="${half}" r="${HALFTONE_DOT_RADIUS}"/></pattern></defs>` +
    `<rect class="share-fill" width="${width}" height="${height}"/>` +
    `<rect width="${width}" height="${height}" fill="url(#halftone)"/>` +
    content +
    '</svg>'
  );
}

/** The logo SVG re-opened at SITE_LOGO_WIDTH in the middle of the image, keeping its shape. */
function centredLogo(logoSvg: string): string {
  const open = SVG_OPEN_TAG.exec(logoSvg);
  const viewBox = open === null ? undefined : VIEW_BOX.exec(open[1])?.[1];
  const [, , boxWidth, boxHeight] = viewBox?.trim().split(/[\s,]+/).map(Number) ?? [];
  if (open === null || viewBox === undefined || !(boxWidth > 0) || !(boxHeight > 0)) {
    throw new Error('The logo SVG has no viewBox to size the share image mark from');
  }
  const { width, height } = SHARE_IMAGE_SIZE;
  const logoHeight = Math.round((SITE_LOGO_WIDTH * boxHeight) / boxWidth);
  const x = (width - SITE_LOGO_WIDTH) / 2;
  const y = Math.round((height - logoHeight) / 2);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" x="${x}" y="${y}" width="${SITE_LOGO_WIDTH}" height="${logoHeight}">` +
    logoSvg.slice(open.index + open[0].length).trim()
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
