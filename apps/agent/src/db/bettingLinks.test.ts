// The betting-link slug rule, pinned by the literal examples PeakOdds'
// /go/<slug> redirect (apps/peakodds/src/lib/go-redirect.ts) and the admin
// form (apps/admin/src/betting-links.ts) assert too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './noDatabase.js';
import { BettingLinkError, parseBettingLinkCreate } from './bettingLinks.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';

const createBody = (slug: string) => ({
  slug,
  partner_name: 'Sportsbet',
  default_url: 'https://www.sportsbet.com.au/join',
  edition_id: 'au',
});

test('a betting link can be added under any slug the /go/ redirect resolves', () => {
  for (const slug of ['sportsbet', 'tab-au', 'bet365-global', 'ab']) {
    assert.equal(parseBettingLinkCreate(createBody(slug), peakoddsSeed).slug, slug);
  }
});

test('a slug the /go/ redirect cannot resolve is refused with 400 naming the slug', () => {
  for (const slug of ['a', 'a'.repeat(81), 'Sportsbet', 'bet_365', '-tab', 'tab-', 'tab--au']) {
    assert.throws(
      () => parseBettingLinkCreate(createBody(slug), peakoddsSeed),
      (error: unknown) => error instanceof BettingLinkError && error.status === 400 && /^slug: /.test(error.message),
      slug,
    );
  }
});
