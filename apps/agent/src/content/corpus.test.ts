// The corpus query is the only I/O the scanner depends on, and it runs inside
// a review round. So the things that matter are the SQL it actually sends
// (posts is a live table every website builds from), that it only ever reads
// the platform it is asked about, and that nothing it can hit - an unreachable
// database, a failed query, a platform with no posts yet - is allowed to fail
// the round.
import '../db/noDatabase.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { captureConsole } from '../lib/captureConsole.js';

const { pool } = await import('../db/pool.js');
const { loadPublishedCorpus, DEFAULT_CORPUS_LIMIT } = await import('./corpus.js');
const { detectSlop } = await import('./slop.js');

after(async () => {
  await pool.end();
});

interface Sent {
  sql: string;
  params: unknown[];
}

/** Stand in for the content store, capturing the query and replying with `rows` - or failing with them. */
function stubStore(rows: unknown[] | Error): { sent: Sent[]; restore: () => void } {
  const original = pool.query;
  const sent: Sent[] = [];
  pool.query = (async (sql: string, params: unknown[] = []) => {
    sent.push({ sql, params });
    if (rows instanceof Error) throw rows;
    return { rows };
  }) as unknown as typeof pool.query;
  return { sent, restore: () => { pool.query = original; } };
}

/** Run `fn` with console.warn captured, each warning parsed from its structured log line. */
async function quiet<T>(fn: () => Promise<T>): Promise<{ result: T; warnings: Array<Record<string, unknown>> }> {
  const captured = captureConsole(['warn']);
  try {
    const result = await fn();
    return { result, warnings: captured.lines.map((line) => JSON.parse(line) as Record<string, unknown>) };
  } finally {
    captured.restore();
  }
}

const row = (slug: string, body: string, pubDate: string | null = '2026-03-01') => ({
  slug,
  title: slug.replace(/-/g, ' '),
  body_md: body,
  pub_date: pubDate,
});

test("asks the content store for the platform's published bodies only, newest first, excluding this article", async () => {
  const stub = stubStore([row('best-air-fryers', 'The Ninja AF160 holds 5.7 litres.')]);
  try {
    const corpus = await loadPublishedCorpus('sleekdrops', { excludeSlug: 'best-stick-vacuums' });

    assert.equal(stub.sent.length, 1);
    const [query] = stub.sent;
    assert.match(query.sql, /FROM posts/);
    assert.match(query.sql, /platform_id = \$\d/);
    assert.match(query.sql, /status = 'published'/);
    assert.match(query.sql, /ORDER BY posts\.pub_date DESC/);
    assert.ok(query.params.includes('sleekdrops'), 'the platform is a bound parameter');
    assert.ok(query.params.includes('best-stick-vacuums'));
    assert.ok(query.params.includes(DEFAULT_CORPUS_LIMIT));
    assert.deepEqual(corpus, [
      {
        slug: 'best-air-fryers',
        title: 'best air fryers',
        body: 'The Ninja AF160 holds 5.7 litres.',
        publishedAt: '2026-03-01',
      },
    ]);
  } finally {
    stub.restore();
  }
});

test('a PeakOdds corpus and a SleekDrops corpus each ask for their own platform only', async () => {
  const stub = stubStore([row('a', 'Real prose.')]);
  try {
    await loadPublishedCorpus('peakodds', { excludeSlug: 'afl-grand-final-preview' });
    await loadPublishedCorpus('sleekdrops', { excludeSlug: 'best-stick-vacuums' });

    const [peakodds, sleekdrops] = stub.sent.map((query) => query.params);
    assert.ok(peakodds.includes('peakodds'));
    assert.ok(!peakodds.includes('sleekdrops'));
    assert.ok(sleekdrops.includes('sleekdrops'));
    assert.ok(!sleekdrops.includes('peakodds'));
  } finally {
    stub.restore();
  }
});

test('takes a bare limit as well as an options object, and caps it', async () => {
  const stub = stubStore([row('a', 'Real prose.')]);
  try {
    await loadPublishedCorpus('sleekdrops', 5);
    assert.ok(stub.sent[0].params.includes(5));

    await loadPublishedCorpus('sleekdrops', { limit: 10_000 });
    assert.ok(stub.sent[1].params.includes(100));

    await loadPublishedCorpus('sleekdrops');
    assert.ok(stub.sent[2].params.includes(DEFAULT_CORPUS_LIMIT));
  } finally {
    stub.restore();
  }
});

test('drops rows with no body rather than handing the scanner an empty document', async () => {
  const stub = stubStore([row('a', ''), row('b', '   '), row('c', 'Real prose.', null)]);
  try {
    const corpus = await loadPublishedCorpus('sleekdrops');
    assert.deepEqual(
      corpus.map((d) => d.slug),
      ['c'],
    );
    assert.equal(corpus[0].publishedAt, null);
  } finally {
    stub.restore();
  }
});

test('a failed query warns once, naming the platform, and returns an empty corpus', async () => {
  const stub = stubStore(new Error('relation "posts" does not exist'));
  try {
    const { result, warnings } = await quiet(() => loadPublishedCorpus('peakodds'));
    assert.deepEqual(result, []);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].scope, 'corpus');
    assert.equal(warnings[0].platform_id, 'peakodds');
    assert.match(String(warnings[0].message), /scanning this draft in isolation/);
    assert.match(String(warnings[0].reason), /relation "posts" does not exist/);
  } finally {
    stub.restore();
  }
});

test('an unreachable store warns once and returns an empty corpus, it does not throw', async () => {
  const { result, warnings } = await quiet(() => loadPublishedCorpus('sleekdrops'));
  assert.deepEqual(result, []);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].platform_id, 'sleekdrops');
  assert.match(String(warnings[0].reason), /ECONNREFUSED/);
});

test('a platform with no published posts warns once and returns an empty corpus', async () => {
  const stub = stubStore([]);
  try {
    const { result, warnings } = await quiet(() => loadPublishedCorpus('peakodds'));
    assert.deepEqual(result, []);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].platform_id, 'peakodds');
    assert.match(String(warnings[0].reason), /no published posts/);
    assert.equal(stub.sent.length, 1);
  } finally {
    stub.restore();
  }
});

test('the database dying mid-round does not fail the round', async () => {
  const stub = stubStore(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
  try {
    const { result, warnings } = await quiet(() => loadPublishedCorpus('sleekdrops'));
    assert.deepEqual(result, []);
    assert.match(String(warnings[0].reason), /ECONNRESET/);
  } finally {
    stub.restore();
  }
});

test('what it loads is what detectSlop takes - the reviewer needs no adapter', async () => {
  const opening = `If you want the best portable Bluetooth speaker in Australia right now, buy the
JBL Flip 6. It costs $149 RRP and it is the one we would hand to a friend
without a caveat.

## Why the JBL Flip 6 wins

JBL rates the Flip 6 at 12 hours of playback, and the IP67 rating means a
poolside drop by the pool is survivable and not the end of the speaker.`;
  const stub = stubStore([row('best-portable-bluetooth-speakers', opening)]);
  try {
    const corpus = await loadPublishedCorpus('sleekdrops', { excludeSlug: 'best-stick-vacuums' });
    const draft = opening.replace(/Bluetooth speaker/g, 'stick vacuum').replace(/JBL Flip 6/g, 'Dyson V15');

    const report = detectSlop(draft, { corpus });
    assert.ok(
      report.findings.some((f) => f.category === 'repetition'),
      'a rewrite of a published article is caught through the real load path',
    );
    assert.ok(report.score < detectSlop(draft).score);
  } finally {
    stub.restore();
  }
});
