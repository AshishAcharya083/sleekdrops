// The Advertising settings routes against a database of this file's own, with
// both sites seeded as the boot step seeds them. The platforms arrive after
// the migrations, so neither site starts with a settings row. No GitHub token
// is set, so every save's rebuild request fails and is reported in its reply.
import '../lib/testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, TEST_ADMIN_TOKEN } from '../api/testClient.js';
import { withEnv } from '../lib/testEnv.js';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

process.env.ADMIN_TOKEN = TEST_ADMIN_TOKEN;

const scratch = scratchDatabase('agent_advertising');
if (reachable) await scratch.create();
// The pool binds its target when first imported, so it, and everything imported
// after it, keeps the scratch database once withEnv restores DATABASE_URL.
const { pool, q } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('./pool.js'));
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { createApp } = await import('../api/server.js');
const { ADVERTISING_HOUSE_NEEDS_EMAIL_ERROR } = await import('./advertising.js');

const PEAKODDS = 'peakodds';
const SLEEKDROPS = 'sleekdrops';

const app = createApp();

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

interface Advertising {
  contact_email: string | null;
  open_spaces: string;
}
interface AdvertisingReply {
  advertising: Advertising;
  rebuild: { dispatched: boolean; dispatch_error: string | null };
}

const settingsOf = (platform: string) => call<{ advertising: Advertising }>(app, platform, '/api/advertising');
const save = (platform: string, body: unknown) =>
  call<AdvertisingReply & { error: string }>(app, platform, '/api/advertising', { method: 'PUT', body });

test('a site that has never saved its settings reads no email and hidden open spaces', { skip }, async () => {
  assert.deepEqual(await settingsOf(SLEEKDROPS), {
    status: 200,
    body: { advertising: { contact_email: null, open_spaces: 'hide' } },
  });
});

test("a site's saved settings are its own, and asking for a rebuild never stops the save", { skip }, async () => {
  const saved = await save(PEAKODDS, { contact_email: ' Partners@PunterGang.example ', open_spaces: 'house' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.advertising, { contact_email: 'Partners@PunterGang.example', open_spaces: 'house' });
  assert.equal(saved.body.rebuild.dispatched, false);
  assert.ok(saved.body.rebuild.dispatch_error, 'the failed request says why');
  assert.deepEqual((await settingsOf(PEAKODDS)).body.advertising, saved.body.advertising);

  // Another site neither sees nor changes them.
  assert.deepEqual((await settingsOf(SLEEKDROPS)).body.advertising, { contact_email: null, open_spaces: 'hide' });
  assert.equal((await save(SLEEKDROPS, { contact_email: null, open_spaces: 'hide' })).status, 200);
  assert.deepEqual((await settingsOf(PEAKODDS)).body.advertising, saved.body.advertising);
  assert.deepEqual(await q('SELECT platform_id, open_spaces FROM site_advertising ORDER BY platform_id'), [
    { platform_id: PEAKODDS, open_spaces: 'house' },
    { platform_id: SLEEKDROPS, open_spaces: 'hide' },
  ]);

  const hidden = await save(PEAKODDS, { contact_email: null, open_spaces: 'hide' });
  assert.deepEqual(hidden.body.advertising, { contact_email: null, open_spaces: 'hide' });
});

test("'Your brand here' with no contact email is refused and nothing is saved", { skip }, async () => {
  const before = (await settingsOf(PEAKODDS)).body.advertising;
  assert.deepEqual(await save(PEAKODDS, { contact_email: null, open_spaces: 'house' }), {
    status: 400,
    body: { error: `contact_email: ${ADVERTISING_HOUSE_NEEDS_EMAIL_ERROR}` },
  });
  assert.deepEqual((await settingsOf(PEAKODDS)).body.advertising, before);
});
