// How a platform's articles credit their sources in the body.
//
// SleekDrops cites with numbered markers ("...in 2026.[3]") that the site turns
// into links to the article's Sources list. PunterGang writes none: markers
// after every sentence made a betting preview read like a footnoted report, so
// its body names a source in plain words where a reader needs it, and the
// Sources list under the article is still built from the dossier.
import { mapOutsideGraphicBlocks } from './graphics.js';
import { citationMarkers } from './sources.js';
import { PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';

export const CITATION_STYLES = ['markers', 'plain-words'] as const;

export type CitationStyle = (typeof CITATION_STYLES)[number];

export function isCitationStyle(value: unknown): value is CitationStyle {
  return CITATION_STYLES.some((style) => style === value);
}

/** Platforms that do not cite with numbered markers; every other platform does. */
const CITATION_STYLE_BY_PLATFORM: Readonly<Record<string, CitationStyle>> = {
  [PEAKODDS_PLATFORM_ID]: 'plain-words',
};

export function citationStyleFor(platformId: string): CitationStyle {
  return CITATION_STYLE_BY_PLATFORM[platformId] ?? 'markers';
}

/**
 * The citation markers in a body's prose, in order. A graphic's JSON is left
 * out: a one-value array there looks like a marker and is not one.
 */
export function proseCitationMarkers(body: string): string[] {
  const found: string[] = [];
  mapOutsideGraphicBlocks(body, (prose) => {
    found.push(...citationMarkers(prose));
    return prose;
  });
  return found;
}
