// Assembler — turns the approved draft into the exact post payload: validated
// frontmatter JSON + affiliate_links rows for every /go/ slug in the body.
// Affiliate destinations are built 100% deterministically from the dossier —
// no LLM touches a URL. Each row is region-aware: a liveness-verified ASIN for
// the marketplace it was captured on, plus a search term the /go/ resolver
// uses for every other region (search-results pages never 404).
//
// A slug the dossier cannot account for is healed out of the draft rather than
// deleted: the words the writer put on the link - or the slug itself, which is
// a product name kebab-cased - are that product's name, and a name is the
// whole input a search destination needs.
//
// Ahead of both sits an offer record an editor attached (content/offers.ts).
// On announcement day the SKU is in no feed and cannot be polled through the
// Product Advertising API, so a hand-attached destination is the only one that
// exists - and its price is the only one the page can quote, which it does as
// a dated RRP rather than as a live figure.
//
// Only a platform that builds Amazon links (buildsAmazonLinks) gets the dossier
// rows, the healing and the commercial gate. On any other platform an attached
// offer is the only destination a /go/ link can have; the rest are stripped.
import {
  amazonSearchUrl,
  estimateReadTime,
  goLinkSearchTerms,
  goSlugsIn,
  isWebUrl,
  MONETISED_INTENTS,
  pickCover,
  storedHeroAlt,
  validateArticle,
  voiceFor,
} from '../content/contract.js';
import { pageClaims, pickEvidence } from '../content/claims.js';
import { citationStyleFor } from '../content/citations.js';
import {
  appendComplianceFooter,
  type ComplianceHit,
  complianceReport,
  previewOddsAsAt,
} from '../content/compliance.js';
import { offerLinkRow, pickOfferFrom } from '../content/offers.js';
import { graphicSourceUrls, mapOutsideGraphicBlocks } from '../content/graphics.js';
import { dossierSources, stripUnresolvedCitations, withGraphicSources } from '../content/sources.js';
import { buildsAmazonLinks } from '../platform/types.js';
import { productSearchTerm, verifyAmazonProductUrl } from '../tools/amazon.js';
import { editionToday, type PromptContext } from './context.js';
import type { AffiliateLinkRow, ArticleRow, ProductOffer } from '../pipeline/types.js';

export interface AssembledArticle {
  frontmatter: Record<string, unknown>;
  affiliateLinks: AffiliateLinkRow[];
  /** Body after stripping the /go/ links that could not be healed either. */
  body: string;
  /** Slugs whose destination came from an attached offer record. */
  offerSlugs: string[];
  /** Slugs linked to an Amazon search built from the draft's own words. */
  healedSlugs: string[];
  droppedSlugs: string[];
  /** For a preview, when the stalest price in its picks table was seen (ISO 8601); unset otherwise. */
  oddsAsAt?: string;
}

/**
 * Categories whose subject is a physical thing somebody could have sent us.
 *
 * The review-unit disclosure only answers a question the piece raises. A
 * savings-account explainer or a travel guide has no unit to have been lent,
 * and "we were not sent a unit and did not buy one" under its byline answers
 * nobody while displacing the line that piece does need - the one saying we do
 * not test products.
 */
const PHYSICAL_GOODS_CATEGORIES = new Set(['Tech', 'Home', 'Fashion', 'Health']);

function uniqueEntities(entities: string[]): string[] {
  const seen = new Set<string>();
  for (const entity of entities) {
    const name = entity.trim();
    if (name) seen.add(name);
  }
  return [...seen];
}

/** The text an assembly problem's hits sit in: the body, or a headline field the check reads. */
export const ASSEMBLY_FIELDS = ['body', 'title', 'dek', 'tags', 'heroAlt'] as const;
export type AssemblyField = (typeof ASSEMBLY_FIELDS)[number];

/** One reason the article cannot be published as assembled. */
export interface AssemblyProblem {
  /** The operator-facing sentence. */
  message: string;
  /** The rule it breaks, by name: "certainty language", or "contract" for validateArticle's checks. */
  rule: string;
  /** The text its hits sit in; null for a problem with the article as a whole. */
  field: AssemblyField | null;
  /** True when rewording the sentences in `hits` would clear it. */
  repairable: boolean;
  hits: readonly ComplianceHit[];
}

export const ASSEMBLY_VALIDATION_FAILED_MESSAGE = 'assembly validation failed';

/** The draft broke the contract or a compliance rule; `problems` says where and whether rewording can fix it. */
export class AssemblyValidationError extends Error {
  override readonly name = 'AssemblyValidationError';

  constructor(
    readonly problems: readonly AssemblyProblem[],
    /**
     * The body as it was checked - after unlinkable /go/ links and unresolved
     * citations were stripped - which is the text the body hits' sentences
     * are verbatim slices of.
     */
    readonly body: string,
  ) {
    super(`${ASSEMBLY_VALIDATION_FAILED_MESSAGE}:\n- ${problems.map((problem) => problem.message).join('\n- ')}`);
  }

  /** True when every problem is wording a rewrite of its sentences could fix. */
  get repairable(): boolean {
    return this.problems.every((problem) => problem.repairable);
  }
}

const HEADLINE_FIELDS: Array<[key: Exclude<AssemblyField, 'body'>, name: string]> = [
  ['title', 'title'],
  ['dek', 'dek'],
  ['tags', 'tags'],
  ['heroAlt', 'hero alt text'],
];

function headlineComplianceProblems(frontmatter: Record<string, unknown>, ctx: PromptContext): AssemblyProblem[] {
  return HEADLINE_FIELDS.flatMap(([key, name]) => {
    const value = frontmatter[key];
    // Each tag is checked on its own: a tag is the unit a rewording replaces, and the one the message quotes.
    const texts = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : [];
    return texts.flatMap((text) =>
      complianceReport(text, ctx).map((problem) => ({
        message: `${name}: ${problem.message}`,
        rule: problem.rule,
        field: key,
        repairable: problem.repairable,
        hits: key === 'tags' ? problem.hits.map((hit) => ({ ...hit, sentence: text })) : problem.hits,
      })),
    );
  });
}

/**
 * The hero alt text an assembly stamps: the column beside an operator-dropped
 * hero image, which outranks whatever an earlier pass stored, or else the alt
 * the stored frontmatter carries.
 */
export function articleHeroAlt(article: ArticleRow): string | null {
  return article.hero_image_url ? article.hero_alt : storedHeroAlt(article.frontmatter);
}

/** The article with its hero alt text replaced where articleHeroAlt reads it from. */
export function withArticleHeroAlt(article: ArticleRow, heroAlt: string): ArticleRow {
  return article.hero_image_url
    ? { ...article, hero_alt: heroAlt }
    : { ...article, frontmatter: { ...article.frontmatter, heroAlt } };
}

export async function runAssembler(
  ctx: PromptContext,
  article: ArticleRow,
  offers: ProductOffer[] = [],
): Promise<AssembledArticle> {
  const brief = article.outline!;
  let body = article.draft_md!;
  const slugsInBody = goSlugsIn(body);
  const products = article.research?.products ?? [];
  // The audience's day, not the server's: every date stamped below is a
  // calendar day this publication states - the pubDate, the review stamp, and
  // the day an offer's price is judged current against.
  const today = editionToday(ctx.edition);
  const offerBySlug = new Map(offers.map((offer) => [offer.go_slug, offer]));
  const amazonLinks = buildsAmazonLinks(ctx.platform.monetisation);
  // The slugs the dossier and healing may back: none, on a platform that
  // builds no Amazon links.
  const amazonSlugs = amazonLinks ? slugsInBody : [];

  // The deterministic parts never go through the LLM. A re-assembly (e.g. the
  // admin-feedback loop) keeps the original pubDate and any hero image already
  // found, and stamps updatedDate instead.
  const prior = article.frontmatter ?? {};
  const pubDate = typeof prior.pubDate === 'string' ? prior.pubDate : today;
  const frontmatter: Record<string, unknown> = {
    title: brief.seoTitle,
    dek: brief.dek,
    category: article.category,
    postType: article.post_type,
    kind: brief.kind,
    // A brief outlined before the platform had voices of its own names another
    // platform's beat; it publishes in this platform's voice instead.
    author: voiceFor(ctx.platform, brief.author, article.category).id,
    tags: brief.tags,
    pubDate,
    ...(pubDate !== today ? { updatedDate: today } : {}),
    // Stamped on every pass, including a re-assembly that leaves pubDate
    // alone. It is the date the piece was last rebuilt from its research and
    // checked against its sources, which is a different promise from when it
    // first went up, and the one the article's review stamp makes.
    lastReviewed: today,
    readTime: estimateReadTime(body),
    cover: pickCover(brief.slug),
    featured: false,
    draft: false,
  };
  // An operator-dropped hero image outranks whatever the image agent found on
  // an earlier pass — that's the whole point of dropping one. Stamping it here
  // (not only in the image stage) is what lets an image attached at brief time
  // survive every re-assembly.
  const heroImage =
    article.hero_image_url ?? (typeof prior.heroImage === 'string' ? prior.heroImage : null);
  const heroAlt = articleHeroAlt(article);
  if (heroImage) {
    frontmatter.heroImage = heroImage;
    if (heroAlt) frontmatter.heroAlt = heroAlt;
  }

  // The resolution order, in the order it resolves. An offer an editor
  // attached outranks everything the pipeline can build for itself: it is the
  // only destination that can exist on announcement day, when the SKU is in no
  // feed and cannot be polled through the Product Advertising API. Then a
  // liveness-verified ASIN, then the search link healed out of the draft.
  const bySlug = new Map<string, AffiliateLinkRow>();
  const offerSlugs: string[] = [];
  for (const slug of slugsInBody) {
    const offer = offerBySlug.get(slug);
    if (!offer) continue;
    bySlug.set(slug, offerLinkRow(offer, brief.slug));
    offerSlugs.push(slug);
  }

  // One affiliate row per remaining /go/ slug in the body, from the dossier.
  for (const slug of amazonSlugs) {
    if (bySlug.has(slug)) continue;
    const product = products.find((p) => p.goSlug === slug);
    if (!product) continue; // no dossier product behind this slug → stripped below

    const search = productSearchTerm(product);
    // Only a liveness-probed ASIN ships, and only for its own marketplace.
    const verified = product.amazonUrl ? await verifyAmazonProductUrl(product.amazonUrl) : null;

    bySlug.set(slug, {
      slug,
      // Safety-net destination (used only if the resolver can't build one):
      // home-market search results — always a live page.
      default_url: amazonSearchUrl(search),
      regions_json: {
        network: 'amazon',
        search,
        ...(verified ? { asins: { [verified.region]: verified.asin } } : {}),
      },
      note: `${product.name} — ${verified ? `ASIN ${verified.asin} (${verified.region}, verified ${today})` : 'search link (no verified ASIN)'}, used by ${brief.slug}`,
    });
  }

  // A /go/ slug with no dossier product behind it still names a real product:
  // the words on the link - or failing those, the slug itself, which is a
  // product name kebab-cased - are that name, and `amazonSearchUrl` asks for
  // nothing else. So the link is rebuilt from the body rather than deleted -
  // stripping it destroys the evidence of what the reader was promised, and
  // the monetisation gate below then fails the piece on its absence.
  //
  // The destination class is the same one every resolved row already carries
  // as its `default_url` safety net, so a healed link needs no disclosure the
  // page does not already make.
  const healable = goLinkSearchTerms(body);
  const healedSlugs: string[] = [];
  for (const slug of amazonSlugs) {
    if (bySlug.has(slug)) continue;
    const named = healable.get(slug);
    if (!named) continue; // the link names no product → stripped below
    const search = productSearchTerm({ name: named.term });
    bySlug.set(slug, {
      slug,
      default_url: amazonSearchUrl(search),
      regions_json: { network: 'amazon', search },
      // Never allowed to displace another article's row for the same slug:
      // this is a guess rebuilt from one draft, and the slug map is site-wide.
      healed: true,
      note: `${search} - healed from ${named.source}, no dossier product behind it, used by ${brief.slug}`,
    });
    healedSlugs.push(slug);
  }
  const finalLinks = [...bySlug.values()];

  // What is left names nothing to search for, and a /go/ slug with no row
  // would fail the site build. Rather than failing the article, strip those
  // links and keep the sentence as plain text.
  const droppedSlugs = slugsInBody.filter((slug) => !bySlug.has(slug));
  for (const slug of droppedSlugs) {
    body = body
      .replace(new RegExp(`\\[([^\\]]*)\\]\\(/go/${slug}\\)`, 'g'), '$1')
      .replace(new RegExp(`/go/${slug}`, 'g'), '');
  }

  // The tier-labelled figures the page prints. Built before the source list
  // so a tester the facts never happened to quote still reaches it.
  const claims = pageClaims(
    article.research?.claims ?? [],
    (subject) => products.find((p) => p.name.trim().toLowerCase() === subject.trim().toLowerCase())?.goSlug,
  );
  // The sources the page shows, and the markers in the body that point at
  // them. A marker numbered past the end of the list has nothing to link to,
  // so it goes the same way an unresolvable /go/ link does — the sentence
  // survives, the broken reference does not. A site that cites in plain words
  // keeps its sources list and loses every marker.
  const citedSources = dossierSources(article.research, ctx.platform.monetisation === 'betting');
  const linkableMarkers = citationStyleFor(ctx.platform.id) === 'markers' ? citedSources.length : 0;
  // A graphic's JSON is no prose: a one-value array reads as a marker.
  body = mapOutsideGraphicBlocks(body, (prose) => stripUnresolvedCitations(prose, linkableMarkers));
  const sources = withGraphicSources(citedSources, graphicSourceUrls(body));
  frontmatter.readTime = estimateReadTime(body);

  // Structured-data inputs for the site's JSON-LD graph. `picks` is keyed off
  // the resolved affiliate rows, not the raw body, so every Offer URL the site
  // emits has a live /go/ destination behind it.
  const entities = uniqueEntities(article.keyword_plan?.entities ?? []);
  const priorBadges = new Map(
    (Array.isArray(prior.picks) ? (prior.picks as Array<Record<string, unknown>>) : [])
      .filter((pick) => typeof pick.goSlug === 'string' && typeof pick.badge === 'string')
      .map((pick) => [pick.goSlug as string, pick.badge as string]),
  );
  const picks = [...bySlug.keys()].flatMap((slug) => {
    const product = products.find((p) => p.goSlug === slug);
    const offer = offerBySlug.get(slug);
    // An attached offer names its own product, so a launch-window SKU the
    // dossier never carried is still a pick - which is the point: it is the
    // one the reader most needs the release date and the price stamp for.
    const name = (product?.name ?? offer?.product_name ?? '').trim();
    // A nameless product is a broken dossier row, not a pick. Skipping it keeps
    // the article publishable — the affiliate link behind it still works.
    if (!name) return [];
    const brand = product?.brand?.trim();
    // The offer's figure is a price somebody actually saw on a stated day; the
    // dossier's is an approximation from the research. The dated one wins, and
    // rides with the stamp that says what it is.
    const pickOffer = offer ? pickOfferFrom(offer, today) : null;
    const price = pickOffer?.price ?? product?.approxPrice?.trim();
    // An award is editorial and survives a re-assembly: it was not the
    // research's to give, and it is not the research's to take away. What it
    // may not survive is the claim check below, which refuses a badge with
    // nothing measured behind it however it got here.
    const badge = priorBadges.get(slug);
    return [
      {
        name,
        ...(brand ? { brand } : {}),
        ...(price ? { price } : {}),
        goSlug: slug,
        ...(badge ? { badge } : {}),
        evidence: pickEvidence({ name, goSlug: slug }, claims),
        ...(pickOffer ? { offer: pickOffer } : {}),
      },
    ];
  });
  if (sources.length > 0) frontmatter.sources = sources;
  if (entities.length > 0) frontmatter.entities = entities;
  if (picks.length > 0) frontmatter.picks = picks;
  if (claims.length > 0) frontmatter.claims = claims;
  // The launch window is a fact about the product, not about the piece, so it
  // rides through every re-assembly untouched. The page reads the date and
  // works out for itself whether the window is still open.
  if (article.research?.launch?.releaseDate) {
    const launch = article.research.launch;
    frontmatter.launch = {
      product: launch.product || (picks[0]?.name ?? brief.seoTitle),
      releaseDate: launch.releaseDate,
      // Re-checked rather than trusted: this dossier may have been filed
      // before the researcher gated the scheme, and the notice renders it as
      // an outbound link. A bad link is dropped; the release date stands.
      ...(isWebUrl(launch.sourceUrl ?? '') ? { sourceUrl: launch.sourceUrl } : {}),
    };
  }
  // Stated on every piece about a product, including - especially - the case
  // where there was no unit. Silence is what the ACCC's reviews sweep found
  // most often, and "we were not sent one" is the disclosure a reader of a
  // no-sponsored-posts site is owed. A piece with no product in it is the one
  // case where the sentence is noise rather than disclosure. Posts already
  // live carry none of this and render exactly as they did until they are next
  // re-assembled.
  const unit = article.research?.reviewUnit ?? null;
  // A benefit actually received is disclosed wherever it lands: a loaned or
  // bought unit is the disclosure the sweep is about, and the category it was
  // filed under does not change that.
  const aboutAProduct =
    (unit !== null && unit.acquisition !== 'none') ||
    picks.length > 0 ||
    products.length > 0 ||
    PHYSICAL_GOODS_CATEGORIES.has(article.category);
  if (aboutAProduct) {
    frontmatter.reviewUnit = {
      acquisition: unit?.acquisition ?? 'none',
      ...(unit?.supplier ? { supplier: unit.supplier } : {}),
      ...(unit?.paid ? { paid: unit.paid } : {}),
      ...(unit?.returned ? { returned: unit.returned } : {}),
    };
  }
  // An edition that quotes no currency amounts states none.
  if (ctx.edition.currency) frontmatter.currency = ctx.edition.currency;

  // Only after healing has had its turn: a commercial piece with nothing
  // clickable on it either linked nothing at all or named nothing a reader
  // could be sent to. This is not a judgement about revenue - a launch-window
  // piece settles its commission 6-12+ weeks after the traffic, so nobody can
  // tell at publish time what a page earns. It is the page failing to do what
  // a "which should I buy" piece exists to do. No rewording adds a link, so it
  // stops a compliance repair before one starts.
  // A platform that builds no Amazon links has nothing it could have built a
  // link from, so only an attached offer could have put one on the page.
  const intent = article.keyword_plan?.intent;
  const nothingToClick: AssemblyProblem[] =
    amazonLinks && finalLinks.length === 0 && intent && MONETISED_INTENTS.has(intent)
      ? [
          {
            message:
              `no affiliate links for a ${intent} piece: the dossier carried ${products.length} product(s), ` +
              `the draft linked ${slugsInBody.length} /go/ slug(s), and healing recovered ` +
              `${healedSlugs.length} of ${slugsInBody.length}` +
              `${droppedSlugs.length > 0 ? ` (nothing nameable in: ${droppedSlugs.join(', ')})` : ''}. ` +
              `There is nothing on the page for a reader to click.`,
            rule: 'affiliate links',
            field: null,
            repairable: false,
            hits: [],
          },
        ]
      : [];

  // Anything left is a genuine contract violation (schema, raw merchant URL,
  // non-approved merchant destination, a category or post type the platform
  // does not publish).
  const problems: AssemblyProblem[] = [
    ...validateArticle(body, frontmatter, finalLinks, ctx.platform).map(
      (message): AssemblyProblem => ({ message, rule: 'contract', field: null, repairable: false, hits: [] }),
    ),
    ...complianceReport(body, ctx, {
      postType: article.post_type,
      priceObservations: article.research?.priceObservations,
      sourceUrls: sources.map((source) => source.url),
      links: finalLinks,
    }).map(({ message, rule, repairable, hits }): AssemblyProblem => ({
      message,
      rule,
      field: hits.length > 0 ? 'body' : null,
      repairable,
      hits,
    })),
    // The headline and dek are model-written too, and the most visible text
    // on the page and in every distribution post.
    ...headlineComplianceProblems(frontmatter, ctx),
    ...nothingToClick,
  ];
  if (problems.length > 0) throw new AssemblyValidationError(problems, body);

  const oddsAsAt = article.post_type === 'preview' ? previewOddsAsAt(body) : null;
  // Appended from the edition's data after every check, so no model ever
  // writes - or gets to reword - the responsible-gambling notice.
  body = appendComplianceFooter(body, ctx.edition);

  return {
    frontmatter,
    affiliateLinks: finalLinks,
    body,
    offerSlugs,
    healedSlugs,
    droppedSlugs,
    ...(oddsAsAt ? { oddsAsAt } : {}),
  };
}
