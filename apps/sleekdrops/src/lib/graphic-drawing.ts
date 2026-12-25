/**
 * SleekDrops' graphics renderer: each parsed graphic block drawn as the hast
 * that replaces its fence in the article body ([repo.post-graphics]).
 *
 * The drawing is built here rather than in Astro components because posts are
 * markdown content-collection entries, and the rehype step that finds the
 * blocks (rehype-graphics.mjs) cannot call a component. Everything is text
 * nodes and elements - never raw HTML - so a block's strings are escaped by the
 * serializer however the writer phrased them. Every class it writes is styled
 * from the design tokens in ArticleBody.astro.
 *
 * A graphic is drawn only when the page can say it truthfully. Score bars show
 * only SleekDrops' own research scores, so a block citing any other source is
 * refused; pros and cons are refused on a review, which already lists its own
 * after the body.
 */

import { currencyName, formatMedium, formatPrice } from './format.ts';
import { ILLUSTRATIVE_LABEL, SCORE_SCALE, isIllustrative, type GraphicBlock, type GraphicOf, type GraphicSource } from './graphic-spec.ts';
import { h, type HastChild, type HastElement } from './hast.ts';
import { dayAsDate, methodologyHref } from './methodology.ts';
import { sourceAnchorId } from './rehype-citations.mjs';
import { TABLE_SCROLL_HINT } from './table-scroll.ts';
import { formatScore, methodLabel, scoreBand, type MethodVersion } from './trust.ts';
import { valueChartPlots } from './value-chart-plot.ts';
import { SITE_NAME } from '../data/site.ts';

/** What the post around a graphic tells the renderer. */
export interface GraphicContext {
  /** The block's place among the post's graphics, from 1: it keys the graphic's element ids. */
  index: number;
  postType: string | undefined;
  /** The post's sources, in the order the Sources block numbers them. */
  sources: ReadonlyArray<{ url?: string }>;
  /** The product the post names its value pick, matched against a graphic's products. */
  valuePick: string | undefined;
  /** The scoring method the site's research scores are given under. */
  methodVersion: MethodVersion;
}

export type DrawnGraphic = { ok: true; node: HastElement } | { ok: false; reason: string };

const GRAPHIC_ID_PREFIX = 'graphic-';

/** The id of one of a graphic's elements; unique on the page because the index is. */
export function graphicElementId(index: number, part: string): string {
  return `${GRAPHIC_ID_PREFIX}${index}-${part}`;
}

/** True for a heading a graphic drew, which is never an entry in the page's contents. */
export function isGraphicHeadingId(id: string): boolean {
  return /^graphic-\d+-[a-z]+$/.test(id);
}

export function drawGraphic(graphic: GraphicBlock, context: GraphicContext): DrawnGraphic {
  switch (graphic.type) {
    case 'key-takeaways':
      return drawn(keyTakeaways(graphic, context));
    case 'spec-comparison':
      return drawn(specComparison(graphic, context));
    case 'score-bars':
      return ownScoresOnly(graphic) ? drawn(scoreBars(graphic, context)) : refused(`score bars must cite only the site's own research scores: sources that name ${SITE_NAME}, with no outside link`);
    case 'value-chart':
      return drawn(valueChart(graphic, context));
    case 'pros-cons':
      return context.postType === 'review'
        ? refused('a review lists its pros and cons after the body already')
        : drawn(prosCons(graphic, context));
    case 'who-its-for':
      return drawn(whoItsFor(graphic, context));
    case 'price-snapshot':
      return drawn(priceSnapshot(graphic, context));
    default:
      return assertNever(graphic);
  }
}

// ------------------------------------------------------------------ graphics

function keyTakeaways(graphic: GraphicOf<'key-takeaways'>, context: GraphicContext): HastElement {
  const titleId = graphicElementId(context.index, 'title');
  return h('section', { className: ['graphic', 'graphic-take'], ariaLabelledBy: titleId }, [
    h('div', { className: ['graphic-head'] }, [kind('The short version'), h('h2', { id: titleId }, ['Key takeaways'])]),
    h('ol', {}, graphic.data.points.map((point) => h('li', {}, [point]))),
    foot(graphic, context),
  ]);
}

function specComparison(graphic: GraphicOf<'spec-comparison'>, context: GraphicContext): HastElement {
  const pick = graphic.data.products.findIndex((product) => isValuePick(product, context));
  const pickClass = (column: number): HastElement['properties'] => (column === pick ? { className: ['is-pick'] } : {});
  return frame(graphic, context, 'Spec comparison', [
    h('p', { className: ['graphic-scroll-hint'], ariaHidden: 'true' }, [TABLE_SCROLL_HINT]),
    h('div', { className: ['graphic-tablewrap', 'graphic-tablewrap--pinned'] }, [
      h('table', { className: ['graphic-table'] }, [
        h('caption', { className: ['visually-hidden'] }, [graphic.alt]),
        h('thead', {}, [
          h('tr', {}, [
            h('td'),
            ...graphic.data.products.map((product, column) =>
              h('th', { scope: 'col', ...pickClass(column) }, [column === pick && pickLabel(), product]),
            ),
          ]),
        ]),
        h(
          'tbody',
          {},
          graphic.data.rows.map((row) =>
            h('tr', {}, [
              h('th', { scope: 'row' }, [row.label]),
              ...row.values.map((value, column) => h('td', pickClass(column), [column === pick ? h('b', {}, [value]) : value])),
            ]),
          ),
        ),
      ]),
    ]),
  ]);
}

function scoreBars(graphic: GraphicOf<'score-bars'>, context: GraphicContext): HastElement {
  const rows = [...graphic.data.scores].sort((a, b) => b.score - a.score);
  return frame(
    graphic,
    context,
    'Research scores',
    [
      h(
        'ul',
        { className: ['graphic-scores'] },
        rows.map((row) =>
          h('li', { className: ['graphic-score'] }, [
            h('span', { className: ['graphic-score-name'] }, [row.label]),
            h('span', { className: ['graphic-score-track'], ariaHidden: 'true' }, [
              h('span', { className: ['graphic-score-fill'], style: `--w:${Math.round((row.score / SCORE_SCALE) * 100)}%` }),
            ]),
            h('span', { className: ['graphic-score-val'] }, [
              formatScore(row.score),
              h('span', { className: ['visually-hidden'] }, [` out of ${SCORE_SCALE},`]),
            ]),
            h('span', { className: ['graphic-band'] }, [scoreBand(row.score).label]),
          ]),
        ),
      ),
      h('div', { className: ['graphic-scale'], ariaHidden: 'true' }, [
        h('span'),
        h('span', {}, ['0', String(SCORE_SCALE / 2), String(SCORE_SCALE)].map((tick) => h('span', {}, [tick]))),
        h('span'),
        h('span'),
      ]),
    ],
    {
      sources: [
        h('span', {}, [
          h('b', {}, ['Source:']),
          ` ${SITE_NAME} research scores for ${graphic.data.product}, ${methodLabel(context.methodVersion)}`,
        ]),
        h('span', {}, [h('a', { href: methodologyHref() }, ['How we rate'])]),
      ],
    },
  );
}

function valueChart(graphic: GraphicOf<'value-chart'>, context: GraphicContext): HastElement {
  const { currency, items } = graphic.data;
  const descriptionId = graphicElementId(context.index, 'description');
  const points = [...items]
    .sort((a, b) => a.price - b.price)
    .map((item) => ({ label: item.product, price: item.price, score: item.score, isPick: isValuePick(item.product, context) }));
  const pick = points.find((point) => point.isPick);

  return frame(
    graphic,
    context,
    'Value chart',
    [
      h('p', { className: ['visually-hidden'], id: descriptionId }, [`${graphic.alt} The full figures are in the table below the chart.`]),
      h('div', { className: ['graphic-plot'] }, valueChartPlots(points, currency)),
      pick &&
        h('ul', { className: ['graphic-legend'] }, [
          h('li', {}, [legendKey(false), 'Other products']),
          h('li', {}, [legendKey(true), `${pick.label}, value pick`]),
        ]),
      h('details', { className: ['graphic-data'] }, [
        h('summary', {}, ['See the figures', chevronIcon()]),
        h('div', { className: ['graphic-tablewrap'] }, [
          h('table', { className: ['graphic-table'] }, [
            h('thead', {}, [
              h('tr', {}, [
                h('th', { scope: 'col' }, ['Product']),
                h('th', { scope: 'col' }, [`Price, ${currency}`]),
                h('th', { scope: 'col' }, [`Research score out of ${SCORE_SCALE}`]),
              ]),
            ]),
            h(
              'tbody',
              {},
              points.map((point) => {
                const figure = (value: string) => (point.isPick ? h('b', {}, [value]) : value);
                return h('tr', {}, [
                  h('th', { scope: 'row' }, [point.label]),
                  h('td', {}, [figure(formatPrice(point.price, currency))]),
                  h('td', {}, [figure(formatScore(point.score))]),
                ]);
              }),
            ),
          ]),
        ]),
      ]),
    ],
    { describedBy: descriptionId, priceSeen: { date: graphic.data.date, currency } },
  );
}

function prosCons(graphic: GraphicOf<'pros-cons'>, context: GraphicContext): HastElement {
  const panel = (side: 'pros' | 'cons', heading: string, points: readonly string[]) => {
    const headingId = graphicElementId(context.index, side);
    return h('section', { className: [side], ariaLabelledBy: headingId }, [
      h('h4', { id: headingId }, [heading]),
      h('ul', {}, points.map((point) => h('li', {}, [point]))),
    ]);
  };
  return frame(graphic, context, 'Pros and cons', [
    h('div', { className: ['graphic-pc'] }, [
      panel('pros', 'What we loved', graphic.data.pros),
      panel('cons', 'Where it falls short', graphic.data.cons),
    ]),
  ]);
}

function whoItsFor(graphic: GraphicOf<'who-its-for'>, context: GraphicContext): HastElement {
  const column = (label: string, points: readonly string[]) =>
    h('li', {}, [
      h('span', { className: ['graphic-who-label'] }, [label]),
      h('ul', { className: ['graphic-who-points'] }, points.map((point) => h('li', {}, [point]))),
    ]);
  return frame(graphic, context, "Who it's for", [
    h('ul', { className: ['graphic-who'] }, [column('Buy it if', graphic.data.goodFor), column('Skip it if', graphic.data.notFor)]),
  ]);
}

function priceSnapshot(graphic: GraphicOf<'price-snapshot'>, context: GraphicContext): HastElement {
  const { currency, date, prices } = graphic.data;
  const lowest = Math.min(...prices.map((row) => row.price));
  const marksLowest = prices.some((row) => row.price !== lowest);
  return frame(graphic, context, 'Price snapshot', [
    h('p', { className: ['graphic-price-stamp'] }, [
      h('span', { className: ['when'] }, [clockIcon(), 'Seen ', h('time', { dateTime: date }, [formatDay(date)])]),
      h('span', { className: ['cur'] }, [`${currencyName(currency)} (${currency})`]),
    ]),
    h(
      'ul',
      { className: ['graphic-prices'] },
      prices.map((row) =>
        h('li', {}, [
          h('span', { className: ['graphic-retailer'] }, [row.retailer, row.note !== undefined && h('small', {}, [row.note])]),
          h('span', { className: ['graphic-price'] }, [
            marksLowest && row.price === lowest && h('span', { className: ['graphic-low'] }, ['Lowest']),
            formatPrice(row.price, currency),
          ]),
        ]),
      ),
    ),
  ]);
}

// ------------------------------------------------------------------ shared anatomy

interface FrameOptions {
  describedBy?: string;
  /** Set on a graphic that shows prices: the day they were seen and their currency. */
  priceSeen?: { date: string; currency: string };
  /** The source line, when it is the site's own rather than the block's. */
  sources?: HastChild[];
}

/** The card every graphic but the key takeaways sits in: eyebrow, title, drawing and source line. */
function frame(
  graphic: GraphicBlock,
  context: GraphicContext,
  kindLabel: string,
  body: ReadonlyArray<HastChild | false | undefined>,
  options: FrameOptions = {},
): HastElement {
  const titleId = graphicElementId(context.index, 'title');
  return h(
    'figure',
    { className: ['graphic'], ariaLabelledBy: titleId, ...(options.describedBy ? { ariaDescribedBy: options.describedBy } : {}) },
    [
      h('div', { className: ['graphic-head'] }, [kind(kindLabel), h('h3', { id: titleId }, [graphic.title])]),
      ...body,
      foot(graphic, context, options),
    ],
  );
}

function foot(graphic: GraphicBlock, context: GraphicContext, options: FrameOptions = {}): HastElement {
  return h('figcaption', { className: ['graphic-foot'] }, [
    ...(options.sources ?? [sourceLine(graphic.sources, context)]),
    options.priceSeen && h('span', {}, [`Prices in ${options.priceSeen.currency}, seen ${formatDay(options.priceSeen.date)}`]),
    isIllustrative(graphic) && h('span', {}, [h('b', {}, [`${ILLUSTRATIVE_LABEL}:`]), ` ${graphic.assumptions.join(' ')}`]),
  ]);
}

/** "Source: Wavecast [1], Retailer". */
function sourceLine(sources: readonly GraphicSource[], context: GraphicContext): HastElement {
  const items = sources.flatMap((source, i): Array<HastChild | string> => [
    ...(i > 0 ? [', '] : []),
    ...sourceItem(source, context),
  ]);
  return h('span', {}, [h('b', {}, [sources.length > 1 ? 'Sources:' : 'Source:']), ' ', ...items]);
}

/**
 * A source's label, with a link to its row in the Sources block when the post
 * carries it. Never a link off the page: a source can be a storefront, and the
 * body links merchants only through /go/ ([web.affiliate-links]).
 */
function sourceItem(source: GraphicSource, context: GraphicContext): Array<HastChild | string> {
  const { url } = source;
  const row = url === undefined ? -1 : context.sources.findIndex((postSource) => postSource.url !== undefined && sameUrl(postSource.url, url));
  if (row < 0) return [source.label];
  const number = row + 1;
  return [source.label, ' ', h('a', { href: `#${sourceAnchorId(number)}`, ariaLabel: `Source ${number}` }, [`[${number}]`])];
}

function kind(label: string): HastElement {
  return h('span', { className: ['graphic-kind'] }, [label]);
}

function pickLabel(): HastElement {
  return h('span', { className: ['graphic-pick-label'] }, ['Value pick']);
}

function legendKey(isPick: boolean): HastElement {
  const shapes = isPick
    ? [h('circle', { className: ['pick-ring'], cx: 9, cy: 9, r: 8 }), h('circle', { className: ['pick-dot'], cx: 9, cy: 9, r: 5 })]
    : [h('circle', { className: ['dot'], cx: 9, cy: 9, r: 6 })];
  return h('svg', { viewBox: '0 0 18 18', ariaHidden: 'true', focusable: 'false' }, shapes);
}

function clockIcon(): HastElement {
  return h('svg', { viewBox: '0 0 24 24', ariaHidden: 'true', focusable: 'false' }, [
    h('circle', { cx: 12, cy: 12, r: 10 }),
    h('polyline', { points: '12 6 12 12 16 14' }),
  ]);
}

function chevronIcon(): HastElement {
  return h('svg', { viewBox: '0 0 24 24', ariaHidden: 'true', focusable: 'false' }, [h('polyline', { points: '6 9 12 15 18 9' })]);
}

// ------------------------------------------------------------------ rules

/** SleekDrops' own scores carry no outside link and name the site as their source. */
function ownScoresOnly(graphic: GraphicOf<'score-bars'>): boolean {
  return graphic.sources.every((source) => source.url === undefined && source.label.toLowerCase().includes(SITE_NAME.toLowerCase()));
}

function isValuePick(product: string, context: GraphicContext): boolean {
  return context.valuePick !== undefined && normalisedName(product) === normalisedName(context.valuePick);
}

function normalisedName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

function sameUrl(a: string, b: string): boolean {
  return a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
}

function formatDay(day: string): string {
  return formatMedium(dayAsDate(day));
}

function drawn(node: HastElement): DrawnGraphic {
  return { ok: true, node };
}

function refused(reason: string): DrawnGraphic {
  return { ok: false, reason };
}

function assertNever(value: never): never {
  throw new Error(`unhandled graphic: ${JSON.stringify(value)}`);
}
