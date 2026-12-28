// The byline registry is the one place two apps have to agree: the pipeline
// writes to a beat's voice, and the site renders that beat as a tag on the
// team byline. A beat the site does not know about publishes under nothing,
// and a voice that drifts stops changing the prose - silently, because both
// halves keep working on their own. So the mirror is asserted, not commented.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AUTHORS,
  BADGE_KINDS,
  BYLINE_NAME,
  bylineFor,
  claimSchema,
  ENABLED_BADGE_KINDS,
  frontmatterSchema,
  goSlugsIn,
  isWebUrl,
  launchSchema,
  METHOD_VERSIONS,
  parseOffsetTimestamp,
  PROVENANCES,
  sourceSchema,
  storedHeroImage,
  storedPageFacts,
  SUB_SCORE_TOLERANCE,
  validateArticle,
  voiceById,
  voiceFor,
  withoutGoLink,
} from './contract.js';
import { promptContextFromSeed } from '../agents/context.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { sleekdropsSeed } from '../platform/sleekdrops/index.js';
import { beats, EDITORIAL_TEAM, listBeats } from '../../../sleekdrops/src/data/authors.ts';
import * as trust from '../../../sleekdrops/src/lib/trust.ts';

test('the site publishes under one byline, and the beat is a tag on it', () => {
  assert.equal(EDITORIAL_TEAM.name, BYLINE_NAME);
  assert.equal(bylineFor(AUTHORS[0]), BYLINE_NAME, 'the house voice adds no tag');
  const tech = voiceById(sleekdropsSeed.platform, 'tech');
  assert.ok(tech);
  assert.equal(bylineFor(tech), 'SleekDrops Editorial Team - Tech');
  // A named desk or a "staff" byline promises a staffed team behind it.
  for (const author of AUTHORS) {
    assert.doesNotMatch(author.label, /desk|staff/i, `"${author.label}" implies a team of its own`);
  }
});

test('the beat voices the pipeline writes to are the ones the site renders', () => {
  assert.deepEqual(
    AUTHORS.map((a) => ({ id: a.id, label: a.label, voice: a.voice })),
    listBeats().map((b) => ({ id: b.id, label: b.label, voice: b.voice })),
  );
  assert.deepEqual(Object.keys(beats), AUTHORS.map((a) => a.id));
});

test('a beat id the site cannot render never reaches frontmatter', () => {
  // The site falls back to the house voice for an id it does not know, which
  // is the right behaviour for a published post but the wrong one for an
  // assembly: a byline nobody chose would ship without anyone noticing.
  assert.equal(frontmatterSchema.shape.author.safeParse('home').success, true);
  assert.equal(frontmatterSchema.shape.author.safeParse('home-desk').success, false);
});

test('a URL that opens no page never reaches frontmatter', () => {
  // `z.string().url()` accepts `javascript:` and `data:`, so the field that
  // ends up in an `href` on the published page has to check the scheme
  // itself. Research is cleared of such an address when it is filed; this is
  // the contract saying so, for the values that arrive any other way - an
  // operator edit, a re-assembly over older research, a hand-written post.
  const hostile = ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///etc/passwd'];
  const onNoSite = ['http:///url?opi=89978449', 'https://notebookcheck/review'];
  for (const url of [...hostile, ...onNoSite]) {
    assert.equal(launchSchema.safeParse({ product: 'iPhone 18 Pro', releaseDate: '2026-09-11', sourceUrl: url }).success, false, url);
    // The list of sources is what the page's citation markers are numbered against, so older research keeps its rows.
    assert.equal(sourceSchema.safeParse({ url }).success, onNoSite.includes(url), url);
    const claim = { subject: 'iPhone 18 Pro', metric: 'Peak brightness', tier: 'manufacturer' as const, value: '3,000 nits', attribution: 'Apple' };
    assert.equal(claimSchema.safeParse({ ...claim, sourceUrl: url }).success, false, url);
    assert.equal(
      claimSchema.safeParse({ ...claim, claimed: { value: '3,000 nits', by: 'Apple', sourceUrl: url } }).success,
      false,
      url,
    );
    assert.equal(isWebUrl(url), false, url);
  }
  assert.equal(
    launchSchema.safeParse({ product: 'iPhone 18 Pro', releaseDate: '2026-09-11', sourceUrl: 'https://www.apple.com/au/newsroom/' }).success,
    true,
  );
  assert.equal(sourceSchema.safeParse({ url: 'http://www.gsmarena.com/x' }).success, true, 'plain http still opens');
});

test('a source is dated to a day the calendar has', () => {
  const dated = (date: string) => sourceSchema.safeParse({ url: 'https://www.gsmarena.com/x', date }).success;
  assert.deepEqual(['2026', '2026-06', '2026-06-30'].map(dated), [true, true, true]);
  assert.deepEqual(['2026-06-31', '2026-13', '2026-00-00'].map(dated), [false, false, false]);
});

test('the facts beside a stored page are read field by field, without one that breaks the contract', () => {
  const facts = {
    picks: [{ name: 'Coleman mat', goSlug: 'coleman-mat', price: 'A$49' }],
    claims: [{ subject: 'Coleman mat', metric: 'Cool for', tier: 'manufacturer', value: '3 hours', attribution: 'Coleman' }],
    launch: { product: 'Coleman mat', releaseDate: '2026-11-02' },
    sources: [{ url: 'https://www.choice.com.au/mats', publisher: 'Choice' }],
  };
  assert.deepEqual(storedPageFacts({ ...facts, title: 'Dog cooling mats' }), facts);
  for (const field of Object.keys(facts)) {
    assert.deepEqual(storedPageFacts({ ...facts, [field]: 'none' }), { ...facts, [field]: undefined }, field);
  }
  assert.deepEqual(Object.values(storedPageFacts(null)), [undefined, undefined, undefined, undefined]);
});

test('a byline belongs to the platform publishing it', () => {
  const tech = voiceById(sleekdropsSeed.platform, 'tech');
  assert.ok(tech);
  assert.equal(bylineFor(tech, 'Testbrand Desk'), 'Testbrand Desk - Tech');
  assert.equal(bylineFor(AUTHORS[0], 'Testbrand Desk'), 'Testbrand Desk');
});

test('a time is only a time with its offset', () => {
  assert.equal(parseOffsetTimestamp('2026-07-18T19:35:00+10:00')?.toISOString(), '2026-07-18T09:35:00.000Z');
  assert.equal(parseOffsetTimestamp('2026-07-18T09:35Z')?.toISOString(), '2026-07-18T09:35:00.000Z');
  for (const value of ['2026-07-18T19:35:00', '2026-07-18', '18 July 7:35pm', '2026-13-40T99:99:00Z', '', null, 1]) {
    assert.equal(parseOffsetTimestamp(value), null, String(value));
  }
});

test('the category and post type are checked against the platform publishing the piece', () => {
  const { platform } = promptContextFromSeed(sleekdropsSeed, 'au');
  const frontmatter = {
    title: 'T',
    dek: 'D',
    category: 'Home',
    postType: 'guide',
    author: 'home',
    tags: ['t'],
    pubDate: '2026-07-13',
    readTime: 3,
    cover: 'fill-1',
  };
  assert.deepEqual(validateArticle('Body.', frontmatter, [], platform), []);
  const narrow = { ...platform, name: 'Narrow', categories: ['Tech'], postTypes: ['article'] };
  assert.deepEqual(validateArticle('Body.', frontmatter, [], narrow), [
    'frontmatter.category: "Home" is not a Narrow category (Tech)',
    'frontmatter.postType: "guide" is not a Narrow post type (article)',
  ]);
});

test("the author is one of the publishing platform's own voices", () => {
  const sleekdrops = promptContextFromSeed(sleekdropsSeed, 'au').platform;
  const puntergang = promptContextFromSeed(peakoddsSeed, 'au').platform;
  const frontmatter = (author: string, category: string) => ({
    title: 'T',
    dek: 'D',
    category,
    postType: 'guide',
    author,
    tags: ['t'],
    pubDate: '2026-07-13',
    readTime: 3,
    cover: 'fill-1',
  });
  assert.deepEqual(validateArticle('Body.', frontmatter('puntergang', 'Football'), [], puntergang), []);
  assert.deepEqual(validateArticle('Body.', frontmatter('value', 'Football'), [], puntergang), [
    'frontmatter.author: "value" is not a PunterGang voice (puntergang)',
  ]);
  assert.deepEqual(validateArticle('Body.', frontmatter('puntergang', 'Home'), [], sleekdrops), [
    'frontmatter.author: "puntergang" is not a SleekDrops voice (desk, tech, home, value)',
  ]);
  assert.equal(voiceById(puntergang, 'value'), null, "a SleekDrops beat is no PunterGang voice");
  assert.equal(bylineFor(voiceFor(puntergang, 'value', 'Football'), puntergang.bylineName), 'PunterGang Editorial Team');
});

test("the trust vocabulary mirrors the site's", () => {
  assert.deepEqual([...METHOD_VERSIONS], trust.METHOD_VERSIONS.map((entry) => entry.version));
  assert.deepEqual([...PROVENANCES], [...trust.PROVENANCES]);
  assert.deepEqual([...BADGE_KINDS], [...trust.BADGE_KINDS]);
  assert.deepEqual(
    [...ENABLED_BADGE_KINDS],
    trust.BADGE_KINDS.filter((kind) => trust.BADGE_REGISTRY[kind].enabled),
  );
  assert.equal(SUB_SCORE_TOLERANCE, trust.SUB_SCORE_TOLERANCE);
});

test('an article has a hero only when its frontmatter stores one that can be published', () => {
  const hero = 'https://images.example/hero.jpg';
  assert.equal(storedHeroImage({ title: 'A piece', heroImage: hero }), hero);
  for (const frontmatter of [null, {}, { heroImage: '' }, { heroImage: 'hero.jpg' }, { heroImage: 7 }]) {
    assert.equal(storedHeroImage(frontmatter), null);
  }
});

// Pinned by the same example in apps/peakodds/src/lib/unresolved-go-links.ts's test.
test('a body yields each /go/ slug it links once, in the order it first appears', () => {
  assert.deepEqual(goSlugsIn('See [Sportsbet](/go/sportsbet) or /go/tab-au and /go/sportsbet again.'), [
    'sportsbet',
    'tab-au',
  ]);
});

test('removing a /go/ slug leaves every other link alone', () => {
  assert.equal(
    withoutGoLink('[Check price](/go/amazon) or [Amazon Echo Dot](/go/amazon-echo-dot) via /go/amazon-au.', 'amazon'),
    'Check price or [Amazon Echo Dot](/go/amazon-echo-dot) via /go/amazon-au.',
  );
});

test('a removed /go/ slug ends at a lone hyphen, punctuation or the end of the text', () => {
  assert.equal(withoutGoLink('See /go/amazon- now', 'amazon'), 'See - now');
  assert.equal(withoutGoLink('See /go/amazon, then [it](/go/amazon).', 'amazon'), 'See , then it.');
  assert.equal(withoutGoLink('See /go/amazon', 'amazon'), 'See ');
});
