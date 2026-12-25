/** Types for the plain-ESM rehype plugin in ./rehype-graphics.mjs. */

import type { HastNode } from './rehype-citations.mjs';

export const GRAPHIC_FENCE_LANGUAGE_ALIAS: Record<string, string>;
export function graphicFenceBody(node: unknown): string | null;
export function parseFailure(body: string): string;
export function withoutGraphicHeadings<T extends { slug: string }>(headings: readonly T[]): T[];

export interface RehypeGraphicsOptions {
  /** Receives one line per graphic block left out of the page. */
  warn?: (message: string) => void;
}

export type { HastNode };

// `unknown` rather than HastNode so the plugin satisfies Astro's RehypePlugin type; the
// implementation narrows as it walks.
export default function rehypeGraphics(options?: RehypeGraphicsOptions): (tree: unknown, file: unknown) => void;
