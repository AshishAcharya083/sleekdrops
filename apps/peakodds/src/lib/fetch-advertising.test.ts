import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advertisingFilter, PEAKODDS_PLATFORM_ID } from './content-source.ts';
import { fetchAdvertising } from './fetch-advertising.ts';
import { fakeDataApi } from './service-fakes.ts';

const SOURCE = { supabaseUrl: 'https://shared.supabase.co', publishableKey: 'sb_publishable_test' };

test("PunterGang's settings are read with its filter, ordered by platform", async () => {
  const supabase = fakeDataApi({
    site_advertising: [
      { platform_id: 'sleekdrops', contact_email: null, open_spaces: 'hide' },
      { platform_id: PEAKODDS_PLATFORM_ID, contact_email: 'ads@puntergang.example', open_spaces: 'house' },
    ],
  });

  assert.deepEqual(await fetchAdvertising(SOURCE, { fetch: supabase.fetch }), {
    contact_email: 'ads@puntergang.example',
    open_spaces: 'house',
  });
  const [request] = supabase.requests;
  assert.equal(request.url.pathname, '/rest/v1/site_advertising');
  assert.equal(request.url.searchParams.get('select'), 'contact_email,open_spaces');
  assert.equal(request.url.searchParams.get('order'), 'platform_id.asc');
  for (const [column, filter] of new URLSearchParams(advertisingFilter())) {
    assert.equal(request.url.searchParams.get(column), filter);
  }
});

test('a site with no settings row shows no email and hides its open spaces', async () => {
  const supabase = fakeDataApi({
    site_advertising: [{ platform_id: 'sleekdrops', contact_email: 'ads@sleekdrops.example', open_spaces: 'house' }],
  });
  assert.deepEqual(await fetchAdvertising(SOURCE, { fetch: supabase.fetch }), { contact_email: null, open_spaces: 'hide' });
});

test('a malformed settings row fails the build naming the column', async () => {
  for (const [row, message] of [
    [{ contact_email: null, open_spaces: 'banner' }, 'PeakOdds site_advertising has an invalid open_spaces: expected house or hide'],
    [{ contact_email: 42, open_spaces: 'hide' }, 'PeakOdds site_advertising has an invalid contact_email: expected text or null'],
  ] as const) {
    const supabase = fakeDataApi({ site_advertising: [{ platform_id: PEAKODDS_PLATFORM_ID, ...row }] });
    await assert.rejects(fetchAdvertising(SOURCE, { fetch: supabase.fetch }), { message });
  }
});
