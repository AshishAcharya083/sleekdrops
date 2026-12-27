// Migration 030 against a database of this file's own: built up to 029 with
// PunterGang's platform row and a betting, a pipeline-authored and an Amazon
// link already in affiliate_links, then migrated through 030. The Data API roles exist
// first, so the publishable key's grant and read policy run as on Supabase.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const BETTING_LINK_OFFERS_MIGRATION = '030_betting_link_offers.sql';
// 038 later replaces the address 030 seeds, so this file stops after 030.
const MIGRATION_AFTER_BETTING_LINK_OFFERS = '031_channel_sign_ins.sql';

const scratch = scratchDatabase('agent_betting_link_offers');
if (reachable) await scratch.create();
// The pool binds its target when first imported, so it keeps the scratch
// database once withEnv restores DATABASE_URL.
const { pool, q } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('./pool.js'));
const { migrate } = await import('./migrate.js');
const { asAnon, checkConstraintValues, ensureDataApiRoles, insertPeakOddsBeforeBetting, sqlState } = await import(
  './testFixtures.js'
);
const { OFFER_PLACEMENTS } = await import('./bettingLinks.js');
const { OPEN_SPACES_MODES } = await import('./advertising.js');

/** Every affiliate_links column as 029 left it, for each link the earlier code wrote. */
const LINKS_BEFORE_SQL = `SELECT platform_id, slug, default_url, regions_json, note, expires_at::text, partner_name, edition_id,
                                 created_at, updated_at
                            FROM affiliate_links ORDER BY platform_id, slug`;
let linksBefore: unknown[] = [];

before(async () => {
  if (!reachable) return;
  await ensureDataApiRoles();
  await migrate({ before: BETTING_LINK_OFFERS_MIGRATION });
  await insertPeakOddsBeforeBetting();
  await q(
    `INSERT INTO editions (platform_id, id, name, time_zone, currency, locale)
     VALUES ('peakodds', 'au', 'Australia', 'Australia/Sydney', 'AUD', 'en-AU')`,
  );
  await q(
    `INSERT INTO affiliate_links (platform_id, slug, default_url, partner_name, edition_id, expires_at) VALUES
       ('peakodds', 'sportsbet-au', 'https://www.sportsbet.com.au/join', 'Sportsbet', 'au', '2027-03-01'),
       ('peakodds', 'neds-pipeline', 'https://www.neds.com.au/', NULL, NULL, NULL)`,
  );
  await q(
    `INSERT INTO affiliate_links (platform_id, slug, default_url, regions_json, note)
     VALUES ('sleekdrops', 'sony-wh-1000xm6', 'https://www.amazon.com.au/s?k=Sony',
             '{"network": "amazon", "search": "Sony WH-1000XM6"}', 'Sony WH-1000XM6, used by best-anc-headphones')`,
  );
  linksBefore = await q(LINKS_BEFORE_SQL);
  await migrate({ before: MIGRATION_AFTER_BETTING_LINK_OFFERS });
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('links written before the migration keep every value, with no offer and no offer spaces', { skip }, async () => {
  assert.equal(linksBefore.length, 3);
  assert.deepEqual(await q(LINKS_BEFORE_SQL), linksBefore);
  assert.deepEqual(
    await q('SELECT slug, offer_title, promo_code, terms, placements FROM affiliate_links ORDER BY slug'),
    ['neds-pipeline', 'sony-wh-1000xm6', 'sportsbet-au'].map((slug) => ({
      slug,
      offer_title: null,
      promo_code: null,
      terms: null,
      placements: [],
    })),
  );
});

test('the database allows exactly the offer spaces and open-space modes the agent knows', { skip }, async () => {
  assert.deepEqual(
    await checkConstraintValues('affiliate_links', 'affiliate_links_placements_check'),
    [...OFFER_PLACEMENTS],
  );
  assert.deepEqual(
    await checkConstraintValues('site_advertising', 'site_advertising_open_spaces_check'),
    [...OPEN_SPACES_MODES],
  );
});

test('an unknown offer space, an unknown open-space mode and a site that does not exist are refused', { skip }, async () => {
  assert.equal(
    await sqlState(`UPDATE affiliate_links SET placements = '{home,sidebar}' WHERE slug = 'sportsbet-au'`),
    '23514',
  );
  assert.equal(await sqlState(`UPDATE affiliate_links SET placements = NULL WHERE slug = 'sportsbet-au'`), '23502');
  assert.equal(await sqlState(`UPDATE site_advertising SET open_spaces = 'banner' WHERE platform_id = 'peakodds'`), '23514');
  assert.equal(
    await sqlState(`INSERT INTO site_advertising (platform_id, open_spaces) VALUES ('no-such-site', 'hide')`),
    '23503',
  );
  assert.deepEqual((await q(`SELECT placements FROM affiliate_links WHERE slug = 'sportsbet-au'`))[0], {
    placements: [],
  });
});

test("PunterGang's Advertising settings start with its contact email and 'Your brand here'", { skip }, async () => {
  assert.deepEqual(await q('SELECT platform_id, contact_email, open_spaces FROM site_advertising ORDER BY platform_id'), [
    { platform_id: 'peakodds', contact_email: 'imashish083@gmail.com', open_spaces: 'house' },
  ]);
});

const INSUFFICIENT_PRIVILEGE = '42501';
const isInsufficientPrivilege = (err: unknown): boolean =>
  err instanceof pg.DatabaseError && err.code === INSUFFICIENT_PRIVILEGE;

test("the site's publishable key reads the Advertising settings and cannot change them", { skip }, async () => {
  assert.deepEqual(
    await asAnon("SELECT contact_email, open_spaces FROM site_advertising WHERE platform_id = 'peakodds'"),
    [{ contact_email: 'imashish083@gmail.com', open_spaces: 'house' }],
  );
  await assert.rejects(
    asAnon("UPDATE site_advertising SET open_spaces = 'hide' WHERE platform_id = 'peakodds'"),
    isInsufficientPrivilege,
  );
  await assert.rejects(
    asAnon("INSERT INTO site_advertising (platform_id, open_spaces) VALUES ('sleekdrops', 'hide')"),
    isInsufficientPrivilege,
  );
});

test('every column the migration adds is described', { skip }, async () => {
  const columns = await q<{ table_name: string; column_name: string; comment: string | null }>(
    `SELECT table_name, column_name, col_description((table_name)::regclass, ordinal_position) comment
       FROM information_schema.columns
      WHERE (table_name = 'affiliate_links' AND column_name IN ('offer_title', 'promo_code', 'terms', 'placements'))
         OR table_name = 'site_advertising'`,
  );
  assert.equal(columns.length, 9);
  for (const column of columns) assert.ok(column.comment, `${column.table_name}.${column.column_name} has no comment`);
});

test('running the migration again keeps an edited setting and changes nothing else', { skip }, async () => {
  await q(`UPDATE site_advertising SET contact_email = 'partners@puntergang.example' WHERE platform_id = 'peakodds'`);
  const snapshot = async () => ({
    links: await q('SELECT slug, placements FROM affiliate_links ORDER BY slug'),
    advertising: await q('SELECT platform_id, contact_email, open_spaces FROM site_advertising'),
    placementsCheck: await checkConstraintValues('affiliate_links', 'affiliate_links_placements_check'),
  });
  const migrated = await snapshot();
  await q(readFileSync(new URL(`./migrations/${BETTING_LINK_OFFERS_MIGRATION}`, import.meta.url), 'utf8'));
  assert.deepEqual(await snapshot(), migrated);
  assert.equal(migrated.advertising[0]?.contact_email, 'partners@puntergang.example');
});
