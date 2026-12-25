// What an adapter posts for a queued item: the payload the per-channel
// renderer composed for it, read off the row once it exists.
//
// A port rather than a direct call so an adapter's flow can be driven without a
// copy model, an image model or a bucket.
import { q } from '../../db/pool.js';
import { siteTargetFor } from '../../platform/publishTarget.js';
import { storeRenderedPayload } from '../queue.js';
import { render, renderForItem, type RenderDeps } from '../render/index.js';
import type { DistributableArticle, DistributionItem, LinkPlacement, RenderedPayload } from '../types.js';

/**
 * The payload an item ships, and the re-composition an adapter needs when the
 * one it was rendered with will not do - a placement that turned out to be
 * unaffordable, or an image that was missing when it was first composed.
 */
export interface PayloadRenderer {
  /** Rendered on the first attempt, read back on every one after it. */
  forItem(item: DistributionItem): Promise<RenderedPayload>;
  /**
   * Re-compose this item for `placement` and keep the result on the row. The
   * placement of what comes back is not necessarily the one asked for: a post
   * with no image we may upload resolves back to 'in_body'. Null when there is
   * no article left to render from.
   */
  forPlacement(item: DistributionItem, placement: LinkPlacement): Promise<RenderedPayload | null>;
}

/** The article a queued item points at, in the shape the renderer reads. */
async function distributableArticle(item: DistributionItem): Promise<DistributableArticle | null> {
  if (!item.articleId) return null;
  const [row] = await q<DistributableArticle>(
    `SELECT id, platform_id, slug, title, frontmatter, hero_image_url, hero_image_source, keyword_plan
       FROM articles WHERE id = $1`,
    [item.articleId],
  );
  return row ?? null;
}

/**
 * The real renderer, over the copy model, image model and bucket `deps` names
 * (the live ones unless a test stands in for them). An article that has been
 * deleted since the item was queued leaves the baseline payload the publish
 * stage wrote, which is still postable - it just cannot be re-composed.
 */
export function createDatabaseRenderer(deps: RenderDeps = {}): PayloadRenderer {
  return {
    async forItem(item) {
      const article = await distributableArticle(item);
      if (!article) return item.payload;
      return renderForItem(item, article, await siteTargetFor(article.platform_id, item.slug), deps);
    },
    async forPlacement(item, placement) {
      const article = await distributableArticle(item);
      if (!article) return null;
      const target = await siteTargetFor(article.platform_id, item.slug);
      const payload = await render(article, target, item.provider, placement, deps);
      await storeRenderedPayload(item.id, payload);
      return payload;
    },
  };
}

export const databaseRenderer: PayloadRenderer = createDatabaseRenderer();
