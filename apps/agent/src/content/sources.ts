// The sources a published article shows, derived from the research dossier.
//
// This is the deterministic half of the trust surface: what the reader sees
// under "Sources" is exactly what the researcher gathered, in the order it
// gathered it, with nothing added by a model. The writer is handed the same
// numbered list it produces here, so a citation marker in the body and an
// entry in the visible list always mean the same source.
//
// The fact shape is declared structurally rather than imported from
// pipeline/types.ts so this file type-checks against any dossier that carries
// `fact` and `sourceUrl` - including the rows already in Postgres, written
// before the researcher was tiered.
import { claimTier, cohortRaterFor } from './claims.js';
import { isCalendarDate } from '../lib/calendarDate.js';
import { hostLabel } from '../lib/hostLabel.js';
import { isFactFindingStage, type ResearchDossier } from '../pipeline/types.js';

/**
 * Where a claim came from, and therefore what it is worth. Mirrors
 * `SourceTier` in pipeline/types.ts. 'unknown' is a visible state: a source we
 * could not place says so rather than being quietly promoted.
 */
export const SOURCE_TIERS = ['primary', 'expert', 'owner', 'aggregator', 'unknown'] as const;

export type SourceTier = (typeof SOURCE_TIERS)[number];

/** The parts of a dossier fact this module reads. Nothing else is its business. */
export interface DossierFact {
  fact: string;
  sourceUrl: string;
  tier?: SourceTier;
  date?: string | null;
  publisher?: string | null;
  /** The stage that found it by live search; read back from stored research, so checked before it is trusted. */
  foundBy?: unknown;
}

/**
 * The measurement a source published, when it published one.
 *
 * Carried through to the page so the evidence panel can say what was measured
 * and under what conditions, rather than only who said something. A protocol
 * is what makes a number checkable, so it travels with the number.
 */
export interface SourceMeasurement {
  /** What was measured: "Peak brightness", "Battery life, screen-on". */
  metric: string;
  /** The figure, as the source published it. */
  measured: string;
  /** The protocol or conditions, in the tester's words. */
  conditions?: string;
  /** A figure this source has since corrected away from, kept visible. */
  withdrawn?: string;
}

/** One entry of the article's `sources` frontmatter, and of the visible list. */
export interface ArticleSource {
  url: string;
  publisher: string;
  /** 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD', as the source itself gives it. */
  date?: string;
  tier?: SourceTier;
  /** What was measured: "Peak brightness". */
  metric?: string;
  /** The figure, as published. */
  measured?: string;
  /** The protocol the figure was measured under. */
  conditions?: string;
  /** A figure this source has since corrected away from. */
  withdrawn?: string;
}

/** The parts of a dossier claim this module reads. */
export interface DossierClaim {
  /** The product the figure is about - half of what decides whether it measured it. */
  subject?: string | null;
  metric: string;
  measuredValue: string | null;
  measuredBy: string | null;
  conditions: string | null;
  measuredOn: string | null;
  measuredSourceUrl: string | null;
  withdrawnValue: string | null;
  /** What the source's result covers - the other half, for a cohort rater. */
  covers?: string | null;
}

/**
 * Whether this claim is a figure somebody measured of the model on the page -
 * the only thing a source row may present as one.
 *
 * Asked as "is it measured?" rather than "is it context?": the tier a claim
 * with no figure at all carries is 'manufacturer', which short-circuits ahead
 * of every cohort-rater test, so a rating filed without an extracted figure is
 * not context and is not a measurement either.
 */
function measuresItsSubject(claim: DossierClaim): boolean {
  const tier = claimTier(claim);
  return tier === 'measured' || tier === 'independent';
}

/**
 * Which stratum a source row taken from a claim belongs to.
 *
 * Somebody who published a figure and the protocol behind it is the expert
 * stratum by definition - that is what the tier means. A cohort rater
 * published neither: Canstar Blue's stars come off a brand satisfaction panel,
 * and a CHOICE score whose coverage does not name this model covers other
 * models, so the row is an aggregator - the same thing the claim itself is
 * labelled as on the page. Anything else without a measurement behind it is a
 * source we cannot place, and says so rather than being promoted into
 * "Independent testing" on the strength of having been cited.
 */
function claimRowTier(claim: DossierClaim): SourceTier {
  if (measuresItsSubject(claim)) return 'expert';
  return cohortRaterFor(claim.measuredBy, claim.measuredSourceUrl) === null ? 'unknown' : 'aggregator';
}

function statedDate(date: string | null | undefined): string | undefined {
  const stated = date?.trim();
  return stated && isCalendarDate(stated) ? stated : undefined;
}

function statedTier(tier: string | null | undefined): SourceTier | undefined {
  return SOURCE_TIERS.find((known) => known === tier);
}

/**
 * A source URL we could actually put in front of a reader, parsed.
 *
 * What is stored is the parser's normalised serialisation, never the raw
 * string: a source URL is attacker-influenceable (the researcher collects them
 * from search results), and `new URL()` percent-encodes the characters that
 * would otherwise let one break out of the `<script type="application/ld+json">`
 * block it is rendered into.
 *
 * Looser than lib/siteUrl.ts on purpose. Research is cleared of an address
 * nobody can open when it is filed, but older research still holds some, and
 * the markers in its article are numbered against this list: a row left out
 * would move every later marker to the wrong source.
 */
export function parseSourceUrl(stated: string | null | undefined): URL | null {
  const raw = stated?.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null;
}

const normaliseSourceUrl = (stated: string | null | undefined): string | null =>
  parseSourceUrl(stated)?.toString() ?? null;

/** Writer and assembler must number the same evidence in the same order. */
export function dossierSources(dossier: ResearchDossier | null, sports: boolean): ArticleSource[] {
  if (!dossier) return [];
  const observations = sports
    ? [...(dossier.priceObservations ?? []), ...(dossier.eventStart ? [dossier.eventStart] : [])]
    : [];
  return articleSources(dossier.facts ?? [], dossier.claims ?? [], observations);
}

/**
 * The dossier's sources, deduplicated by URL and limited to web pages.
 *
 * What is stored is the parser's normalised serialisation, never the raw
 * string: a source URL is attacker-influenceable (the researcher collects them
 * from search results), and `new URL()` percent-encodes the characters that
 * would otherwise let one break out of the `<script type="application/ld+json">`
 * block it is rendered into. Normalising also makes the dedupe set compare
 * canonical forms rather than incidental spelling.
 *
 * The publisher falls back to the hostname so the list never shows a reader a
 * blank attribution; the date and tier are omitted rather than guessed.
 */
export function articleSources(
  facts: readonly DossierFact[],
  claims: readonly DossierClaim[] = [],
  observations: readonly { sourceUrl: string; observedAt?: string }[] = [],
): ArticleSource[] {
  const seen = new Set<string>();
  const sources: ArticleSource[] = [];
  // Keyed by the same normalised URL the rows are deduplicated on, so a
  // measurement attaches to its source however the two spelled the address.
  const measurements = new Map<string, SourceMeasurement>();
  for (const claim of claims) {
    const url = normaliseSourceUrl(claim.measuredSourceUrl);
    const metric = claim.metric?.trim();
    // A measurement with nothing to say it measured is not one, and the
    // frontmatter schema refuses a blank metric - which would fail the whole
    // article over one incomplete row.
    if (url === null || !metric || !claim.measuredValue?.trim() || measurements.has(url)) continue;
    // A rating over a brand or a tested group is not a measurement of the
    // model on the page. Attaching it to a source row would print it under a
    // measured figure's heading, which is the one presentation this surface
    // exists to prevent. The tier decides it, so the row and the claim label
    // agree: a CHOICE lab result whose own coverage names this model is a
    // measurement of it, and a brand survey never is.
    if (!measuresItsSubject(claim)) continue;
    measurements.set(url, {
      metric,
      measured: claim.measuredValue.trim(),
      ...(claim.conditions ? { conditions: claim.conditions } : {}),
      ...(claim.withdrawnValue ? { withdrawn: claim.withdrawnValue } : {}),
    });
  }

  const addFactRows = (rows: readonly DossierFact[]): void => {
    for (const fact of rows) {
      const parsed = parseSourceUrl(fact.sourceUrl);
      if (parsed === null) continue;
      const url = parsed.toString();
      if (seen.has(url)) continue;
      seen.add(url);
      const publisher = fact.publisher?.trim() || hostLabel(parsed);
      // A URL with no hostname to fall back on (http:///path) would leave the
      // reader an unattributed row, which is worse than one fewer source.
      if (!publisher) continue;
      const date = statedDate(fact.date);
      const tier = statedTier(fact.tier);
      sources.push({
        url,
        publisher,
        ...(date ? { date } : {}),
        ...(tier ? { tier } : {}),
        ...(measurements.get(url) ?? {}),
      });
    }
  };

  addFactRows(facts.filter((fact) => !isFactFindingStage(fact.foundBy)));

  // A page that measured something cites the measurement, so a tester the
  // facts never happened to quote still belongs in the list. Appended rather
  // than merged in order: the body's citation markers are numbered against the
  // fact rows above, and inserting anything among them would renumber them.
  for (const claim of claims) {
    const parsed = parseSourceUrl(claim.measuredSourceUrl);
    if (parsed === null) continue;
    const url = parsed.toString();
    if (seen.has(url)) continue;
    const publisher = claim.measuredBy?.trim() || hostLabel(parsed);
    if (!publisher) continue;
    seen.add(url);
    const date = statedDate(claim.measuredOn);
    sources.push({
      url,
      publisher,
      ...(date ? { date } : {}),
      tier: claimRowTier(claim),
      ...(measurements.get(url) ?? {}),
    });
  }

  // An odds-only re-sweep can add a source without adding an ordinary fact.
  // Append those pages last so existing citation numbers keep their meaning.
  for (const observation of observations) {
    if (!observation.observedAt) continue;
    const parsed = parseSourceUrl(observation.sourceUrl);
    if (!parsed || seen.has(parsed.href)) continue;
    seen.add(parsed.href);
    sources.push({ url: parsed.href, publisher: hostLabel(parsed) });
  }

  // A fact a writing stage found by search was numbered after every source
  // above when it was recorded, and the draft cites it by that number.
  addFactRows(facts.filter((fact) => isFactFindingStage(fact.foundBy)));

  return sources;
}

/**
 * The page's sources with each page a graphic cites added, so the graphic's
 * source line links to a row of the list. Appended after the rows the body's
 * citation markers are numbered against, so those keep their numbers.
 */
export function withGraphicSources(sources: readonly ArticleSource[], graphicUrls: readonly string[]): ArticleSource[] {
  const listed = [...sources];
  const seen = new Set(sources.map((source) => source.url));
  for (const stated of graphicUrls) {
    const parsed = parseSourceUrl(stated);
    if (!parsed || seen.has(parsed.href)) continue;
    const publisher = hostLabel(parsed);
    if (!publisher) continue;
    seen.add(parsed.href);
    listed.push({ url: parsed.href, publisher });
  }
  return listed;
}

/**
 * The numbered source list the writer cites against, one line per source. The
 * indices are the ones the published article shows, because both come from
 * `articleSources` over the same dossier.
 */
export function numberedSourceList(sources: readonly ArticleSource[]): string {
  return sources
    .map(
      (source, index) =>
        `[${index + 1}] ${source.publisher}${source.date ? ` (${source.date})` : ''}${
          source.tier ? ` - ${source.tier} source` : ''
        } - ${source.url}`,
    )
    .join('\n');
}

/**
 * A bracketed citation marker: `[3]`, also straight after another one, but
 * never a markdown link (`[text](url)`) or link reference (`[text][3]`,
 * `[3]: url`). Any space in front of it is part of the match so removing a
 * broken marker does not leave one behind.
 */
const CITATION_MARKER = /[ \t]?(?<!\](?<!\[\d{1,3}\]))\[(\d{1,3})\](?![(:])/g;

/**
 * Drop the citation markers that point at a source the article does not carry.
 *
 * A marker is only worth showing if the reader can follow it, and the writer
 * numbering one past the end of the list is exactly the kind of drift that
 * turns a trust surface into a liability. Unresolvable markers are removed the
 * same way an unresolvable /go/ link is - the sentence survives, the broken
 * reference does not.
 */
export function stripUnresolvedCitations(body: string, sourceCount: number): string {
  return body.replace(CITATION_MARKER, (marker, index: string) => {
    const position = Number(index);
    return position >= 1 && position <= sourceCount ? marker : '';
  });
}

/** Every citation marker in the text, in order, as written: "[3]". */
export function citationMarkers(text: string): string[] {
  return [...text.matchAll(CITATION_MARKER)].map(([marker]) => marker.trim());
}

/** Every source index the body actually cites, in ascending order. */
export function citedSourceIndexes(body: string): number[] {
  const cited = new Set<number>();
  for (const [, index] of body.matchAll(CITATION_MARKER)) cited.add(Number(index));
  return [...cited].sort((a, b) => a - b);
}
