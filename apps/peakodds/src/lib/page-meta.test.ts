import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageMeta } from './page-meta.ts';

test('a page title and description name the page first, then the site and edition', () => {
  assert.deepEqual(
    pageMeta({ name: 'Australia' }, { heading: 'Football, Round 5', summary: 'Football Round 5 previews' }),
    {
      title: 'Football, Round 5 | PeakOdds Australia',
      description: 'Football Round 5 previews, from the PeakOdds Australia edition.',
    },
  );
  assert.equal(pageMeta({ name: 'Global' }, { heading: 'Tennis', summary: 'x' }).title, 'Tennis | PeakOdds Global');
});
