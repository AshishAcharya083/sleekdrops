// The one way the agent shortens quoted text - model output, page text,
// provider text - for an error, a stored reason, a log field or a prompt.

/** `text` on one line, cut to at most `maxChars` with an ellipsis marking the cut. */
export function excerpt(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
}
