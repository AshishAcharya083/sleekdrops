// The content store helpers against the shared posts table: SleekDrops and
// PeakOdds each hold a post of the same slug, and every helper reads or
// changes only the row of the platform it is asked about.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.ADMIN_TOKEN = 'test-admin-token';

const { reachable, skip } = await import('../db/testDb.js');
const { pool, q } = await import('../db/pool.js');
const { config } = await import('../config.js');
const { insertPost } = await import('../db/testFixtures.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { fetchPublishedBodies, fetchPublishedPosts, getPostHero, listPosts, setPostHero } = await import(
  './contentStore.js'
);

const shared = { contentDatabaseUrl: config.databaseUrl };
const slug = `same-slug-${randomUUID().slice(0, 8)}`;
const HERO = { heroImage: 'https://images.example/sleekdrops.webp', heroAlt: 'Headphones on a desk' };

before(async () => {
  if (!reachable) return;
  await seedPlatforms();
  await insertPost(q, {
    platform_id: 'sleekdrops',
    edition_id: 'au',
    slug,
    title: 'SleekDrops piece',
    frontmatter_json: { title: 'SleekDrops piece', heroImage: HERO.heroImage, heroAlt: HERO.heroAlt },
    body_md: 'SleekDrops body.',
  });
  await insertPost(q, {
    platform_id: 'peakodds',
    edition_id: 'global',
    slug,
    title: 'PeakOdds piece',
    frontmatter_json: { title: 'PeakOdds piece' },
    body_md: 'PeakOdds body.',
  });
});

after(async () => {
  if (reachable) await q('DELETE FROM posts WHERE slug = $1', [slug]);
  await pool.end();
});

test("the Published list shows only its own platform's post of a shared slug", { skip }, async () => {
  const sleekdrops = (await listPosts('sleekdrops', shared)).filter((post) => post.slug === slug);
  const peakodds = (await listPosts('peakodds', shared)).filter((post) => post.slug === slug);

  assert.deepEqual(sleekdrops.map((post) => [post.title, post.hero_image]), [['SleekDrops piece', HERO.heroImage]]);
  assert.deepEqual(peakodds.map((post) => [post.title, post.hero_image]), [['PeakOdds piece', null]]);
});

test("a hero swap changes only its own platform's post of a shared slug", { skip }, async () => {
  assert.deepEqual(await getPostHero('peakodds', shared, slug), { heroImage: null, heroAlt: null });

  const swapped = { heroImage: 'https://images.example/peakodds.webp', heroAlt: 'A packed stadium' };
  assert.equal(await setPostHero('peakodds', shared, slug, swapped), true);

  assert.deepEqual(await getPostHero('peakodds', shared, slug), swapped);
  assert.deepEqual(await getPostHero('sleekdrops', shared, slug), HERO);
});

test('a platform with no post of a slug finds none, even when another platform has one', { skip }, async () => {
  const unknown = `${slug}-elsewhere`;
  await insertPost(q, { platform_id: 'peakodds', edition_id: 'au', slug: unknown });
  try {
    assert.equal(await getPostHero('sleekdrops', shared, unknown), null);
    assert.equal(await setPostHero('sleekdrops', shared, unknown, HERO), false);
  } finally {
    await q('DELETE FROM posts WHERE slug = $1', [unknown]);
  }
});

test("the corpus and the used-topics list read only their own platform's posts", { skip }, async () => {
  const sleekdropsBodies = (await fetchPublishedBodies('sleekdrops', shared, 1000)).filter((row) => row.slug === slug);
  assert.deepEqual(sleekdropsBodies.map((row) => row.body_md), ['SleekDrops body.']);

  const peakoddsTitles = (await fetchPublishedPosts('peakodds', shared)).filter((row) => row.slug === slug);
  assert.deepEqual(peakoddsTitles, [{ slug, title: 'PeakOdds piece' }]);
});
