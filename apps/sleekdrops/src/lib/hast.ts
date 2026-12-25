/**
 * The few hast shapes the build-time graphics renderer writes, and one builder
 * for them. Kept to plain objects so a rehype plugin can splice them straight
 * into the tree it was handed, with no unist dependency.
 */

export interface HastText {
  type: 'text';
  value: string;
}

export interface HastElement {
  type: 'element';
  tagName: string;
  properties: Record<string, string | number | boolean | readonly string[]>;
  children: HastChild[];
}

export type HastChild = HastElement | HastText;

type Child = HastChild | string | null | undefined | false;

/** An element; string children become text nodes, and empty ones are dropped. */
export function h(tagName: string, properties: HastElement['properties'] = {}, children: readonly Child[] = []): HastElement {
  return {
    type: 'element',
    tagName,
    properties,
    children: children.flatMap((child): HastChild[] => {
      if (child === null || child === undefined || child === false) return [];
      return [typeof child === 'string' ? { type: 'text', value: child } : child];
    }),
  };
}
