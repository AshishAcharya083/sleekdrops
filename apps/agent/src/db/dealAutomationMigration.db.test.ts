// Migration 039 against a database of this file's own: built up to 038 with a
// deal an operator took down and a watched page, and migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const DEAL_AUTOMATION_MIGRATION = '039_deal_automation.sql';

const scratch = scratchDatabase('agent_deal_automation_migration');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { asAnon, checkConstraintValues, ensureDataApiRoles, insertDeal, sqlState } = await import('./testFixtures.js');
const { DEAL_TAKE_DOWN_REASONS } = await import('./deals.js');

const SLEEKDROPS = 'sleekdrops';
const WATCHED_PAGE = 'https://www.kogan.com/au/buy/before-039';

let downId = '';

before(async () => {
  if (!reachable) return;
  await ensureDataApiRoles();
  await migrate({ before: DEAL_AUTOMATION_MIGRATION });
  await seedPlatforms();
  downId = (await insertDeal(SLEEKDROPS, { status: 'taken_down' })).id;
  await q(
    `INSERT INTO deal_watch_items (platform_id, page_url, retailer, watch_until)
     VALUES ($1, $2, 'Kogan', now() + interval '90 days')`,
    [SLEEKDROPS, WATCHED_PAGE],
  );
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('the database allows exactly the take-down reasons the agent knows after the upgrade', { skip }, async () => {
  assert.deepEqual(await checkConstraintValues('deals', 'deals_taken_down_reason_check'), [...DEAL_TAKE_DOWN_REASONS]);
});

test('a deal taken down before the upgrade keeps its reason, and the agent can take one down for its own', { skip }, async () => {
  assert.deepEqual(await q(`SELECT status, taken_down_reason FROM deals WHERE id = $1`, [downId]), [
    { status: 'taken_down', taken_down_reason: 'operator' },
  ]);
  const live = await insertDeal(SLEEKDROPS);
  assert.equal(await sqlState(`UPDATE deals SET status = 'taken_down', taken_down_reason = 'price_rose' WHERE id = $1`, [live.id]), null);
  assert.equal(
    await sqlState(`UPDATE deals SET taken_down_reason = 'price_changed' WHERE id = $1`, [live.id]),
    '23514',
  );
  // The pairing of reason and status still holds: no reason on a deal not taken down.
  assert.equal(await sqlState(`UPDATE deals SET status = 'live' WHERE id = $1`, [live.id]), '23514');
});

test('a page watched before the upgrade is unclaimed and has never been tried', { skip }, async () => {
  assert.deepEqual(
    await q(`SELECT claimed_by, lease_expires_at, last_attempt_at FROM deal_watch_items WHERE page_url = $1`, [WATCHED_PAGE]),
    [{ claimed_by: null, lease_expires_at: null, last_attempt_at: null }],
  );
});

test('a scout lease is claimed by a copy with its lapse time, or by none', { skip }, async () => {
  assert.equal(
    await sqlState(`INSERT INTO deal_scout_leases (platform_id, claimed_by) VALUES ('sleekdrops', 'copy-a')`),
    '23514',
  );
  assert.equal(await sqlState(`INSERT INTO deal_scout_leases (platform_id) VALUES ('no-such-platform')`), '23503');
  assert.equal(await sqlState(`INSERT INTO deal_retailer_reads (retailer_id) VALUES ('JB Hi-Fi')`), '23514');
});

const INSUFFICIENT_PRIVILEGE = '42501';
const isInsufficientPrivilege = (err: unknown): boolean =>
  err instanceof pg.DatabaseError && err.code === INSUFFICIENT_PRIVILEGE;

test("the site's publishable key cannot read or write the scout leases or the retailer reads", { skip }, async () => {
  for (const table of ['deal_scout_leases', 'deal_retailer_reads']) {
    await assert.rejects(asAnon(`SELECT 1 FROM ${table}`), isInsufficientPrivilege, table);
    await assert.rejects(asAnon(`DELETE FROM ${table}`), isInsufficientPrivilege, table);
  }
  assert.deepEqual(
    await q(
      `SELECT relname, relrowsecurity FROM pg_class
        WHERE relname IN ('deal_scout_leases', 'deal_retailer_reads') ORDER BY relname`,
    ),
    [
      { relname: 'deal_retailer_reads', relrowsecurity: true },
      { relname: 'deal_scout_leases', relrowsecurity: true },
    ],
  );
});

test('every column the migration adds is described', { skip }, async () => {
  const columns = await q<{ table_name: string; column_name: string; comment: string | null }>(
    `SELECT table_name, column_name, col_description((table_name)::regclass, ordinal_position) comment
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (table_name IN ('deal_scout_leases', 'deal_retailer_reads')
             OR (table_name = 'deal_watch_items' AND column_name IN ('claimed_by', 'lease_expires_at', 'last_attempt_at')))`,
  );
  assert.equal(columns.length, 4 + 2 + 3);
  for (const column of columns) assert.ok(column.comment, `${column.table_name}.${column.column_name} has no comment`);
});

test('running the migration again changes nothing', { skip }, async () => {
  const sql = readFileSync(new URL(`./migrations/${DEAL_AUTOMATION_MIGRATION}`, import.meta.url), 'utf8');
  await q(sql);
  assert.deepEqual(await checkConstraintValues('deals', 'deals_taken_down_reason_check'), [...DEAL_TAKE_DOWN_REASONS]);
  assert.deepEqual(await q(`SELECT taken_down_reason FROM deals WHERE id = $1`, [downId]), [{ taken_down_reason: 'operator' }]);
});
