// How the content checks read a markdown draft: its prose lines, its words and
// sentences, and its blocks. The slop scan and the readability check run on the
// same draft in the same stage, so they split it the same way.

/** The heading an FAQ section opens under. */
export const FAQ_HEADING = /^(?:faq|faqs|frequently\s+asked)/i;

/** Where one sentence ends and the next begins in running prose. */
export const SENTENCE_BOUNDARY = /(?<=[.!?])\s+(?=[A-Z"'“‘])/;

/**
 * One break per line, whatever the draft was authored on.
 *
 * A carriage return is invisible to a reader but not to a regex: `.` and `$`
 * refuse to span it, so a heading written `## Picks\r` satisfies a `#{1,6}`
 * guard while failing a `#{1,6}\s+(.*)$` capture, and any code that relies on
 * the two agreeing breaks on it. CRLF collapses to LF, which leaves the line
 * count - and therefore every finding's line number - exactly as it was, and a
 * lone CR becomes the break a markdown reader would see anyway. The Unicode
 * separators become spaces rather than breaks, because that is how every
 * markdown renderer treats them.
 */
export function normaliseBreaks(markdown: string): string {
  return (markdown ?? '').replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, ' ');
}

/** The row that rules off a table's head from its body. */
export const TABLE_RULE = /^(?=.+\|)[\s:|-]+$/;

/**
 * Blank out everything that is not prose, preserving line count so findings
 * keep real line numbers: fenced code, inline code, link targets, bare URLs,
 * table delimiter rows, and HTML comments.
 */
export function proseLines(markdown: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const raw of normaliseBreaks(markdown).split('\n')) {
    if (FENCE.test(raw)) {
      inFence = !inFence;
      out.push('');
      continue;
    }
    if (inFence || TABLE_RULE.test(raw)) {
      out.push('');
      continue;
    }
    out.push(
      raw
        .replace(/`[^`]*`/g, ' ')
        // Keep the anchor text of a markdown link, drop its target.
        .replace(/\]\([^)]*\)/g, '] ')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' '),
    );
  }
  return out;
}

const LINK_TEXT = String.raw`(?<!\\)\[((?:\\.|[^\[\]\\]|\[(?:\\.|[^\[\]\\])*\])*)\]`;
const LINK_ADDRESS = String.raw`\((?:[^()]|\([^()]*\))*\)`;
const LINK = new RegExp(LINK_TEXT + LINK_ADDRESS, 'g');

export function withoutLinkAddresses(markdown: string): string {
  return markdown.replace(LINK, '$1').replace(LINK, '$1');
}

/** Words in the prose of these lines, ignoring markdown punctuation. */
export function countWords(lines: readonly string[]): number {
  return lines
    .join(' ')
    .replace(/[#>*_[\]]/g, ' ')
    .split(/\s+/)
    .filter((w) => /[a-z0-9]/i.test(w)).length;
}

export type MarkdownBlockKind = 'heading' | 'paragraph' | 'list' | 'table' | 'fence' | 'quote' | 'rule';

export interface MarkdownBlock {
  kind: MarkdownBlockKind;
  /** 1-based line the block starts on. */
  line: number;
  /** A heading's title, the prose of a paragraph or quote, a list's items or a table's rows; empty for a fence or a rule. */
  text: string;
  words: number;
  /** Heading level, 0 for everything else. */
  level: number;
  /** One entry per item, for a list; empty for everything else. */
  items: string[];
}

const FENCE = /^\s*(?:```|~~~)/;
/**
 * One regex for both the "is this a heading" guard and the title capture: two
 * spellings of the same intent is how a walker meets a line neither branch
 * collects.
 */
const HEADING = /^\s*(#{1,6})\s+(.*)$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const TABLE_ROW = /^\s*\|/;
const QUOTE = /^\s*>/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

function startsBlock(line: string): boolean {
  return [FENCE, HEADING, LIST_ITEM, TABLE_ROW, QUOTE, RULE].some((pattern) => pattern.test(line));
}

/**
 * The lines as markdown blocks, each keeping its start line. Structure is read
 * off `lines`; each block's text comes from the same lines of `text`, so a
 * caller can see fences in the raw draft while taking text from its proseLines.
 */
export function markdownBlocks(lines: readonly string[], text: readonly string[] = lines): MarkdownBlock[] {
  const out: MarkdownBlock[] = [];
  const textAt = (i: number) => (text[i] ?? '').trim();
  const push = (kind: MarkdownBlockKind, start: number, prose: string, extra: Partial<MarkdownBlock> = {}) =>
    out.push({ kind, line: start + 1, text: prose, words: countWords([prose]), level: 0, items: [], ...extra });
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const start = i;
    if (!line.trim()) {
      i += 1;
    } else if (FENCE.test(line)) {
      i += 1;
      while (i < lines.length && !FENCE.test(lines[i])) i += 1;
      i += 1;
      push('fence', start, '');
    } else if (HEADING.test(line)) {
      i += 1;
      const [, hashes = '', title = ''] = HEADING.exec(textAt(start)) ?? [];
      push('heading', start, title.trim(), { level: hashes.length });
    } else if (LIST_ITEM.test(line)) {
      const items: string[] = [];
      // A list runs on through its continuation lines, and through a blank
      // line only when the next line is another item or indented under one.
      while (i < lines.length) {
        const current = lines[i];
        const next = lines[i + 1] ?? '';
        if (LIST_ITEM.test(current)) items.push(textAt(i).replace(LIST_ITEM, '').trim());
        else if (current.trim() && !startsBlock(current)) items[items.length - 1] += ` ${textAt(i)}`;
        else if (current.trim() || !(LIST_ITEM.test(next) || /^\s+\S/.test(next))) break;
        i += 1;
      }
      push('list', start, items.join(' '), { items });
    } else if (TABLE_ROW.test(line) || QUOTE.test(line)) {
      const pattern = TABLE_ROW.test(line) ? TABLE_ROW : QUOTE;
      const rows: string[] = [];
      while (i < lines.length && pattern.test(lines[i])) {
        rows.push(pattern === QUOTE ? textAt(i).replace(/^>\s*/, '') : textAt(i));
        i += 1;
      }
      push(pattern === TABLE_ROW ? 'table' : 'quote', start, rows.filter(Boolean).join(' '));
    } else if (RULE.test(line)) {
      i += 1;
      push('rule', start, '');
    } else {
      i += 1;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) i += 1;
      const prose = Array.from({ length: i - start }, (_, offset) => textAt(start + offset)).join(' ');
      push('paragraph', start, prose);
    }
  }
  return out;
}
