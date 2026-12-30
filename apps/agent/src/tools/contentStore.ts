// The posts and affiliate_links tables every platform's website builds from
// (apps/sleekdrops/scripts/fetch-content.mjs reads the same two). Migrations 019 and
// 022 create them in the pipeline's own database, and every platform
// publishes there.
//
// Every call names the platform whose rows it reads or writes: the tables are
// keyed by (platform_id, slug), so a slug alone never says whose post it is,
// and there is no default platform.
import { goSlugsIn } from '../content/contract.js';
import { q } from '../db/pool.js';

export interface PublishedPostRow {
  slug: string;
  status: string;
  title: string;
  category: string;
  post_type: string;
  author: string;
  /** YYYY-MM-DD. */
  pub_date: string;
  /** UTC, `YYYY-MM-DD HH:MM:SS` - the shape the admin list has always shown. */
  updated_at: string;
  /** Pulled out of frontmatter_json so the admin list can show the hero. */
  hero_image: string | null;
  hero_alt: string | null;
  edition_id: string;
  event_starts_at: Date | null;
}

// Dates are formatted in SQL: `pg` reads a DATE back as a Date at *local*
// midnight, so formatting it here would move it a day in any timezone ahead of
// UTC (see publisher.ts).

/** Every post row (published and draft) of one platform — the admin "Published" list. */
export async function listPosts(platformId: string): Promise<PublishedPostRow[]> {
  return q<PublishedPostRow>(
    `SELECT slug, status, title, category, post_type, author,
            to_char(pub_date, 'YYYY-MM-DD') pub_date,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') updated_at,
            frontmatter_json ->> 'heroImage' hero_image,
            frontmatter_json ->> 'heroAlt' hero_alt,
            edition_id, event_starts_at
     FROM posts WHERE platform_id = $1 ORDER BY posts.pub_date DESC, slug`,
    [platformId],
  );
}

/** A published post with no hero, as the art director reads it. */
export interface PostWithoutHeroRow {
  slug: string;
  edition_id: string;
  title: string;
  category: string;
  dek: string | null;
  body_md: string;
  event_starts_at: Date | null;
}

/**
 * Up to `limit` of a platform's published posts that have no hero image: the
 * posts never tried first, then those whose last failed try is longest ago,
 * each group the one whose event is oldest first, then the posts tied to no
 * event, oldest first. A post tried less than `retryAfterHours` ago is left
 * out, so one that keeps failing never holds up the rest.
 */
export async function postsWithoutHero(
  platformId: string,
  limit: number,
  retryAfterHours: number,
): Promise<PostWithoutHeroRow[]> {
  return q<PostWithoutHeroRow>(
    `SELECT p.slug, p.edition_id, p.title, p.category, p.frontmatter_json ->> 'dek' dek, p.body_md, p.event_starts_at
     FROM posts p
     LEFT JOIN post_art_attempts a ON a.platform_id = p.platform_id AND a.slug = p.slug
     WHERE p.platform_id = $1 AND p.status = 'published' AND coalesce(p.frontmatter_json ->> 'heroImage', '') = ''
       AND (a.last_tried_at IS NULL OR a.last_tried_at <= now() - make_interval(hours => $3))
     ORDER BY a.last_tried_at ASC NULLS FIRST, p.event_starts_at ASC NULLS LAST, p.pub_date ASC, p.slug
     LIMIT $2`,
    [platformId, limit, retryAfterHours],
  );
}

/** Note that drawing a post's art was tried just now and left it without a picture. */
export async function recordPostArtAttempt(platformId: string, slug: string): Promise<void> {
  await q(
    `INSERT INTO post_art_attempts (platform_id, slug) VALUES ($1, $2)
     ON CONFLICT (platform_id, slug) DO UPDATE SET last_tried_at = now()`,
    [platformId, slug],
  );
}

/** A published body, for the scanner's cross-corpus repetition metrics. */
export interface PublishedBodyRow {
  slug: string;
  title: string;
  body_md: string;
  pub_date: string | null;
}

/**
 * The most recently published bodies, newest first. The content store is
 * where published content lives, so it is also the corpus: no mirror to keep
 * in sync, and articles that went out before the scanner existed are in it
 * already.
 */
export async function fetchPublishedBodies(
  platformId: string,
  limit: number,
  excludeSlug?: string | null,
): Promise<PublishedBodyRow[]> {
  return q<PublishedBodyRow>(
    `SELECT slug, title, body_md, to_char(pub_date, 'YYYY-MM-DD') pub_date
     FROM posts
     WHERE platform_id = $1 AND status = 'published' AND body_md IS NOT NULL AND slug <> $2
     ORDER BY posts.pub_date DESC, slug
     LIMIT $3`,
    [platformId, excludeSlug ?? '', limit],
  );
}

export interface PostHero {
  heroImage: string | null;
  heroAlt: string | null;
}

/**
 * Set (or clear) the hero fields inside a post's frontmatter, leaving every
 * other key untouched. heroAlt is deleted rather than set to null: the
 * website's frontmatter schema takes an optional string, and a null would fail
 * the site build. Accepts the frontmatter as the object a JSONB column reads
 * back as, or as JSON text; malformed text throws instead of being overwritten
 * — the rest of that frontmatter is the only copy of the post's title, dek and
 * tags.
 */
export function patchHeroFrontmatter(
  frontmatter: string | Record<string, unknown>,
  hero: PostHero,
): Record<string, unknown> {
  let parsed: unknown = frontmatter;
  if (typeof frontmatter === 'string') {
    try {
      parsed = JSON.parse(frontmatter);
    } catch {
      throw new Error('the post\'s frontmatter is not valid JSON — refusing to overwrite it');
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('the post\'s frontmatter is not an object — refusing to overwrite it');
  }
  const patched = { ...(parsed as Record<string, unknown>) };
  delete patched.heroAlt;
  if (hero.heroImage) {
    patched.heroImage = hero.heroImage;
    if (hero.heroAlt) patched.heroAlt = hero.heroAlt;
  } else {
    delete patched.heroImage;
  }
  return patched;
}

/** The hero a live post currently carries, or null when there is no such post. */
export async function getPostHero(
  platformId: string,
  slug: string,
): Promise<PostHero | null> {
  const [post] = await q<{ hero_image: string | null; hero_alt: string | null }>(
    `SELECT frontmatter_json ->> 'heroImage' hero_image,
            frontmatter_json ->> 'heroAlt' hero_alt
     FROM posts WHERE platform_id = $1 AND slug = $2`,
    [platformId, slug],
  );
  return post ? { heroImage: post.hero_image, heroAlt: post.hero_alt } : null;
}

/**
 * Rewrite a live post's hero image in place. Deliberately does NOT stamp
 * `updatedDate`: swapping a photo is not an editorial revision, and the site
 * shows that date to readers.
 */
export async function setPostHero(
  platformId: string,
  slug: string,
  hero: PostHero,
): Promise<boolean> {
  const [post] = await q<{ frontmatter_json: Record<string, unknown> }>(
    'SELECT frontmatter_json FROM posts WHERE platform_id = $1 AND slug = $2',
    [platformId, slug],
  );
  if (!post) return false;
  const frontmatter = patchHeroFrontmatter(post.frontmatter_json, hero);
  await q(
    'UPDATE posts SET frontmatter_json = $3::jsonb, updated_at = now() WHERE platform_id = $1 AND slug = $2',
    [platformId, slug, JSON.stringify(frontmatter)],
  );
  return true;
}

/**
 * Delete a platform's post so the next site build no longer includes it, plus
 * any of its pipeline-authored affiliate links that no remaining post of the
 * same platform references.
 * (Hand-curated link rows — no "used by" note — are left alone: static pages
 * like deals/promos may point at them.)
 */
export async function deletePost(
  platformId: string,
  slug: string,
): Promise<{ removedLinks: string[] } | null> {
  const [post] = await q<{ body_md: string }>(
    'SELECT body_md FROM posts WHERE platform_id = $1 AND slug = $2',
    [platformId, slug],
  );
  if (!post) return null;
  const candidates = goSlugsIn(post.body_md ?? '');

  await q('DELETE FROM posts WHERE platform_id = $1 AND slug = $2', [platformId, slug]);

  const removedLinks: string[] = [];
  if (candidates.length > 0) {
    const remaining = await q<{ body_md: string }>('SELECT body_md FROM posts WHERE platform_id = $1', [
      platformId,
    ]);
    const stillUsed = new Set(remaining.flatMap((r) => goSlugsIn(r.body_md ?? '')));
    for (const linkSlug of candidates) {
      if (stillUsed.has(linkSlug)) continue;
      const deleted = await q<{ slug: string }>(
        "DELETE FROM affiliate_links WHERE platform_id = $1 AND slug = $2 AND note LIKE '%used by%' RETURNING slug",
        [platformId, linkSlug],
      );
      if (deleted.length > 0) removedLinks.push(linkSlug);
    }
  }
  return { removedLinks };
}

/** Slugs + titles of every post a platform already published or parked — the "topics we've used" list. */
export async function fetchPublishedPosts(
  platformId: string,
): Promise<Array<{ slug: string; title: string }>> {
  const rows = await q<{ slug: string; title: string | null }>(
    "SELECT slug, frontmatter_json ->> 'title' title FROM posts WHERE platform_id = $1 ORDER BY slug",
    [platformId],
  );
  return rows.map((r) => ({ slug: r.slug, title: r.title ?? r.slug }));
}

/**
 * Slugs of a platform's published posts whose body links /go/<goSlug>. The
 * substring match only narrows the rows read; goSlugsIn decides, so a link to
 * /go/bet365-au never counts as one to /go/bet365.
 */
export async function publishedPostsLinking(platformId: string, goSlug: string): Promise<string[]> {
  const rows = await q<{ slug: string; body_md: string }>(
    `SELECT slug, body_md FROM posts
     WHERE platform_id = $1 AND status = 'published' AND strpos(body_md, $2) > 0
     ORDER BY slug`,
    [platformId, `/go/${goSlug}`],
  );
  return rows.filter((row) => goSlugsIn(row.body_md).includes(goSlug)).map((row) => row.slug);
}
