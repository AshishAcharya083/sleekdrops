import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GoLinkRow } from './go-redirect.ts';
import { unresolvedGoLinks } from './unresolved-go-links.ts';

function link(slug: string): GoLinkRow {
  return { slug, default_url: `https://partner.example/${slug}`, expires_at: null };
}

test('a post whose /go/ links all have PeakOdds rows passes', () => {
  const posts = [
    {
      slug: 'afl-grand-final-preview',
      body: 'Compare prices at [Sportsbet](/go/sportsbet-au) or <a href="/go/tab-au">TAB</a>.\n\nAgain: [Sportsbet](/go/sportsbet-au).',
    },
    { slug: 'how-odds-work', body: 'No links here.' },
  ];

  assert.deepEqual(unresolvedGoLinks(posts, [link('sportsbet-au'), link('tab-au')]), []);
});

test('a /go/ slug with no PeakOdds row is reported once, naming the post and the slug', () => {
  const posts = [
    { slug: 'nrl-round-3-preview', body: '[Ladbrokes](/go/ladbrokes-au) and again [here](/go/ladbrokes-au).' },
  ];

  assert.deepEqual(unresolvedGoLinks(posts, [link('sportsbet-au')]), [
    "PeakOdds post 'nrl-round-3-preview' links /go/ladbrokes-au, which has no PeakOdds affiliate_links row",
  ]);
});

test('the build finds the same /go/ slugs in a body as the admin’s remove-in-use check', () => {
  const posts = [{ slug: 'afl-round-1-preview', body: 'See [Sportsbet](/go/sportsbet) or /go/tab-au and /go/sportsbet again.' }];

  assert.deepEqual(unresolvedGoLinks(posts, []), [
    "PeakOdds post 'afl-round-1-preview' links /go/sportsbet, which has no PeakOdds affiliate_links row",
    "PeakOdds post 'afl-round-1-preview' links /go/tab-au, which has no PeakOdds affiliate_links row",
  ]);
});
