import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  advertiseContactEmail,
  advertiseEditionsLine,
  advertiseHref,
  advertiseMailto,
  advertiseSpaces,
  assertNoAdvertiseSlugClash,
  editionSwitchHref,
  footerAdvertiseHref,
  footerAdvertiseLink,
  hasAdvertisePage,
  offerCountLabel,
} from './advertise.ts';

const WITH_EMAIL = { contact_email: 'ads@example.test' };

// [repo.mirrored-code]: apps/admin/src/platform.test.ts (siteAdvertiseUrl)
// pins the same paths under its site URL.
test('each edition has its Advertise page at /<edition>/advertise', () => {
  assert.equal(advertiseHref('au'), '/au/advertise');
  assert.equal(advertiseHref('global'), '/global/advertise');
});

test('the footer pill links to its edition\'s page, and to the AU page from a page with no edition', () => {
  assert.equal(footerAdvertiseHref('global'), '/global/advertise');
  assert.equal(footerAdvertiseHref(null), '/au/advertise');
});

test('the pages are built only when the Advertising settings hold a contact address', () => {
  assert.equal(hasAdvertisePage(WITH_EMAIL), true);
  assert.equal(hasAdvertisePage({ contact_email: null }), false);
  assert.equal(hasAdvertisePage({ contact_email: '' }), false);
  assert.equal(hasAdvertisePage({ contact_email: '   ' }), false);
});

test('the contact address is shown trimmed', () => {
  assert.equal(advertiseContactEmail({ contact_email: '  ads@example.test\n' }), 'ads@example.test');
  assert.equal(advertiseContactEmail({ contact_email: null }), null);
});

test('Email us opens a message to the address with the subject URL-encoded', () => {
  assert.equal(
    advertiseMailto('ads@example.test', 'PunterGang'),
    'mailto:ads@example.test?subject=Advertising%20on%20PunterGang',
  );
  assert.equal(advertiseMailto('ads@example.test', 'Punter & Gang'), 'mailto:ads@example.test?subject=Advertising%20on%20Punter%20%26%20Gang');
});

test('the eyebrow names every edition', () => {
  assert.equal(advertiseEditionsLine(), 'AU and Global');
});

test('the spaces are listed in the offers module\'s order with the offers each shows', () => {
  assert.deepEqual(
    advertiseSpaces().map(({ placement, title, capacity }) => [placement, title, capacity]),
    [
      ['home', 'Home offers board', 3],
      ['preview_rail', 'Match preview rail', 1],
      ['guide_end', 'End of guides', 2],
    ],
  );
});

test('a space showing one offer says so, and a larger one says up to how many', () => {
  assert.equal(offerCountLabel(1), '1 offer');
  assert.equal(offerCountLabel(2), 'Up to 2 offers');
  assert.equal(offerCountLabel(3), 'Up to 3 offers');
});

test('the footer pill is left out when there is no contact address', () => {
  assert.equal(footerAdvertiseLink({ contact_email: null }, 'au', '/au'), null);
  assert.equal(footerAdvertiseLink({ contact_email: ' ' }, 'au', '/au'), null);
});

test('the footer pill is current on its Advertise page, built .html path included, and nowhere else', () => {
  assert.deepEqual(footerAdvertiseLink(WITH_EMAIL, 'au', '/au/advertise.html'), { href: '/au/advertise', current: true });
  assert.deepEqual(footerAdvertiseLink(WITH_EMAIL, 'au', '/au/advertise'), { href: '/au/advertise', current: true });
  assert.deepEqual(footerAdvertiseLink(WITH_EMAIL, 'au', '/au/privacy.html'), { href: '/au/advertise', current: false });
  assert.deepEqual(footerAdvertiseLink(WITH_EMAIL, 'global', '/au/advertise.html'), { href: '/global/advertise', current: false });
});

test('on an Advertise page the edition switch keeps to the Advertise page, and elsewhere goes to the edition home', () => {
  assert.equal(editionSwitchHref('au', 'global', '/au/advertise.html'), '/global/advertise');
  assert.equal(editionSwitchHref('au', 'au', '/au/advertise.html'), '/au/advertise');
  assert.equal(editionSwitchHref('au', 'global', '/au/privacy.html'), '/global');
  assert.equal(editionSwitchHref('au', 'global', '/au.html'), '/global');
});

test('a post whose slug would take the Advertise page\'s address fails the build, naming it', () => {
  assert.doesNotThrow(() => assertNoAdvertiseSlugClash('au', [{ slug: 'afl-round-5-preview' }, { slug: 'advertise-guide' }]));
  assert.throws(() => assertNoAdvertiseSlugClash('global', [{ slug: 'advertise' }]), /post 'advertise' would both be \/global\/advertise/);
});
