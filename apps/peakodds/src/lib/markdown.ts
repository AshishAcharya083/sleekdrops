// The site's one markdown renderer: Astro's own processor, so a post body
// renders the way Astro renders markdown anywhere else, GitHub-flavoured
// tables included. It is also the one place a body's [n] citation markers
// become links to the post's sources list ([peakodds.post-sources]).
import { createMarkdownProcessor } from '@astrojs/markdown-remark';
import { isRecord } from './posts.ts';

/** The parts of a hast node the citation linker reads and writes. */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const processor = createMarkdownProcessor({ gfm: true, syntaxHighlight: false, rehypePlugins: [rehypeCitations] });

/**
 * Markdown to HTML at build time, with GFM tables. Given the post's source
 * count, a `[n]` marker for one of its sources becomes a link to that row of
 * the sources list; any other marker stays as written.
 */
export async function renderMarkdown(markdown: string, { sourceCount = 0 }: { sourceCount?: number } = {}): Promise<string> {
  const { code } = await (await processor).render(markdown, { frontmatter: { sourceCount } });
  return code;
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
    nodes.push({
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
    });
    cursor = start + match[0].length;
  }
  if (nodes.length === 0) return null;
  if (cursor < value.length) nodes.push({ type: 'text', value: value.slice(cursor) });
  return nodes;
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
