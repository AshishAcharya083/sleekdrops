import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  scrub,
  redactEmails,
  urlToPath,
  stripUrlQueries,
  CLIENT_ERROR_EVENT,
  EXPERIMENT_PROP_PREFIX,
  type EventProps,
} from './pii.ts';

test('drops free-text fields not on the allowlist', () => {
  const out = scrub({
    search: 'how to cancel my jordan@example.com subscription',
    query: 'noise cancelling headphones for $email',
    comment: 'call me on 555-0100',
    message: 'anything you type',
    email: 'jordan.alvarez-mcgrath@example-domain.co.uk',
    name: 'Jordan Alvarez',
  });
  assert.deepEqual(out, {});
});

test('keeps allowlisted structural dimensions', () => {
  const out = scrub({
    category: 'headphones',
    slug: 'sony-wh-1000xm6',
    position: 3,
    variant: 'hero',
    theme: 'dark',
  });
  assert.deepEqual(out, {
    category: 'headphones',
    slug: 'sony-wh-1000xm6',
    position: 3,
    variant: 'hero',
    theme: 'dark',
  });
});

test('keeps the exposure event dimensions the A/B Testing tab measures on', () => {
  const out = scrub(
    { experiment_key: 'hero_cta_copy', variant_key: 'shorter-copy' },
    '$experiment_viewed',
  );
  assert.deepEqual(out, {
    experiment_key: 'hero_cta_copy',
    variant_key: 'shorter-copy',
  });
});

test('keeps sticky $exp_* stamps on any event, alongside that event\'s own props', () => {
  // Experiment keys are minted in the A/B Testing tab, so they survive by
  // shape rule - a literal allowlist entry could never name them.
  const out = scrub({
    cta: 'Read the latest',
    [`${EXPERIMENT_PROP_PREFIX}hero_cta_copy`]: 'shorter-copy',
    [`${EXPERIMENT_PROP_PREFIX}drop_panel_order`]: 'control',
  });
  assert.deepEqual(out, {
    cta: 'Read the latest',
    $exp_hero_cta_copy: 'shorter-copy',
    $exp_drop_panel_order: 'control',
  });
});

test('still drops properties that only resemble the experiment prefix', () => {
  const out = scrub({ exp_hero: 'x', $experiment: 'y', $exp: 'z' });
  assert.deepEqual(out, {});
});

test('the experiment prefix is not a hole for non-primitive values', () => {
  const out = scrub({
    $exp_nested: { email: 'jordan@example.com' },
    $exp_list: ['a', 'b'],
    $exp_ok: 'control',
  });
  assert.deepEqual(out, { $exp_ok: 'control' });
});

test('the experiment prefix is not a hole for arbitrary payload-supplied names', () => {
  // Both halves of a stamp come from the flag payload rather than from code, so
  // the prefix alone would let anything authored in the A/B Testing tab (or
  // injected into the payload) reach the sink under an unreviewed name.
  const out = scrub({
    '$exp_hero cta': 'control',
    '$exp_<img src=x>': 'control',
    '$exp_notes: call jordan@example.com': 'control',
    [`$exp_${'k'.repeat(65)}`]: 'control',
    $exp_kept: 'control',
  });
  assert.deepEqual(out, { $exp_kept: 'control' });
});

test('an experiment stamp value is capped and never empty', () => {
  const out = scrub({
    $exp_long: 'v'.repeat(65),
    $exp_blank: '',
    $exp_numeric: 1,
    $exp_at_cap: 'v'.repeat(64),
  });
  assert.deepEqual(out, { $exp_at_cap: 'v'.repeat(64) });
});

test('reduces url fields to path, dropping the raw query string', () => {
  const out = scrub({
    url: 'https://sleekdrops.com/guides/best-anc?email=jordan@example.com&q=secret#frag',
    referrer: 'https://google.com/search?q=who+is+jordan',
    path: '/deals?utm_campaign=spring&token=abc',
  });
  assert.deepEqual(out, {
    url: '/guides/best-anc',
    referrer: '/search',
    path: '/deals',
  });
});

test('an absent referrer stays absent rather than being reported as the root', () => {
  // document.referrer is '' on every direct visit. Resolving that against the
  // reduction base would report '/', making a typed-in visit look like one that
  // arrived from the homepage.
  assert.deepEqual(scrub({ referrer: '', url: '', path: '' }), {
    referrer: '',
    url: '',
    path: '',
  });
  assert.equal(urlToPath(''), '');
});

test('keeps the idempotency and visit keys, which the platform counts on', () => {
  const out = scrub({
    event_id: '0b5b7e0a-1d2c-4f3e-8a9b-1c2d3e4f5a6b',
    visit_id: 'aa8002b5-b879-4f8d-993c-0e3fd9b0990a',
  });
  assert.deepEqual(out, {
    event_id: '0b5b7e0a-1d2c-4f3e-8a9b-1c2d3e4f5a6b',
    visit_id: 'aa8002b5-b879-4f8d-993c-0e3fd9b0990a',
  });
});

test('redacts emails embedded in surviving string values', () => {
  const out = scrub({ title: 'Email us at help@sleekdrops.com for support' });
  assert.equal(out.title, 'Email us at [redacted] for support');
});

test('drops null, undefined, and non-primitive values', () => {
  const out = scrub({
    category: null,
    slug: undefined,
    variant: { nested: 'jordan@example.com' },
    position: ['a', 'b'],
  });
  assert.deepEqual(out, {});
});

test('returns an empty object for empty or missing input', () => {
  assert.deepEqual(scrub(), {});
  assert.deepEqual(scrub(null), {});
  assert.deepEqual(scrub({}), {});
});

test('redactEmails handles multiple addresses in one string', () => {
  assert.equal(
    redactEmails('a@b.com and c.d+tag@e-f.co.uk'),
    '[redacted] and [redacted]',
  );
});

test('urlToPath strips query and fragment from absolute and relative inputs', () => {
  assert.equal(urlToPath('https://x.com/a/b?c=d#e'), '/a/b');
  assert.equal(urlToPath('/a/b?c=d'), '/a/b');
  assert.equal(urlToPath('/clean'), '/clean');
});

test('stripUrlQueries drops the query and fragment from an embedded URL', () => {
  assert.equal(
    stripUrlQueries('failed at https://sleekdrops.com/app.js?token=secret#x line 3'),
    'failed at https://sleekdrops.com/app.js line 3',
  );
  assert.equal(stripUrlQueries('no url here'), 'no url here');
});

test('drops the error-only diagnostic fields for a non-error event', () => {
  // `source` is a real structural dimension (utm source) so it survives, but
  // the error-specific fields are dropped outside CLIENT_ERROR_EVENT.
  const out = scrub({
    message: 'TypeError: x is not a function',
    source: 'newsletter',
    lineno: 12,
    colno: 8,
    stack: 'Error\n  at f (app.js:12:8)',
    handled: false,
  });
  assert.deepEqual(out, { source: 'newsletter' });
});

test('keeps the full diagnostic payload for $client_error', () => {
  const out = scrub(
    {
      message: 'TypeError: x is not a function',
      source: 'https://sleekdrops.com/assets/app.js',
      lineno: 12,
      colno: 8,
      stack: 'Error\n  at f (https://sleekdrops.com/assets/app.js:12:8)',
      handled: false,
    },
    CLIENT_ERROR_EVENT,
  );
  assert.deepEqual(out, {
    message: 'TypeError: x is not a function',
    source: 'https://sleekdrops.com/assets/app.js',
    lineno: 12,
    colno: 8,
    stack: 'Error\n  at f (https://sleekdrops.com/assets/app.js:12:8)',
    handled: false,
  });
});

test('scrubs PII out of the surviving $client_error free-text fields', () => {
  const out = scrub(
    {
      message: 'Bad request for jordan@example.com at https://sleekdrops.com/api?token=secret&q=hi',
      source: 'https://sleekdrops.com/app.js?v=deadbeef',
      stack: 'Error: jordan@example.com\n  at https://sleekdrops.com/app.js?token=secret line 1',
    },
    CLIENT_ERROR_EVENT,
  );
  assert.deepEqual(out, {
    message: 'Bad request for [redacted] at https://sleekdrops.com/api',
    source: 'https://sleekdrops.com/app.js',
    stack: 'Error: [redacted]\n  at https://sleekdrops.com/app.js line 1',
  });
});

test('rejects mistyped $client_error fields without crashing', () => {
  const out = scrub(
    {
      message: 'boom',
      lineno: 'not-a-number',
      handled: 'nope',
      stack: 42,
    },
    CLIENT_ERROR_EVENT,
  );
  assert.deepEqual(out, { message: 'boom' });
});

/**
 * The chokepoint drops anything it does not recognise, which is exactly what
 * makes a new dimension fail silently: the event arrives, the property does
 * not, and the code that built it looks correct. Every event added in this
 * coverage pass therefore asserts its whole payload here rather than trusting
 * that the allowlist was remembered.
 */
const NEW_EVENT_PAYLOADS: Record<string, EventProps> = {
  'Listing Viewed': { list_id: 'deals-index', count: 12, page: 2, batch: 1 },
  'Deal Card Clicked': {
    slug: 'ninja-blast',
    brand: 'Ninja',
    placement: 'deal-card',
    position: 2,
    list_id: 'deals-index',
  },
  'Promo Card Clicked': {
    slug: 'brand-15',
    brand: 'Brand',
    placement: 'promo-card',
    position: 0,
    list_id: 'promos-index',
  },
  'Promo Code Copied': { slug: 'brand-15', brand: 'Brand' },
  'Affiliate Link Clicked': {
    slug: 'ninja-blast',
    brand: 'Ninja',
    retailer: 'Amazon',
    placement: 'deal-detail',
    position: 2,
    list_id: 'deals-index',
    click_id: '3f6b1c22-9b1a-4f0e-8c2a-2b4f7d1e5a90',
  },
  // Built by the /go Pages Function, which posts to the ingest endpoints
  // directly. It never passes through this scrub - the allowlist entries are
  // here so one module remains the whole vocabulary, and so a dimension added
  // on the server is reviewed under the same rule as one added in the browser.
  'Affiliate Redirect Served': {
    slug: 'ninja-blast',
    network: 'amazon',
    region: 'au',
    placement: 'deal-detail',
    position: 2,
    click_id: '3f6b1c22-9b1a-4f0e-8c2a-2b4f7d1e5a90',
    trace_id: 'aa11bb22cc33dd44ee55ff6600112233',
  },
  'Article Read': { screen: 'blog-post', slug: 'sony-wh-1000xm6', active_time: '60s+' },
  'Page Viewed': {
    path: '/promos/brand-15',
    referrer: '',
    screen: 'promo-detail',
    category: 'home',
    slug: 'brand-15',
    brand: 'Brand',
  },
  'Methodology Viewed': { method_version: '1.0' },
  'Score Explainer Expanded': { slug: 'harman-kardon-luna-2', band: 'strong' },
  'Trust Badge Clicked': { slug: 'ninja-blast', placement: 'deal-card', badge_kind: 'review-score' },
};

for (const [event, props] of Object.entries(NEW_EVENT_PAYLOADS)) {
  test(`every property of ${event} survives the scrub`, () => {
    assert.deepEqual(scrub(props), props);
  });
}

test('the trust-surface dimensions survive while anything else riding with them is dropped', () => {
  const out = scrub({
    slug: 'ninja-blast',
    placement: 'deal-detail',
    badge_kind: 'review-score',
    band: 'excellent',
    method_version: '1.0',
    email: 'jordan@example.com',
    note: 'it was cheaper in July',
    reviewer: 'Jordan Alvarez',
  });
  assert.deepEqual(out, {
    slug: 'ninja-blast',
    placement: 'deal-detail',
    badge_kind: 'review-score',
    band: 'excellent',
    method_version: '1.0',
  });
});

test('the handled-error attributes survive alongside the diagnostic fields', () => {
  const props = {
    feature: 'clipboard',
    screen: 'promo-detail',
    message: 'Write permission denied',
    stack: 'NotAllowedError: Write permission denied\n  at copyToClipboard',
    handled: true,
  };
  assert.deepEqual(scrub(props, CLIENT_ERROR_EVENT), props);
});

test('keeps the app source and reduces a page-view path to its pathname', () => {
  assert.deepEqual(
    scrub(
      { app_source: 'sleekdrops', path: 'https://sleekdrops.com/guides/refund-rights?email=a%40b.co#faq' },
      'Page Viewed',
    ),
    { app_source: 'sleekdrops', path: '/guides/refund-rights' },
  );
});

// [repo.mirrored-code]: apps/peakodds/src/lib/analytics-events.test.ts pins the
// PunterGang copies to these same examples, so a change to either side fails
// until both agree. Apps never import each other, even in tests.
const REDACTION_EXAMPLES: readonly [string, string][] = [
  ['GET https://site.test/au?token=abc#top failed', 'GET https://site.test/au failed'],
  ['at https://site.test/_astro/odds.js?v=3:1:20', 'at https://site.test/_astro/odds.js'],
  ['"https://site.test/a?b=c" and http://other.test/x#y', '"https://site.test/a" and http://other.test/x'],
  ['mail reader@example.com or a.b+c@mail.example.co.uk', 'mail [redacted] or [redacted]'],
  ['no url or email here', 'no url or email here'],
];

test('free text loses URL query strings, fragments and emails as the PunterGang copy does', () => {
  for (const [text, redacted] of REDACTION_EXAMPLES) assert.equal(redactEmails(stripUrlQueries(text)), redacted, text);
});
