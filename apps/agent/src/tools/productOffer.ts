// The offer a product page states to machines: its price, currency, stock and
// the day its price holds until, from the schema.org data in its markup
// (JSON-LD first, then itemprop and product: meta tags). What a page shows
// people is not read here: a price taken from prose is the model's to find and
// the deal checks' to prove (content/dealChecks.ts).
import { z } from 'zod';

/** One price a page states for the product it sells. */
export interface ProductOffer {
  /** Cents of `currency`. */
  priceCents: number;
  /** ISO 4217, upper case. */
  currency: string;
  /** Whether the page says it is in stock; null when it says nothing either way. */
  inStock: boolean | null;
  /** The day or moment the page says this price holds until, as written; null when it gives none. */
  priceValidUntil: string | null;
  /** The retailer's own list or strikethrough price, in cents of `currency`, kept as evidence only; null when stated none. */
  statedWasCents: number | null;
}

const IN_STOCK = new Set(['instock', 'limitedavailability', 'onlineonly', 'instoreonly']);
const OUT_OF_STOCK = new Set(['outofstock', 'soldout', 'discontinued', 'preorder', 'presale', 'backorder']);
/** schema.org's price types for a price that is not the selling one. */
const WAS_PRICE_TYPES = /(?:ListPrice|StrikethroughPrice|MSRP|SRP)$/i;
const LD_JSON = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
const META_TAG = /<meta\b[^>]*>/gi;

const priceValue = z.union([z.number(), z.string()]);

/** A price as a page writes it, such as 1299, "1299.00" or "1,299.00", in cents; null when it is not one. */
export function priceCentsOf(value: unknown): number | null {
  const parsed = priceValue.safeParse(value);
  if (!parsed.success) return null;
  const text = String(parsed.data).trim().replace(/,/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return cents > 0 ? cents : null;
}

/** The offers a page's markup states, in the order it states them. */
export function productOffers(html: string): ProductOffer[] {
  const fromJsonLd = [...html.matchAll(LD_JSON)].flatMap((match) => offersInJson(parsedJson(match[1])));
  return fromJsonLd.length > 0 ? fromJsonLd : offersInMetaTags(html);
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text.trim());
  } catch {
    return undefined;
  }
}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

function typesOf(node: JsonObject): string[] {
  return asList(node['@type']).filter((type): type is string => typeof type === 'string');
}

/** Every Product's offers anywhere in a JSON-LD document, @graph and nesting included. */
function offersInJson(value: unknown): ProductOffer[] {
  if (Array.isArray(value)) return value.flatMap(offersInJson);
  if (!isObject(value)) return [];
  if (typesOf(value).includes('Product')) return asList(value.offers).flatMap(offersOfNode);
  return Object.values(value).flatMap(offersInJson);
}

function offersOfNode(node: unknown): ProductOffer[] {
  if (!isObject(node)) return [];
  if (typesOf(node).includes('AggregateOffer')) {
    const nested = asList(node.offers).flatMap(offersOfNode);
    if (nested.length > 0) return nested;
    // A range is no one price; only a range of one is.
    if (priceCentsOf(node.lowPrice) === null || priceCentsOf(node.lowPrice) !== priceCentsOf(node.highPrice)) return [];
    return offerOf({ ...node, price: node.lowPrice });
  }
  return offerOf(node);
}

function offerOf(node: JsonObject): ProductOffer[] {
  const specifications = asList(node.priceSpecification).filter(isObject);
  const selling = specifications.find((spec) => !WAS_PRICE_TYPES.test(String(spec.priceType ?? '')));
  const was = specifications.find((spec) => WAS_PRICE_TYPES.test(String(spec.priceType ?? '')));
  const priceCents = priceCentsOf(node.price ?? selling?.price);
  const currency = String(node.priceCurrency ?? selling?.priceCurrency ?? '').trim().toUpperCase();
  if (priceCents === null || !/^[A-Z]{3}$/.test(currency)) return [];
  const statedWasCents = was ? priceCentsOf(was.price) : null;
  return [
    {
      priceCents,
      currency,
      inStock: stockOf(node.availability),
      priceValidUntil: typeof node.priceValidUntil === 'string' ? node.priceValidUntil.trim() || null : null,
      statedWasCents: statedWasCents !== null && statedWasCents > priceCents ? statedWasCents : null,
    },
  ];
}

/** Whether a schema.org availability says in stock, out of it, or nothing either way. */
function stockOf(availability: unknown): boolean | null {
  if (typeof availability !== 'string') return null;
  const term = availability.trim().replace(/^.*[/:]/, '').toLowerCase().replace(/[\s_-]+/g, '');
  if (IN_STOCK.has(term)) return true;
  if (OUT_OF_STOCK.has(term)) return false;
  return null;
}

/** The offer itemprop or product: meta tags state, for a page with no JSON-LD. */
function offersInMetaTags(html: string): ProductOffer[] {
  const meta = new Map<string, string>();
  for (const [tag] of html.matchAll(META_TAG)) {
    const name = /\b(?:itemprop|property)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (name && content !== undefined && !meta.has(name)) meta.set(name, content);
  }
  const priceCents = priceCentsOf(meta.get('price') ?? meta.get('product:price:amount'));
  const currency = (meta.get('pricecurrency') ?? meta.get('product:price:currency') ?? '').trim().toUpperCase();
  if (priceCents === null || !/^[A-Z]{3}$/.test(currency)) return [];
  return [
    {
      priceCents,
      currency,
      inStock: stockOf(meta.get('availability') ?? meta.get('product:availability')),
      priceValidUntil: meta.get('pricevaliduntil')?.trim() || null,
      statedWasCents: null,
    },
  ];
}
