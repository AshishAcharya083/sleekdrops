/**
 * rehype plugin: draw each graphic block in an article body at build time
 * ([repo.post-graphics]).
 *
 * The writer places a graphic as a fenced block whose info string is
 * GRAPHIC_FENCE, holding one JSON object. This step reads each one through the
 * site's mirror of the agent catalogue (graphic-spec.ts) and swaps it for the
 * drawing graphic-drawing.ts builds. A block that is not valid JSON, names a
 * type SleekDrops does not draw, breaks its type's schema, or that the page
 * could not show truthfully is removed outright - no code, no empty card, no
 * gap - and the reason goes to the build output for the pipeline to act on.
 *
 * Astro highlights code blocks before any configured rehype plugin runs, and
 * Shiki falls back to "plaintext" for a language it does not know, which would
 * erase the fence name. astro.config.mjs therefore aliases the fence to JSON
 * with GRAPHIC_FENCE_LANGUAGE_ALIAS, and Shiki keeps the name on the block's
 * `data-language`. A block that was never highlighted (a test, or highlighting
 * switched off) is still found by its `language-` class.
 */

import { GRAPHIC_FENCE, isGraphicType, parseGraphicBlock } from './graphic-spec.ts';
import { drawGraphic, isGraphicHeadingId } from './graphic-drawing.ts';
import { CURRENT_METHOD_VERSION } from './trust.ts';

/** shikiConfig.langAlias entry that keeps a graphic fence's name through highlighting. */
export const GRAPHIC_FENCE_LANGUAGE_ALIAS = { [GRAPHIC_FENCE]: 'json' };

/** A pick badge naming the post's value pick: "Best value", "Best for value". */
const VALUE_PICK_BADGE = /\bvalue\b/i;

/** The text between a graphic fence when `node` is one, else null. */
export function graphicFenceBody(node) {
  if (node?.type !== 'element' || node.tagName !== 'pre') return null;
  if (node.properties?.dataLanguage === GRAPHIC_FENCE) return textOf(node);
  const code = node.children?.length === 1 ? node.children[0] : undefined;
  if (code?.type !== 'element' || code.tagName !== 'code') return null;
  const classes = [code.properties?.className ?? []].flat();
  return classes.includes(`language-${GRAPHIC_FENCE}`) ? textOf(code) : null;
}

/** Why a fence body did not parse, in words the pipeline can act on. */
export function parseFailure(body) {
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    return 'it is not valid JSON';
  }
  const type = value && typeof value === 'object' ? value.type : undefined;
  if (!isGraphicType(type)) return `SleekDrops does not draw a graphic of type ${JSON.stringify(type ?? null)}`;
  return `it does not match the ${type} schema`;
}

/** The page's headings without the ones graphics drew, which are never contents entries. */
export function withoutGraphicHeadings(headings) {
  return headings.filter((heading) => !isGraphicHeadingId(heading.slug));
}

/**
 * The plugin. Usage in astro.config.mjs: `rehypePlugins: [rehypeGraphics]`.
 * `warn` receives one line per block left out; it defaults to console.warn.
 */
export default function rehypeGraphics(options = {}) {
  const warn = options.warn ?? console.warn;
  return (tree, file) => {
    const context = postContext(file?.data?.astro?.frontmatter ?? {});
    const where = file?.path ?? file?.history?.[0] ?? 'a post';
    let index = 0;

    const visit = (node) => {
      if (!Array.isArray(node?.children)) return;
      node.children = node.children.flatMap((child) => {
        const body = graphicFenceBody(child);
        if (body === null) {
          visit(child);
          return [child];
        }
        index += 1;
        const graphic = parseGraphicBlock(body);
        const result = graphic ? drawGraphic(graphic, { ...context, index }) : { ok: false, reason: parseFailure(body) };
        if (result.ok) return [result.node];
        warn(`[rehype-graphics] ${where}: graphic block ${index} left out because ${result.reason}`);
        return [];
      });
    };
    visit(tree);
  };
}

/** What the renderer needs from the post's frontmatter. */
function postContext(frontmatter) {
  const picks = Array.isArray(frontmatter.picks) ? frontmatter.picks : [];
  const valuePick = picks.find((pick) => typeof pick?.badge === 'string' && VALUE_PICK_BADGE.test(pick.badge));
  return {
    postType: typeof frontmatter.postType === 'string' ? frontmatter.postType : undefined,
    sources: Array.isArray(frontmatter.sources) ? frontmatter.sources : [],
    valuePick: typeof valuePick?.name === 'string' ? valuePick.name : undefined,
    methodVersion: frontmatter.product?.methodVersion ?? CURRENT_METHOD_VERSION,
  };
}

function textOf(node) {
  if (node.type === 'text') return node.value;
  return Array.isArray(node.children) ? node.children.map(textOf).join('') : '';
}
