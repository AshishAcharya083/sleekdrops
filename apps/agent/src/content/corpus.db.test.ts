// The corpus against the shared posts table: SleekDrops and PeakOdds each hold
// a published post of the same slug, and a review on one platform is only ever
// measured against its own platform's body.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const { reachable, skip } = await import('../db/testDb.js');
const { pool, q } = await import('../db/pool.js');
const { insertPost } = await import('../db/testFixtures.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { loadPublishedCorpus } = await import('./corpus.js');

const slug = `corpus-shared-slug-${randomUUID().slice(0, 8)}`;
// Newer than anything another suite writes, so the post is inside the capped corpus.
const PUB_DATE = '2099-01-01';

before(async () => {
  if (!reachable) return;
  await seedPlatforms();
  await insertPost(q, {
    platform_id: 'sleekdrops',
    edition_id: 'au',
    slug,
    pub_date: PUB_DATE,
    body_md: 'The Dyson V15 holds 0.76 litres and runs for an hour.',
  });
  await insertPost(q, {
    platform_id: 'peakodds',
    edition_id: 'global',
    slug,
    pub_date: PUB_DATE,
    body_md: 'Collingwood start as favourites at the MCG on Saturday.',
  });
});

after(async () => {
  if (reachable) await q('DELETE FROM posts WHERE slug = $1', [slug]);
  await pool.end();
});

async function bodiesOf(platformId: string): Promise<string[]> {
  const corpus = await loadPublishedCorpus(platformId);
  return corpus.filter((doc) => doc.slug === slug).map((doc) => doc.body);
}

test("a PeakOdds review is measured only against PeakOdds' published posts", { skip }, async () => {
  assert.deepEqual(await bodiesOf('peakodds'), ['Collingwood start as favourites at the MCG on Saturday.']);
});

test("a SleekDrops review is measured only against SleekDrops' published posts", { skip }, async () => {
  assert.deepEqual(await bodiesOf('sleekdrops'), ['The Dyson V15 holds 0.76 litres and runs for an hour.']);
});
