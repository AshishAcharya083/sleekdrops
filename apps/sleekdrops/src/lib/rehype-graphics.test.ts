/**
 * Graphic blocks in a body, drawn at build time or left out.
 *
 * The rules that matter most are the negative ones: a block the site cannot
 * draw truthfully - broken, unknown, scores that are not SleekDrops' own, pros
 * and cons a review already lists - leaves nothing on the page at all, and the
 * build output says why.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import rehypeGraphics, { withoutGraphicHeadings } from './rehype-graphics.mjs';
import type { HastNode } from './rehype-citations.mjs';

const text = (value: string): HastNode => ({ type: 'text', value });

const element = (tagName: string, properties: Record<string, unknown> = {}, children: HastNode[] = []): HastNode => ({
  type: 'element',
  tagName,
  properties,
  children,
});

const paragraph = (value: string): HastNode => element('p', {}, [text(value)]);

/** A fence as remark-rehype writes it. */
const fence = (block: unknown, language = 'graphic'): HastNode =>
  element('pre', {}, [
    element('code', { className: [`language-${language}`] }, [text(typeof block === 'string' ? block : JSON.stringify(block, null, 2))]),
  ]);

/** The same fence after Shiki has highlighted it under the fence's language alias. */
const highlightedFence = (block: unknown): HastNode =>
  element('pre', { className: 'astro-code github-light', dataLanguage: 'graphic' }, [
    element('code', {}, JSON.stringify(block, null, 2).split('\n').flatMap((line, i) => [
      ...(i > 0 ? [text('\n')] : []),
      element('span', { className: ['line'] }, [element('span', { style: 'color:#24292E' }, [text(line)])]),
    ])),
  ]);

const tree = (...children: HastNode[]): HastNode => ({ type: 'root', children });

/** The file object Astro hands a rehype plugin for a content-collection entry. */
const file = (frontmatter: Record<string, unknown> = {}) => ({ path: 'src/content/blog/speakers.md', data: { astro: { frontmatter } } });

function render(root: HastNode, frontmatter: Record<string, unknown> = {}): string[] {
  const warnings: string[] = [];
  rehypeGraphics({ warn: (message) => warnings.push(message) })(root, file(frontmatter));
  return warnings;
}

function all(node: HastNode, match: (node: HastNode) => boolean): HastNode[] {
  const found = match(node) ? [node] : [];
  return [...found, ...(node.children ?? []).flatMap((child) => all(child, match))];
}

const byTag = (node: HastNode, tagName: string) => all(node, (n) => n.tagName === tagName);
const byClass = (node: HastNode, className: string) =>
  all(node, (n) => Array.isArray(n.properties?.className) && (n.properties.className as string[]).includes(className));
const textOf = (node: HastNode): string => (node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(textOf).join(''));

const SPEAKER_SOURCE = { label: 'Wavecast', url: 'https://wavecast.example.com/go-2' };

const specs = {
  type: 'spec-comparison',
  title: 'Go 2 against its two closest rivals',
  alt: 'Specs of the Go 2, Splash and Pebble S.',
  sources: [SPEAKER_SOURCE],
  assumptions: [],
  data: {
    products: ['Wavecast Go 2', 'Brightline Splash', 'Orbit Pebble S'],
    rows: [
      { label: 'Battery life', values: ['20 h', '12 h', '16 h'] },
      { label: 'Weight', values: ['640 g', '520 g', '810 g'] },
    ],
  },
};

const scores = {
  type: 'score-bars',
  title: 'Our scores',
  alt: 'Sound 3.8, battery 4.6, build 4.1.',
  sources: [{ label: 'SleekDrops review' }],
  assumptions: [],
  data: {
    product: 'Wavecast Go 2',
    scores: [
      { label: 'Sound', score: 3.8 },
      { label: 'Battery', score: 4.6 },
      { label: 'Build', score: 4.1 },
    ],
  },
};

const valueChart = {
  type: 'value-chart',
  title: 'Price against our score',
  alt: 'Three speakers by price and score. The Splash scores 3.6 for A$99.',
  sources: [{ label: 'Retailer listings', url: 'https://retailer.example.com/speakers' }],
  assumptions: [],
  data: {
    date: '2026-12-24',
    currency: 'AUD',
    items: [
      { product: 'Wavecast Go 2', price: 139, score: 4.4 },
      { product: 'Brightline Splash', price: 99, score: 3.6 },
      { product: 'Orbit Pebble S', price: 179, score: 4.1 },
    ],
  },
};

const prosCons = {
  type: 'pros-cons',
  title: 'Wavecast Go 2',
  alt: 'Loud for its size, but the bass is thin.',
  sources: [{ label: 'Owner reports' }],
  assumptions: [],
  data: { pros: ['Loud for its size', 'USB-C charging'], cons: ['Thin bass'] },
};

const snapshot = {
  type: 'price-snapshot',
  title: 'Wavecast Go 2 at three retailers',
  alt: 'The Go 2 at three Australian retailers.',
  sources: [{ label: 'Retailer pages' }],
  assumptions: [],
  data: {
    date: '2026-12-24',
    currency: 'AUD',
    prices: [
      { retailer: 'JB Hi-Fi', price: 149 },
      { retailer: 'Amazon AU', price: 139, note: 'Sold by Amazon' },
      { retailer: 'Harvey Norman', price: 159.5 },
    ],
  },
};

test('a valid block is drawn in the place the writer put it', () => {
  const root = tree(paragraph('Before.'), fence(specs), paragraph('After.'));

  const warnings = render(root);

  assert.deepEqual(warnings, []);
  const [before, figure, after] = root.children!;
  assert.equal(textOf(before), 'Before.');
  assert.equal(textOf(after), 'After.');
  assert.equal(figure.tagName, 'figure');
  assert.equal(textOf(byTag(figure, 'h3')[0]), specs.title);
  assert.equal(textOf(byTag(figure, 'caption')[0]), specs.alt);
  assert.deepEqual(
    byTag(figure, 'th').filter((th) => th.properties?.scope === 'col').map(textOf),
    specs.data.products,
  );
  assert.deepEqual(byTag(figure, 'pre'), [], 'no code is left behind');
});

test('a block Shiki has already highlighted is found by its language and drawn', () => {
  const root = tree(highlightedFence(specs));

  render(root);

  assert.equal(root.children![0].tagName, 'figure');
  assert.equal(textOf(byTag(root, 'h3')[0]), specs.title);
});

test('a broken, unknown or schema-breaking block leaves nothing on the page, and the build says why', () => {
  const root = tree(
    paragraph('One.'),
    fence('{"type": '),
    fence({ ...specs, type: 'pie-chart' }),
    fence({ ...specs, data: { ...specs.data, rows: [{ label: 'Battery', values: ['20 h'] }] } }),
    paragraph('Two.'),
  );

  const warnings = render(root);

  assert.deepEqual(root.children!.map(textOf), ['One.', 'Two.']);
  assert.deepEqual(warnings, [
    '[rehype-graphics] src/content/blog/speakers.md: graphic block 1 left out because it is not valid JSON',
    '[rehype-graphics] src/content/blog/speakers.md: graphic block 2 left out because SleekDrops does not draw a graphic of type "pie-chart"',
    '[rehype-graphics] src/content/blog/speakers.md: graphic block 3 left out because it does not match the spec-comparison schema',
  ]);
});

test('ordinary code blocks are left exactly as written', () => {
  const code = fence('const graphic = 1;', 'js');
  const root = tree(code);

  const warnings = render(root);

  assert.deepEqual(root.children, [code]);
  assert.deepEqual(warnings, []);
});

test('key takeaways open as a numbered panel', () => {
  const root = tree(
    fence({
      type: 'key-takeaways',
      title: 'Key takeaways',
      alt: 'Two takeaways.',
      sources: [{ label: 'SleekDrops research' }],
      assumptions: [],
      data: { points: ['The Go 2 is the value pick.', 'Every speaker here has a weak spot.'] },
    }),
  );

  render(root);

  const panel = root.children![0];
  assert.equal(panel.tagName, 'section');
  assert.equal(textOf(byTag(panel, 'h2')[0]), 'Key takeaways');
  assert.deepEqual(byTag(byTag(panel, 'ol')[0], 'li').map(textOf), ['The Go 2 is the value pick.', 'Every speaker here has a weak spot.']);
  assert.match(textOf(byClass(panel, 'graphic-foot')[0]), /Source: SleekDrops research/);
});

test('score bars show SleekDrops research scores out of 5, highest first, with their band', () => {
  const root = tree(fence(scores));

  render(root, { product: { methodVersion: '1.0' } });

  const rows = byClass(root, 'graphic-score');
  assert.deepEqual(rows.map((row) => textOf(byClass(row, 'graphic-score-name')[0])), ['Battery', 'Build', 'Sound']);
  assert.deepEqual(rows.map((row) => textOf(byClass(row, 'graphic-score-val')[0])), ['4.6 out of 5,', '4.1 out of 5,', '3.8 out of 5,']);
  assert.deepEqual(rows.map((row) => textOf(byClass(row, 'graphic-band')[0])), ['Excellent', 'Strong', 'Decent']);
  const foot = byClass(root, 'graphic-foot')[0];
  assert.match(textOf(foot), /Source: SleekDrops research scores for Wavecast Go 2, Method v1\.0/);
  assert.equal(byTag(foot, 'a')[0].properties?.href, '/how-we-rate');
});

test('score bars from any source but SleekDrops itself are left out', () => {
  const root = tree(
    fence({ ...scores, sources: [{ label: 'RTINGS', url: 'https://www.rtings.com/speaker' }] }),
    fence({ ...scores, sources: [{ label: 'Owner reviews' }] }),
  );

  const warnings = render(root);

  assert.deepEqual(root.children, []);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /score bars must cite only the site's own research scores: sources that name SleekDrops, with no outside link/);
});

test("pros and cons are left out of a review, which lists the product's own after the body", () => {
  const review = tree(fence(prosCons));
  const guide = tree(fence(prosCons));

  const warnings = render(review, { postType: 'review' });
  render(guide, { postType: 'guide' });

  assert.deepEqual(review.children, []);
  assert.match(warnings[0], /a review lists its pros and cons/);
  assert.deepEqual(byTag(guide, 'h4').map(textOf), ['What we loved', 'Where it falls short']);
  assert.deepEqual(byTag(byClass(guide, 'cons')[0], 'li').map(textOf), ['Thin bass']);
});

test('a price snapshot states the day the prices were seen and their currency, and marks the lowest', () => {
  const root = tree(fence(snapshot));

  render(root);

  const stamp = byClass(root, 'graphic-price-stamp')[0];
  const time = byTag(stamp, 'time')[0];
  assert.equal(time.properties?.dateTime, '2026-12-24');
  assert.equal(textOf(time), 'Dec 24, 2026');
  assert.match(textOf(stamp), /Australian dollars \(AUD\)/);
  const rows = byTag(byClass(root, 'graphic-prices')[0], 'li');
  assert.deepEqual(rows.map((row) => textOf(byClass(row, 'graphic-price')[0])), ['A$149', 'LowestA$139', 'A$159.50']);
  assert.equal(textOf(byTag(rows[1], 'small')[0]), 'Sold by Amazon');
});

test('a single price is not called the lowest', () => {
  const root = tree(fence({ ...snapshot, data: { ...snapshot.data, prices: [{ retailer: 'JB Hi-Fi', price: 149 }] } }));

  render(root);

  assert.deepEqual(byClass(root, 'graphic-low'), []);
});

test('a value chart carries a text summary, its figures and both drawings, with the post’s value pick marked', () => {
  const root = tree(fence(valueChart));

  render(root, { picks: [{ name: 'Brightline Splash', badge: 'Best value', goSlug: 'splash' }] });

  const figure = root.children![0];
  const descriptionId = figure.properties?.ariaDescribedBy;
  const description = all(figure, (n) => n.properties?.id === descriptionId)[0];
  assert.match(textOf(description), /The Splash scores 3\.6 for A\$99\./);
  assert.deepEqual(byClass(figure, 'graphic-plot-wide').length + byClass(figure, 'graphic-plot-phone').length, 2);
  for (const svg of byTag(figure, 'svg')) assert.equal(svg.properties?.ariaHidden, 'true');
  assert.equal(byClass(byClass(figure, 'graphic-plot-wide')[0], 'pick-dot').length, 1);
  assert.equal(byClass(byClass(figure, 'graphic-plot-wide')[0], 'dot').length, 2);
  assert.match(textOf(byClass(figure, 'graphic-legend')[0]), /Brightline Splash, value pick/);
  const rows = byTag(byTag(byClass(figure, 'graphic-data')[0], 'tbody')[0], 'tr');
  assert.deepEqual(rows.map((row) => byTag(row, 'th').concat(byTag(row, 'td')).map(textOf)), [
    ['Brightline Splash', 'A$99', '3.6'],
    ['Wavecast Go 2', 'A$139', '4.4'],
    ['Orbit Pebble S', 'A$179', '4.1'],
  ]);
  assert.match(textOf(byClass(figure, 'graphic-foot')[0]), /Prices in AUD, seen Dec 24, 2026/);
});

test('with no value pick in the post, no product is marked as one', () => {
  const root = tree(fence(valueChart), fence(specs));

  render(root, { picks: [{ name: 'Brightline Splash', badge: 'Best overall', goSlug: 'splash' }] });

  assert.deepEqual(byClass(root, 'pick-dot'), []);
  assert.deepEqual(byClass(root, 'graphic-legend'), []);
  assert.deepEqual(byClass(root, 'is-pick'), []);
});

test("the spec comparison highlights the value pick's column", () => {
  const root = tree(fence(specs));

  render(root, { picks: [{ name: 'Wavecast Go 2', badge: 'Best value', goSlug: 'go-2' }] });

  const pickCells = byClass(root, 'is-pick');
  assert.equal(pickCells.length, 1 + specs.data.rows.length);
  assert.equal(textOf(pickCells[0]), 'Value pickWavecast Go 2');
});

test('a source the post cites links to its row in the Sources block; one it does not is named, never linked off the page', () => {
  const cited = tree(fence(specs));
  const uncited = tree(fence(specs));

  render(cited, { sources: [{ url: 'https://other.example.com' }, { url: 'https://wavecast.example.com/go-2/' }] });
  render(uncited, { sources: [] });

  const citation = byTag(byClass(cited, 'graphic-foot')[0], 'a')[0];
  assert.equal(citation.properties?.href, '#source-2');
  assert.equal(textOf(byClass(cited, 'graphic-foot')[0]), 'Source: Wavecast [2]');
  assert.deepEqual(byTag(byClass(uncited, 'graphic-foot')[0], 'a'), []);
  assert.equal(textOf(byClass(uncited, 'graphic-foot')[0]), 'Source: Wavecast');
});

test('a graphic with assumed figures is labelled illustrative, with its assumptions', () => {
  const root = tree(fence({ ...snapshot, assumptions: ['The JB Hi-Fi price is the RRP.'] }));

  render(root);

  assert.match(textOf(byClass(root, 'graphic-foot')[0]), /Illustrative figures: The JB Hi-Fi price is the RRP\./);
});

test("who it's for lists who should buy it and who should skip it", () => {
  const root = tree(
    fence({
      type: 'who-its-for',
      title: 'Who the Go 2 suits',
      alt: 'Good for the beach, not for parties.',
      sources: [{ label: 'Owner reports' }],
      assumptions: [],
      data: { goodFor: ['Beach days', 'Pool parties'], notFor: ['Big parties'] },
    }),
  );

  render(root);

  assert.deepEqual(byClass(root, 'graphic-who-label').map(textOf), ['Buy it if', 'Skip it if']);
  assert.deepEqual(byTag(byClass(root, 'graphic-who-points')[0], 'li').map(textOf), ['Beach days', 'Pool parties']);
});

test('each graphic heading has its own id and stays out of the page contents', () => {
  const root = tree(fence(specs), element('h2', { id: 'how-we-chose' }, [text('How we chose')]), fence(snapshot));

  render(root);

  const ids = byTag(root, 'h3').map((heading) => heading.properties?.id);
  assert.deepEqual(ids, ['graphic-1-title', 'graphic-2-title']);
  assert.deepEqual(
    withoutGraphicHeadings([
      { depth: 3, slug: 'graphic-1-title', text: specs.title },
      { depth: 2, slug: 'how-we-chose', text: 'How we chose' },
      { depth: 2, slug: 'graphic-design-tips', text: 'Graphic design tips' },
    ]).map((heading) => heading.slug),
    ['how-we-chose', 'graphic-design-tips'],
  );
});
