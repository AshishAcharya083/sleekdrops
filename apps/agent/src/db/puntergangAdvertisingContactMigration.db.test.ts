// Migration 038 against a database of this file's own: built up to 037 with
// PunterGang seeded, its Advertising row put back as 030 wrote it, then
// migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const PUNTERGANG_ADVERTISING_CONTACT_MIGRATION = '038_puntergang_advertising_contact.sql';
const SEEDED_BY_030 = 'imashish083@gmail.com';
const CONTACT = 'contact@puntergang.com';

const scratch = scratchDatabase('agent_puntergang_advertising_contact');
if (reachable) await scratch.create();
// The pool binds its target when first imported, so it keeps the scratch
// database once withEnv restores DATABASE_URL.
const { pool, q } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('./pool.js'));
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');

interface AdvertisingRow {
  platform_id: string;
  contact_email: string | null;
  open_spaces: string;
  updated_at: Date;
}

const advertisingRows = () =>
  q<AdvertisingRow>(
    'SELECT platform_id, contact_email, open_spaces, updated_at FROM site_advertising ORDER BY platform_id',
  );

async function setPeakOddsAdvertising(contactEmail: string | null, openSpaces: string): Promise<void> {
  await q(`UPDATE site_advertising SET contact_email = $1, open_spaces = $2 WHERE platform_id = 'peakodds'`, [
    contactEmail,
    openSpaces,
  ]);
}

const runMigration = () =>
  q(readFileSync(new URL(`./migrations/${PUNTERGANG_ADVERTISING_CONTACT_MIGRATION}`, import.meta.url), 'utf8'));

before(async () => {
  if (!reachable) return;
  await migrate({ before: PUNTERGANG_ADVERTISING_CONTACT_MIGRATION });
  await seedPlatforms();
  await setPeakOddsAdvertising(SEEDED_BY_030, 'house');
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test("PunterGang on 030's seeded address moves to contact@puntergang.com and keeps 'Your brand here'", { skip }, async () => {
  const rows = await advertisingRows();
  assert.deepEqual(
    rows.map(({ platform_id, contact_email, open_spaces }) => ({ platform_id, contact_email, open_spaces })),
    [{ platform_id: 'peakodds', contact_email: CONTACT, open_spaces: 'house' }],
  );
});

test('running the migration again changes nothing', { skip }, async () => {
  const migrated = await advertisingRows();
  await runMigration();
  assert.deepEqual(await advertisingRows(), migrated);
});

test('an address an operator saved is kept, and so are its open spaces', { skip }, async () => {
  await setPeakOddsAdvertising('Partners@PunterGang.example', 'hide');
  const saved = await advertisingRows();
  await runMigration();
  assert.deepEqual(await advertisingRows(), saved);
});

test('an address an operator cleared stays cleared', { skip }, async () => {
  await setPeakOddsAdvertising(null, 'hide');
  const saved = await advertisingRows();
  await runMigration();
  assert.deepEqual(await advertisingRows(), saved);
});

test('a database with no PunterGang Advertising row gets none', { skip }, async () => {
  await q(`DELETE FROM site_advertising WHERE platform_id = 'peakodds'`);
  await runMigration();
  assert.deepEqual(await advertisingRows(), []);
});
