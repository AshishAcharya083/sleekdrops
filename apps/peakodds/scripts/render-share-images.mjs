// Writes each post's share image, the PNG its Open Graph and X card tags name,
// to dist/share/<edition>/<slug>.png, and the site's share image every other
// page names to SITE_SHARE_IMAGE's path. A post with art shares its copy under
// dist/art, cropped to ART_SHARE_IMAGE_FIT; the other images are drawn by
// src/lib/share-image.ts, from the post's wide artwork and from the logo mark
// in public/brand. This script renders them.
// Run by the build script after astro build, before check-built-site.mjs.

import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { plural } from '../src/lib/format.ts';
import { CONTENT_CACHE_FILE, loadPosts } from '../src/lib/posts.ts';
import { SITE_LOGO_PATH } from '../src/data/site.ts';
import {
  ART_SHARE_IMAGE_FIT,
  SHARE_IMAGE_DIR,
  SITE_SHARE_IMAGE,
  shareImageHref,
  shareImageSvg,
  siteShareImageSvg,
} from '../src/lib/share-image.ts';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(APP_ROOT, 'dist');
const SHARE_DIR = resolve(DIST, SHARE_IMAGE_DIR);
const STYLES = resolve(APP_ROOT, 'src/styles');

try {
  const [posts, tokensCss, globalCss, logoSvg] = await Promise.all([
    loadPosts(resolve(APP_ROOT, CONTENT_CACHE_FILE)),
    readFile(resolve(STYLES, 'tokens.css'), 'utf8'),
    readFile(resolve(STYLES, 'global.css'), 'utf8'),
    readFile(resolve(APP_ROOT, `public${SITE_LOGO_PATH}`), 'utf8'),
  ]);
  await rm(SHARE_DIR, { recursive: true, force: true });
  await mkdir(SHARE_DIR, { recursive: true });
  await sharp(Buffer.from(siteShareImageSvg({ tokensCss, globalCss }, logoSvg)))
    .png()
    .toFile(resolve(DIST, `.${SITE_SHARE_IMAGE.href}`));
  for (const post of posts) {
    const target = resolve(DIST, `.${shareImageHref(post)}`);
    if (!target.startsWith(`${SHARE_DIR}${sep}`)) {
      throw new Error(`Post '${post.slug}' has a slug that would write its share image outside dist/${SHARE_IMAGE_DIR}`);
    }
    await mkdir(dirname(target), { recursive: true });
    const image = post.art
      ? sharp(resolve(DIST, `.${post.art.href}`)).resize(ART_SHARE_IMAGE_FIT)
      : sharp(Buffer.from(shareImageSvg(post, { tokensCss, globalCss })));
    await image.png().toFile(target);
  }
  const withArt = posts.filter((post) => post.art !== null).length;
  console.log(
    `[render-share-images] wrote the site's share image and ${plural(posts.length, 'post share image')} (${withArt} from the post's art) to dist/${SHARE_IMAGE_DIR}`,
  );
} catch (error) {
  console.error(`\n[render-share-images] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
