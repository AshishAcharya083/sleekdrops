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
];

export function isDrawnGraphic(block: GraphicBlock): boolean {
  return DRAWN_GRAPHIC_TYPES.includes(block.type);
}
