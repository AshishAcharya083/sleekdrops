/**
 * The Article graph every post ships. Google's Article guidance asks for an
 * author with a `url`, a publisher whose `logo` is a logo, and dates that mean
 * something; this pins the shape so a refactor cannot quietly drop one. The
 * graph wiring itself (entities, citations, picks) is in seo-graph.test.ts.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LANGUAGE,
  OG_LOCALE,
  buildArticleSchema,
  buildHomeSchema,
  buildMeta,
  jsonLdScript,
} from './seo.ts';
import type { BlogPost } from './posts.ts';
import { readSource } from './source-test.ts';
import { getAuthor } from '../data/authors.ts';

const author = getAuthor('desk');

const post = {
  slug: 'harman-kardon-luna-2',
  body: '',
  data: {
    title: 'Harman Kardon Luna 2: is the $200 ambient-light speaker worth it?',
    dek: 'A balanced, good-looking portable.',
    category: 'Tech',
    postType: 'review',
    author: 'desk',
    tags: ['harman kardon', 'bluetooth speakers'],
    pubDate: new Date('2026-05-30T00:00:00Z'),
    updatedDate: new Date('2026-09-04T00:00:00Z'),
    readTime: 8,
    cover: 'fill-1',
    heroImage: 'https://images.example/hero.jpg',
    currency: 'AUD',
    featured: false,
    draft: false,
  },
} as unknown as BlogPost;

type Node = Record<string, unknown>;

/** The graph's node of a given @type — every builder here returns one @graph. */
function node(schema: unknown, type: string): Node {
  const nodes = (schema as { '@graph': Node[] })['@graph'];
  const found = nodes.find((entry) => entry['@type'] === type);
  assert.ok(found, `no ${type} node in the graph`);
  return found;
}

/** By `@id`, for the two Organization nodes: the publisher and the byline. */
function nodeById(schema: unknown, id: string): Node {
  const nodes = (schema as { '@graph': Node[] })['@graph'];
  const found = nodes.find((entry) => entry['@id'] === id);
  assert.ok(found, `no node with @id ${id} in the graph`);
  return found;
}

test('the article names its byline node, its language and its own URL', () => {
  const schema = buildArticleSchema(post, author);
  assert.equal((schema as Node)['@context'], 'https://schema.org');

  const article = node(schema, 'Article');
  assert.equal(article.url, 'https://sleekdrops.com/blog/harman-kardon-luna-2');
  assert.equal(article['@id'], 'https://sleekdrops.com/blog/harman-kardon-luna-2#article');
  assert.equal(article.inLanguage, 'en-AU');
  assert.deepEqual(article.author, { '@id': 'https://sleekdrops.com/author/desk#byline' });

  const byline = nodeById(schema, 'https://sleekdrops.com/author/desk#byline');
  // The site publishes under one accountable editorial team, so the byline is
  // an Organization; a Person node would claim a human reviewer nobody is shown.
  assert.equal(byline['@type'], 'Organization');
  assert.equal(byline.url, 'https://sleekdrops.com/author/desk');
  assert.equal(byline.name, 'SleekDrops Editorial Team');
  assert.deepEqual(byline.parentOrganization, { '@id': 'https://sleekdrops.com/#organization' });
  assert.deepEqual(byline.knowsAbout, ['Tech', 'Home', 'Fashion', 'Health', 'Finance', 'Travel']);
});

test('the article is part of a WebPage node, which is part of the site', () => {
  const schema = buildArticleSchema(post, author);
  const pageId = 'https://sleekdrops.com/blog/harman-kardon-luna-2#webpage';

  const article = node(schema, 'Article');
  assert.deepEqual(article.isPartOf, { '@id': pageId });
  assert.deepEqual(article.mainEntityOfPage, { '@id': pageId });

  const webPage = node(schema, 'WebPage');
  assert.equal(webPage['@id'], pageId);
  assert.equal(webPage.url, 'https://sleekdrops.com/blog/harman-kardon-luna-2');
  assert.deepEqual(webPage.isPartOf, { '@id': 'https://sleekdrops.com/#website' });
});

test('dateModified follows updatedDate, and falls back to the publish date', () => {
  const updated = node(buildArticleSchema(post, author), 'Article');
  assert.equal(updated.datePublished, '2026-05-30T00:00:00.000Z');
  assert.equal(updated.dateModified, '2026-09-04T00:00:00.000Z');
  assert.notEqual(updated.dateModified, updated.datePublished);

  const fresh = { ...post, data: { ...post.data, updatedDate: undefined } } as unknown as BlogPost;
  const first = node(buildArticleSchema(fresh, author), 'Article');
  assert.equal(first.dateModified, first.datePublished);
});

test('the publisher logo is the square mark as an ImageObject, not the social card', () => {
  const schema = buildArticleSchema(post, author);
  const publisher = node(schema, 'Organization');
  assert.equal(publisher['@id'], 'https://sleekdrops.com/#organization');
  assert.deepEqual(publisher.logo, {
    '@type': 'ImageObject',
    url: 'https://sleekdrops.com/mark.svg',
  });
  assert.deepEqual(node(schema, 'Article').publisher, {
    '@id': 'https://sleekdrops.com/#organization',
  });
  // The hero, when there is one, is the article image; the card is only the fallback.
  assert.deepEqual(node(schema, 'Article').image, ['https://images.example/hero.jpg']);
});

test('the publisher claims the Facebook Page as an official profile', () => {
  const publisher = nodeById(
    buildArticleSchema(post, author),
    'https://sleekdrops.com/#organization',
  );
  assert.deepEqual(publisher.sameAs, ['https://www.facebook.com/sleekdrops']);

  // The home page declares the publisher in full, and the claim is only worth
  // anything if it survives serialisation into the script tag the page ships.
  const rendered = nodeById(
    JSON.parse(jsonLdScript(buildHomeSchema())),
    'https://sleekdrops.com/#organization',
  );
  assert.deepEqual(rendered.sameAs, ['https://www.facebook.com/sleekdrops']);
});

// ── The page's language and share tags ──────────────────────────────────────

test('every page declares Australian English, in the markup and to Open Graph', () => {
  assert.equal(LANGUAGE, 'en-AU');
  assert.equal(OG_LOCALE, 'en_AU');

  const layout = readSource('../layouts/BaseLayout.astro');
  assert.match(layout, /<html lang=\{LANGUAGE\}>/);
  assert.match(
    readSource('../components/seo/SEOHead.astro'),
    /<meta property="og:locale" content=\{OG_LOCALE\} \/>/,
  );
});

test("an article page's share times are the JSON-LD's published and modified dates", () => {
  const meta = buildMeta({ title: 't', description: 'd', pathname: '/blog/x', article: post });
  const article = node(buildArticleSchema(post, author), 'Article');

  assert.equal(meta.type, 'article');
  assert.deepEqual(meta.article, {
    publishedTime: article.datePublished,
    modifiedTime: article.dateModified,
  });
  assert.equal(meta.article?.publishedTime, '2026-05-30T00:00:00.000Z');
});

test('a never-revised article has a published time and no modified time', () => {
  const fresh = { ...post, data: { ...post.data, updatedDate: undefined } } as unknown as BlogPost;
  const meta = buildMeta({ title: 't', description: 'd', pathname: '/blog/x', article: fresh });
  assert.deepEqual(meta.article, { publishedTime: '2026-05-30T00:00:00.000Z' });
});

test('a page that is not an article is a website with no article times', () => {
  const meta = buildMeta({ title: 't', description: 'd', pathname: '/deals' });
  assert.equal(meta.type, 'website');
  assert.equal(meta.article, undefined);
});

test('SEOHead emits both article time tags, and the post page hands it the post', () => {
  const head = readSource('../components/seo/SEOHead.astro');
  assert.match(head, /property="article:published_time" content=\{article\.publishedTime\}/);
  assert.match(head, /property="article:modified_time" content=\{article\.modifiedTime\}/);
  assert.match(readSource('../pages/blog/[slug].astro'), /^  article: post,$/m);
});
