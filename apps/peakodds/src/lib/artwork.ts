// Build-time illustration: a flat ball glyph for a post's sport on a paper
// disc with a hard ink shadow, and a partner's initial tile. No photos, club
// crests, logos or player likenesses, and no text in the artwork. The slug picks the glyph's sticker tilt, so the
// same input always gives the same SVG, byte for byte. The SVG names no
// colour: the art-* classes in styles/global.css paint it from the design
// tokens, and the frame around it takes the sport's fill from sportFill.
import { siteSportSlug, sportFill } from './listing.ts';
import type { PeakOddsPost } from './posts.ts';

/** 'card' is 5:3, for listings; 'wide' is 21:8, for the top of a post. */
export type ArtworkShape = 'card' | 'wide';

interface Frame {
  width: number;
  height: number;
  /** The disc's centre and radius. */
  x: number;
  y: number;
  radius: number;
  /** How far the hard shadow sits below and right of the disc. */
  shadowOffset: number;
  /** The glyph's side. */
  glyph: number;
}

const FRAMES: Readonly<Record<ArtworkShape, Frame>> = {
  card: { width: 400, height: 240, x: 200, y: 120, radius: 72, shadowOffset: 8, glyph: 100 },
  wide: { width: 840, height: 320, x: 620, y: 160, radius: 104, shadowOffset: 10, glyph: 144 },
};

/** The masthead's glyph sits in a sport-fill ring, right of the text a masthead carries on its left. */
const MASTHEAD: Frame & { ring: number } = { ...FRAMES.wide, glyph: 160, ring: 150 };

const DISC_STROKE = 3;
const GLYPH_SIDE = 64;
/** Sticker tilts, in degrees, that a slug picks from. */
const TILTS = [-3, -5, -8, -10, -12] as const;

/**
 * Each sport's ball, drawn in a 64 x 64 box, keyed by sport slug: the ten
 * SITE_SPORTS, and a star ball for any other sport.
 */
const GLYPHS: Readonly<Record<string, string>> = {
  cricket:
    '<circle class="art-f-red art-s-ink" cx="32" cy="32" r="23" stroke-width="3.5"/>' +
    '<path class="art-s-paper" d="M17 17c10 8 21 21 30 30" stroke-width="3"/>' +
    '<path class="art-s-paper" d="M20 23l4-3M25 28l4-3M30 33l4-3M35 38l4-3M40 43l4-3" stroke-width="2.2"/>',
  football:
    '<circle class="art-f-paper art-s-ink" cx="32" cy="32" r="24" stroke-width="3.5"/>' +
    '<path class="art-f-ink" d="M32 22l9 6.5-3.4 10.5H26.4L23 28.5Z"/>' +
    '<path class="art-s-ink" d="M32 22V9M41 28.5l11-5M37.6 39l7 10M26.4 39l-7 10M23 28.5l-11-5" stroke-width="3"/>',
  basketball:
    '<circle class="art-f-orange art-s-ink" cx="32" cy="32" r="24" stroke-width="3.5"/>' +
    '<path class="art-s-ink" d="M8 32h48M32 8v48M15 15c8 8 8 26 0 34M49 15c-8 8-8 26 0 34" stroke-width="3"/>',
  afl:
    '<g transform="rotate(-32 32 32)">' +
    '<ellipse class="art-f-afl art-s-ink" cx="32" cy="32" rx="27" ry="16" stroke-width="3.5"/>' +
    '<path class="art-s-paper" d="M23 32h18" stroke-width="3"/>' +
    '<path class="art-s-paper" d="M27 28.5v7M31 28.5v7M35 28.5v7" stroke-width="2.4"/></g>',
  nrl:
    '<g transform="rotate(28 32 32)">' +
    '<ellipse class="art-f-yolk art-s-ink" cx="32" cy="32" rx="27" ry="17" stroke-width="3.5"/>' +
    '<path class="art-s-ink" d="M14 22c3 6 3 14 0 20M50 22c-3 6-3 14 0 20" stroke-width="3"/>' +
    '<path class="art-s-ink" d="M22 32h20" stroke-width="2.4"/></g>',
  tennis:
    '<circle class="art-f-optic art-s-ink" cx="32" cy="32" r="23" stroke-width="3.5"/>' +
    '<path class="art-s-paper" d="M14 17c11 7 11 23 0 30M50 17c-11 7-11 23 0 30" stroke-width="3.5"/>',
  'rugby-union':
    '<g transform="rotate(-20 32 32)">' +
    '<ellipse class="art-f-paper art-s-ink" cx="32" cy="32" rx="27" ry="17" stroke-width="3.5"/>' +
    '<path class="art-s-grape" d="M12 25c6 4 6 10 0 14M52 25c-6 4-6 10 0 14" stroke-width="3.5"/>' +
    '<path class="art-s-ink" d="M24 32h16M27 29v6M32 29v6M37 29v6" stroke-width="2.4"/></g>',
  golf:
    '<circle class="art-f-paper art-s-ink" cx="32" cy="30" r="21" stroke-width="3.5"/>' +
    '<g class="art-f-faint"><circle cx="25" cy="22" r="2.2"/><circle cx="33" cy="19" r="2.2"/><circle cx="41" cy="23" r="2.2"/>' +
    '<circle cx="22" cy="30" r="2.2"/><circle cx="30" cy="27" r="2.2"/><circle cx="38" cy="30" r="2.2"/>' +
    '<circle cx="26" cy="37" r="2.2"/><circle cx="34" cy="36" r="2.2"/><circle cx="42" cy="37" r="2.2"/></g>' +
    '<path class="art-f-paper art-s-ink" d="M26 51h12l-3 8h-6Z" stroke-width="3"/>',
  nfl:
    '<g transform="rotate(-28 32 32)">' +
    '<ellipse class="art-f-leather art-s-ink" cx="32" cy="32" rx="27" ry="16" stroke-width="3.5"/>' +
    '<path class="art-s-paper" d="M13 25v14M51 25v14M24 32h16" stroke-width="3"/>' +
    '<path class="art-s-paper" d="M27 28.5v7M31 28.5v7M35 28.5v7M39 28.5v7" stroke-width="2.2"/></g>',
  'combat-sports':
    '<path class="art-f-red art-s-ink" d="M19 27c0-9 6-16 15-16h4c8 0 13 6 13 14v10c0 6-4 10-10 10H25c-4 0-6-3-6-6Z" stroke-width="3.5"/>' +
    '<path class="art-f-red art-s-ink" d="M19 30c-5 0-8 3-8 7s3 7 8 7h3" stroke-width="3.5"/>' +
    '<path class="art-f-paper art-s-ink" d="M22 45h24v9H22Z" stroke-width="3.5"/>' +
    '<path class="art-s-paper" d="M30 20c5-2 11-1 14 3" stroke-width="3"/>',
};

const OTHER_GLYPH =
  '<circle class="art-f-paper art-s-ink" cx="32" cy="32" r="23" stroke-width="3.5"/>' +
  '<path class="art-f-lime art-s-ink" d="M32 17 35.5 26.5 45.5 27 37.8 33.4 40.3 43.2 32 37.8 23.7 43.2 26.2 33.4 18.5 27 28.5 26.5Z" stroke-width="2.5"/>';

/** A post's artwork: its sport's glyph on a paper disc, tilted by its slug. Deterministic for the same input. */
export function postArtwork(post: Pick<PeakOddsPost, 'sport' | 'slug'>, shape: ArtworkShape = 'card'): string {
  const frame = FRAMES[shape];
  const glyph = glyphOf(post.sport);
  const content = discMarkup(frame, 'art-disc') + glyphMarkup(frame, glyph.markup, tiltOf(`slug:${post.slug}`));
  return svgMarkup({ shape, frame, glyph: glyph.id }, content);
}

/**
 * The wide masthead art for one sport: its glyph on a paper disc inside a ring
 * of the sport's fill. The frame has no fill, so the masthead text beside it
 * stays on the page background. Deterministic for the same sport.
 */
export function sportMastheadArtwork(sport: string): string {
  const glyph = glyphOf(sport);
  const ring = { ...MASTHEAD, radius: MASTHEAD.ring };
  const content =
    discMarkup(ring, 'art-ring') +
    `<circle class="art-disc" cx="${MASTHEAD.x}" cy="${MASTHEAD.y}" r="${MASTHEAD.radius}" stroke-width="${DISC_STROKE}"/>` +
    glyphMarkup(MASTHEAD, glyph.markup, tiltOf(`sport:${sport.trim().toLowerCase()}`));
  return svgMarkup({ shape: 'wide', frame: MASTHEAD, glyph: glyph.id, fill: sportFill(sport) }, content);
}

/**
 * A sport's ball on its own, for chips, ticket stubs and discs that draw the
 * paper or fill around it in CSS. Untilted; its art-wiggle group is what a
 * hover wiggles. Deterministic for the same sport.
 */
export function sportGlyph(sport: string): string {
  const glyph = glyphOf(sport);
  return (
    `<svg class="art-svg" data-glyph="${glyph.id}" viewBox="0 0 ${GLYPH_SIDE} ${GLYPH_SIDE}" aria-hidden="true" focusable="false">` +
    `<g class="art-wiggle">${glyph.markup}</g></svg>`
  );
}

/** Partner initial tiles take one of these fills, by a stable hash of the partner's name. */
const TILE_FILLS = ['--tile-1', '--tile-2', '--tile-3', '--tile-4', '--tile-5', '--tile-6'] as const;

export interface PartnerTileFace {
  /** The name's first letter or digit, upper-cased. */
  readonly initial: string;
  readonly fill: (typeof TILE_FILLS)[number];
}

/**
 * A partner's initial tile: no logo, just its first letter on a pastel fill
 * that stays the same for the same name. Throws for a name with no letter or digit.
 */
export function partnerTile(name: string): PartnerTileFace {
  const initial = /[\p{L}\p{N}]/u.exec(name)?.[0];
  if (initial === undefined) throw new Error(`Partner name '${name}' has no letter or digit for its tile`);
  const key = name.trim().toLowerCase();
  return {
    initial: initial.toLocaleUpperCase('en-AU'),
    fill: TILE_FILLS[Math.floor(seededRandom(`partner:${key}`)() * TILE_FILLS.length)],
  };
}

function glyphOf(sport: string): { id: string; markup: string } {
  const id = siteSportSlug(sport);
  return id !== null && Object.hasOwn(GLYPHS, id) ? { id, markup: GLYPHS[id] } : { id: 'other', markup: OTHER_GLYPH };
}

function tiltOf(seed: string): number {
  return TILTS[Math.floor(seededRandom(seed)() * TILTS.length)];
}

/** The hard ink shadow, then the disc itself. */
function discMarkup(frame: Frame, discClass: string): string {
  const { x, y, radius, shadowOffset } = frame;
  return (
    `<circle class="art-shadow" cx="${x + shadowOffset}" cy="${y + shadowOffset}" r="${radius}"/>` +
    `<circle class="${discClass}" cx="${x}" cy="${y}" r="${radius}" stroke-width="${DISC_STROKE}"/>`
  );
}

function glyphMarkup(frame: Frame, markup: string, tilt: number): string {
  const left = frame.x - frame.glyph / 2;
  const top = frame.y - frame.glyph / 2;
  const scale = frame.glyph / GLYPH_SIDE;
  return (
    `<g class="art-glyph" transform="rotate(${tilt} ${frame.x} ${frame.y})"><g class="art-wiggle">` +
    `<g transform="translate(${left} ${top}) scale(${scale})">${markup}</g></g></g>`
  );
}

function svgMarkup(
  { shape, frame, glyph, fill }: { shape: ArtworkShape; frame: Frame; glyph: string; fill?: string },
  content: string,
): string {
  const style = fill ? ` style="--sport-fill: ${fill}"` : '';
  return (
    `<svg class="art-svg" data-art-shape="${shape}" data-glyph="${glyph}" viewBox="0 0 ${frame.width} ${frame.height}"${style} ` +
    `aria-hidden="true" focusable="false">${content}</svg>`
  );
}

/** A string hash (cyrb53, folded to 32 bits) feeding mulberry32: the same seed always gives the same sequence. */
function seededRandom(seed: string): () => number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < seed.length; i++) {
    const code = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  let state = h1 >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
