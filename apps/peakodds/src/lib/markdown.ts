// The site's one markdown renderer: Astro's own processor, so a post body
// renders the way Astro renders markdown anywhere else, GitHub-flavoured
// tables included. It is also the one place a body's [n] citation markers
// become links to the post's sources list ([peakodds.post-sources]), and the
// one place a body's graphic blocks are found ([repo.post-graphics]).
import { createMarkdownProcessor } from '@astrojs/markdown-remark';
import { isDrawnGraphic } from './drawn-graphics.ts';
import { GRAPHIC_FENCE, graphicBlockProblem, parseGraphicBlock, type GraphicBlock, type GraphicSource } from './graphic-spec.ts';
import { isRecord, type PostSource } from './posts.ts';

/** The parts of a hast node the citation linker reads and writes. */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** The parts of an mdast node the graphics step reads and writes. */
interface MdastNode {
  type: string;
  lang?: string | null;
  value?: string;
  children?: MdastNode[];
  data?: Record<string, unknown>;
}

/** A graphic fence as the body wrote it, in body order. */
interface GraphicFence {
  readonly body: string;
  /** False for a fence inside a list or quote, which has no place of its own to be drawn. */
  readonly standsAlone: boolean;
}

/** A stretch of rendered markdown, or a graphic block to draw at that point of the body. */
export type BodySegment = { readonly kind: 'html'; readonly html: string } | { readonly kind: 'graphic'; readonly graphic: GraphicBlock };

export interface RenderBodyOptions {
  /** How many sources the post lists; markers past it stay plain text. */
  readonly sourceCount?: number;
  /** The post's slug, which a dropped block's build warning names. */
  readonly slug?: string;
}

export interface RenderBodyDeps {
  /** Where a dropped block is reported; the build log unless given. */
  readonly warn?: (message: string) => void;
}

const processor = createMarkdownProcessor({
  gfm: true,
  syntaxHighlight: false,
  remarkPlugins: [remarkGraphicFences],
  rehypePlugins: [rehypeCitations],
});

/** Where a drawable block sat in the rendered body; renderBody splits the HTML on it. */
const GRAPHIC_SLOT = 'graphic-slot';
const GRAPHIC_SLOT_MARKUP = new RegExp(`<${GRAPHIC_SLOT} data-slot="(\\d+)"></${GRAPHIC_SLOT}>`);

/**
 * Markdown to HTML at build time, with GFM tables. Given the post's source
 * count, a `[n]` marker for one of its sources becomes a link to that row of
 * the sources list; any other marker stays as written. Graphic blocks are
 * left out: renderBody is the renderer that draws them.
 */
export async function renderMarkdown(markdown: string, { sourceCount = 0 }: { sourceCount?: number } = {}): Promise<string> {
  const { code } = await (await processor).render(markdown, { frontmatter: { sourceCount } });
  return code;
}

/**
 * A post body as the page draws it: its markdown as HTML, as renderMarkdown
 * renders it, split at each graphic block that parses and that PunterGang
 * draws. Every other graphic block is left out entirely, with one warning
 * naming the post, the block's position among the body's graphic blocks and
 * the reason.
 */
export async function renderBody(
  markdown: string,
  { sourceCount = 0, slug = 'unnamed post' }: RenderBodyOptions = {},
  deps: RenderBodyDeps = {},
): Promise<readonly BodySegment[]> {
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const fences: GraphicFence[] = [];
  const { code } = await (await processor).render(markdown, { frontmatter: { sourceCount, graphicFences: fences } });
  const graphics = fences.map((fence, index) => {
    const drawn = drawableGraphic(fence);
    if ('problem' in drawn) warn(`[graphics] ${slug}: left out graphic block ${index + 1}, which ${drawn.problem}`);
    return 'graphic' in drawn ? drawn.graphic : null;
  });

  const segments: BodySegment[] = [];
  // Split with a capture group: even parts are HTML, odd parts slot numbers.
  code.split(GRAPHIC_SLOT_MARKUP).forEach((part, index) => {
    if (index % 2 === 1) {
      const graphic = graphics[Number(part)];
      if (graphic) segments.push({ kind: 'graphic', graphic });
      return;
    }
    const html = part.trim();
    if (html === '') return;
    const last = segments.at(-1);
    if (last?.kind === 'html') segments[segments.length - 1] = { kind: 'html', html: `${last.html}\n${html}` };
    else segments.push({ kind: 'html', html });
  });
  return segments;
}

function drawableGraphic(fence: GraphicFence): { readonly graphic: GraphicBlock } | { readonly problem: string } {
  if (!fence.standsAlone) return { problem: 'sits inside a list or quote instead of on its own' };
  const graphic = parseGraphicBlock(fence.body);
  if (!graphic) return { problem: graphicBlockProblem(fence.body) ?? 'is not a graphic PunterGang can draw' };
  if (!isDrawnGraphic(graphic)) return { problem: `is a ${graphic.type}, which PunterGang does not draw yet` };
  return { graphic };
}

/**
 * The remark step: takes every graphic fence out of the tree, so none ever
 * renders as code. Given renderBody's fence list, it records each fence and
 * leaves a slot where a fence standing on its own sat.
 */
function remarkGraphicFences() {
  return (tree: unknown, file: unknown): void => {
    const fences = isRecord(file) ? frontmatterOf(file).graphicFences : undefined;
    if (isMdastNode(tree)) takeGraphicFences(tree, isFenceList(fences) ? fences : null, true);
  };
}

function takeGraphicFences(parent: MdastNode, fences: GraphicFence[] | null, atRoot: boolean): void {
  if (!Array.isArray(parent.children)) return;
  parent.children = parent.children.flatMap((child) => {
    if (child.type !== 'code' || child.lang !== GRAPHIC_FENCE) {
      takeGraphicFences(child, fences, false);
      return [child];
    }
    if (!fences) return [];
    fences.push({ body: child.value ?? '', standsAlone: atRoot });
    return atRoot ? [graphicSlot(fences.length - 1)] : [];
  });
}

/** An empty paragraph that remark-rehype renders as the slot element. */
function graphicSlot(slot: number): MdastNode {
  return { type: 'paragraph', children: [], data: { hName: GRAPHIC_SLOT, hProperties: { dataSlot: String(slot) } } };
}

function isMdastNode(value: unknown): value is MdastNode {
  return isRecord(value) && typeof value.type === 'string';
}

function isFenceList(value: unknown): value is GraphicFence[] {
  return Array.isArray(value);
}

/** The rehype step: Astro hands it the frontmatter renderMarkdown passed, which carries the source count. */
function rehypeCitations() {
  return (tree: unknown, file: unknown): void => {
    const sourceCount = isRecord(file) ? frontmatterOf(file).sourceCount : undefined;
    if (isHastNode(tree) && typeof sourceCount === 'number' && sourceCount > 0) linkCitations(tree, sourceCount);
  };
}

function frontmatterOf(file: Record<string, unknown>): Record<string, unknown> {
  const astro = isRecord(file.data) ? file.data.astro : undefined;
  return isRecord(astro) && isRecord(astro.frontmatter) ? astro.frontmatter : {};
}

function isHastNode(value: unknown): value is HastNode {
  return isRecord(value) && typeof value.type === 'string';
}

// Mirrors apps/sleekdrops/src/lib/rehype-citations.mjs: CITATION_MARKER,
// OPAQUE, sourceAnchorId, splitCitations and linkCitations below are that
// file's, typed. Both apps' tests pin them to the same examples
// ([repo.mirrored-code]); change both copies together.

/**
 * A bracketed marker: `[3]`, but never a markdown link reference (`[text][3]`,
 * `[3]: url`). Markdown link syntax has already become an `<a>` element by the
 * time this runs, so only text nodes are ever examined.
 */
const CITATION_MARKER = /\[(\d{1,3})\]/g;

/** Elements whose text is verbatim content, or already a link. */
const OPAQUE = new Set(['code', 'pre', 'a', 'kbd', 'samp', 'script', 'style']);

/** The id the nth row of the sources list carries. See components/article/SourceList.astro. */
export function sourceAnchorId(index: number): string {
  return `source-${index}`;
}

/** The hast nodes one text node becomes: its text, with markers turned into links. Null when it has none. */
export function splitCitations(value: string, sourceCount: number): HastNode[] | null {
  const nodes: HastNode[] = [];
  let cursor = 0;
  CITATION_MARKER.lastIndex = 0;
  for (const match of value.matchAll(CITATION_MARKER)) {
    const index = Number(match[1]);
    if (index < 1 || index > sourceCount) continue;
    const start = match.index ?? 0;
    if (start > cursor) nodes.push({ type: 'text', value: value.slice(cursor, start) });
    nodes.push(citationNode(index));
    cursor = start + match[0].length;
  }
  if (nodes.length === 0) return null;
  if (cursor < value.length) nodes.push({ type: 'text', value: value.slice(cursor) });
  return nodes;
}

/** The raised [n] link to the nth row of the sources list. */
function citationNode(index: number): HastNode {
  return {
    type: 'element',
    tagName: 'sup',
    properties: { className: ['citation'] },
    children: [
      {
        type: 'element',
        tagName: 'a',
        properties: {
          href: `#${sourceAnchorId(index)}`,
          'aria-label': `Source ${index}`,
          'data-citation': String(index),
        },
        children: [{ type: 'text', value: `[${index}]` }],
      },
    ],
  };
}

/** Replace markers in every text node under `node`, in place. */
function linkCitations(node: HastNode, sourceCount: number): void {
  if (!Array.isArray(node.children)) return;
  if (node.type === 'element' && node.tagName !== undefined && OPAQUE.has(node.tagName)) return;

  const children: HastNode[] = [];
  let changed = false;
  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      const split = splitCitations(child.value, sourceCount);
      if (split) {
        children.push(...split);
        changed = true;
        continue;
      }
    }
    children.push(child);
    linkCitations(child, sourceCount);
  }
  if (changed) node.children = children;
}

// ------------------------------------------------------------ graphic text

/**
 * A graphic's plain text as HTML for set:html ([web.html-output]): escaped,
 * with its [n] markers linked exactly as renderMarkdown links them in prose.
 */
export function citedTextHtml(text: string, sourceCount: number): string {
  return hastToHtml(splitCitations(text, sourceCount) ?? [{ type: 'text', value: text }]);
}

/**
 * A graphic's sources as HTML for its source strip: each label escaped, then
 * the [n] marker of the post's source with the same address. A source the
 * post does not list links its label to its own address instead.
 */
export function graphicSourcesHtml(sources: readonly GraphicSource[], postSources: readonly PostSource[]): string {
  return sources.map((source) => graphicSourceHtml(source, postSources)).join(', ');
}

function graphicSourceHtml(source: GraphicSource, postSources: readonly PostSource[]): string {
  const label = citedTextHtml(source.label, postSources.length);
  if (source.url === undefined) return label;
  const number = postSources.findIndex((postSource) => postSource.url === source.url) + 1;
  if (number > 0) return `${label}${hastToHtml([citationNode(number)])}`;
  return hastToHtml([
    {
      type: 'element',
      tagName: 'a',
      properties: { href: source.url, target: '_blank', rel: 'nofollow noopener noreferrer' },
      children: [
        { type: 'text', value: source.label },
        { type: 'element', tagName: 'span', properties: { className: ['visually-hidden'] }, children: [{ type: 'text', value: ' (opens in a new tab)' }] },
      ],
    },
  ]);
}

/** HTML for the few element shapes this module builds, every text and attribute value escaped. */
function hastToHtml(nodes: readonly HastNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text') return escapeHtml(node.value ?? '');
      const tag = node.tagName ?? 'span';
      const attributes = Object.entries(node.properties ?? {})
        .map(([name, value]) => ` ${name === 'className' ? 'class' : name}="${escapeHtml(Array.isArray(value) ? value.join(' ') : String(value))}"`)
        .join('');
      return `<${tag}${attributes}>${hastToHtml(node.children ?? [])}</${tag}>`;
    })
    .join('');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

const HTML_ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
