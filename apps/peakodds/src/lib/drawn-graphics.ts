// The graphic types PunterGang draws today ([repo.post-graphics]). A block of
// any other type parses, but the markdown step leaves it out of the page until
// its component in components/graphics/ exists.
import type { GraphicBlock, GraphicType } from './graphic-spec.ts';

export const DRAWN_GRAPHIC_TYPES: readonly GraphicType[] = [
  'key-takeaways',
  'stat-tiles',
  'bar-chart',
  'comparison',
  'steps',
  'worked-example',
  'callout',
  'implied-chance-bar',
  'progression-chart',
  'surface-placement',
];

export function isDrawnGraphic(block: GraphicBlock): boolean {
  return DRAWN_GRAPHIC_TYPES.includes(block.type);
}

let elementCount = 0;

/**
 * An element id for a part of a graphic ('title', 'alt', a pattern or marker),
 * new on every call, so it is unique within the built page even when two
 * graphics share a title. Every id inside a graphic comes from here.
 */
export function graphicElementId(part: string): string {
  elementCount += 1;
  return `graphic-${elementCount}-${part}`;
}
