// The kinds of post the site publishes. Kept apart from posts.ts, which reads
// the build's cache from disk, so the browser scripts can check a post type
// too; posts.ts re-exports the type.

export const POST_TYPES = ['article', 'guide', 'preview'] as const;

export type PeakOddsPostType = (typeof POST_TYPES)[number];

export function isPostType(value: unknown): value is PeakOddsPostType {
  return typeof value === 'string' && (POST_TYPES as readonly string[]).includes(value);
}
