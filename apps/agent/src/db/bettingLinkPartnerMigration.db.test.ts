// Migration 026 against a database of this file's own: built up to 025 with a
// pipeline-authored Amazon link already in affiliate_links, then migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const BETTING_LINK_PARTNER_MIGRATION = '026_betting_link_partner.sql';
const AMAZON_LINK = 'sony-wh-1000xm6';

const scratch = scratchDatabase('agent_betting_link_partner');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');

before(async () => {
  if (!reachable) return;
  await migrate({ before: BETTING_LINK_PARTNER_MIGRATION });
  await q(
    `INSERT INTO affiliate_links (platform_id, slug, default_url, note)
     VALUES ('sleekdrops', $1, 'https://www.amazon.com.au/s?k=Sony', 'Sony WH-1000XM6, used by best-anc-headphones')`,
    [AMAZON_LINK],
  );
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

interface ColumnShape {
  column_name: string;
  data_type: string;
  is_nullable: string;
  comment: string | null;
}

async function linkColumns(): Promise<ColumnShape[]> {
  return q<ColumnShape>(
    `SELECT column_name, data_type, is_nullable,
            col_description('affiliate_links'::regclass, ordinal_position) comment
       FROM information_schema.columns
      WHERE table_name = 'affiliate_links' AND column_name IN ('partner_name', 'edition_id')
      ORDER BY column_name`,
  );
}

test('affiliate links carry an optional partner name and edition, each described', { skip }, async () => {
  const columns = await linkColumns();
  assert.deepEqual(
    columns.map(({ column_name, data_type, is_nullable }) => ({ column_name, data_type, is_nullable })),
    [
      { column_name: 'edition_id', data_type: 'text', is_nullable: 'YES' },
      { column_name: 'partner_name', data_type: 'text', is_nullable: 'YES' },
    ],
  );
  for (const column of columns) assert.ok(column.comment, `${column.column_name} has no comment`);
});

test('links written before the migration keep no partner and no edition', { skip }, async () => {
  assert.deepEqual(
    await q('SELECT slug, partner_name, edition_id FROM affiliate_links WHERE platform_id = $1', ['sleekdrops']),
    [{ slug: AMAZON_LINK, partner_name: null, edition_id: null }],
  );
});

test('running the partner-name migration again changes nothing', { skip }, async () => {
  const sql = readFileSync(new URL(`./migrations/${BETTING_LINK_PARTNER_MIGRATION}`, import.meta.url), 'utf8');
  const migrated = await linkColumns();
  await q(sql);
  assert.deepEqual(await linkColumns(), migrated);
});
