// Facts a writing stage found by live search, on their way into the research.
//
// The reviewer, the approver and the assembler trust the research and
// nothing else, so a fact the outliner, writer or editor found has to land
// there to be usable at all. It gets in two steps and no other way: the verify
// server's record_fact tool files it with this ledger, only when its source is
// a page that run read with read_page, and withFoundFacts adds what was filed
// to the end of research.facts in the same write that saves the stage's work.
import { z } from 'zod';
import { isCalendarDate } from '../lib/calendarDate.js';
import type { DossierFact, FactFindingStage, ResearchDossier } from '../pipeline/types.js';
import type { Platform } from '../platform/types.js';
import { type CitationStyle, citationStyleFor } from './citations.js';
import { dossierSources, parseSourceUrl, SOURCE_TIERS } from './sources.js';

/** The most facts one stage run may add, one for each page it may read. */
export const MAX_FOUND_FACTS = 5;

/** Why record_fact turned a fact away. */
export const FACT_REFUSALS = ['unread_source', 'limit_reached'] as const;

export type FactRefusal = (typeof FACT_REFUSALS)[number];

export function isFactRefusal(value: unknown): value is FactRefusal {
  return typeof value === 'string' && (FACT_REFUSALS as readonly string[]).includes(value);
}

/** What record_fact is called with. */
export const foundFactSchema = z.object({
  fact: z.string().trim().min(1).describe('The fact as one plain sentence, exactly as the page supports it.'),
  sourceUrl: z
    .string()
    .url()
    .describe('The page the fact is on, as read_page returned it. It must be a page you read in this run.'),
  publisher: z.string().trim().min(1).describe('Who published the page, in a reader\'s words ("Sony", "AFL").'),
  date: z
    .string()
    .trim()
    .refine(isCalendarDate, 'a date the calendar has, as YYYY, YYYY-MM or YYYY-MM-DD')
    .nullable()
    .describe('The date the page carries, as YYYY, YYYY-MM or YYYY-MM-DD; null when it shows none.'),
  tier: z.enum(SOURCE_TIERS).describe('What the source is: the maker or organiser itself is "primary".'),
});

export type FoundFact = z.infer<typeof foundFactSchema>;

/** A found fact as the research holds it: a research fact that says which stage found it. */
export type FoundDossierFact = DossierFact & { foundBy: FactFindingStage };

/** What one stage run found: the facts it filed and how many it was refused, by why. */
export interface FoundFactsOutcome {
  facts: readonly FoundDossierFact[];
  refused: Readonly<Record<FactRefusal, number>>;
}

export type FactRecording =
  | { recorded: true; reply: string }
  | { recorded: false; refusal: FactRefusal; reply: string };

/** A source address as research compares them, or null when it is not one a reader could open. */
export function sourceKey(url: string): string | null {
  return parseSourceUrl(url)?.href ?? null;
}

const factKey = ({ sourceUrl, fact }: Pick<DossierFact, 'sourceUrl' | 'fact'>): string =>
  `${sourceKey(sourceUrl) ?? sourceUrl}\n${fact.replace(/\s+/g, ' ').trim().toLowerCase()}`;

/**
 * The facts one stage run filed, and the citation number each one carries.
 * Numbered as dossierSources will number them once withFoundFacts has added
 * them: a page the research already lists keeps its number, and a new page
 * comes after every existing source and every page filed before it.
 */
export class FoundFactLedger {
  private readonly listed: readonly string[];
  private readonly citations: CitationStyle;
  private readonly found: FoundDossierFact[] = [];
  private readonly refusals = Object.fromEntries(FACT_REFUSALS.map((refusal) => [refusal, 0])) as Record<
    FactRefusal,
    number
  >;

  constructor(
    dossier: ResearchDossier | null,
    platform: Pick<Platform, 'id' | 'monetisation'>,
    private readonly stage: FactFindingStage,
  ) {
    this.listed = dossierSources(dossier, platform.monetisation === 'betting').map((source) => source.url);
    this.citations = citationStyleFor(platform.id);
  }

  /** File a fact whose source is one of `pagesRead`, the pages this run read. */
  record(stated: FoundFact, pagesRead: ReadonlySet<string>): FactRecording {
    const url = sourceKey(stated.sourceUrl);
    if (url === null || !pagesRead.has(url)) {
      return this.refuse(
        'unread_source',
        `${stated.sourceUrl} was not opened with read_page in this run, and a search snippet is not a source. ` +
          'Read the page with read_page first, or leave the fact out.',
      );
    }
    const fact: FoundDossierFact = {
      fact: stated.fact,
      sourceUrl: url,
      tier: stated.tier,
      date: stated.date,
      publisher: stated.publisher,
      foundBy: this.stage,
    };
    const filed = this.found.some((earlier) => factKey(earlier) === factKey(fact));
    if (!filed) {
      if (this.found.length >= MAX_FOUND_FACTS) {
        return this.refuse(
          'limit_reached',
          `this run has already recorded ${MAX_FOUND_FACTS} found facts, the most it may. Leave it out.`,
        );
      }
      this.found.push(fact);
    }
    return { recorded: true, reply: this.citeAs(fact) };
  }

  outcome(): FoundFactsOutcome {
    return { facts: [...this.found], refused: { ...this.refusals } };
  }

  private refuse(refusal: FactRefusal, why: string): FactRecording {
    this.refusals[refusal] += 1;
    return { recorded: false, refusal, reply: `Not recorded, and this fact cannot be used: ${why}` };
  }

  private citeAs({ sourceUrl, publisher }: FoundDossierFact): string {
    if (this.citations === 'plain-words') {
      return `Recorded in the research. Write no citation marker: name the source in words where the reader needs it (${publisher}).`;
    }
    const listedAt = this.listed.indexOf(sourceUrl);
    if (listedAt >= 0) {
      return `Recorded in the research. The page is already source [${listedAt + 1}]: cite the fact as [${listedAt + 1}].`;
    }
    const added = [...new Set(this.found.map((fact) => fact.sourceUrl))].filter((url) => !this.listed.includes(url));
    const number = this.listed.length + added.indexOf(sourceUrl) + 1;
    return `Recorded in the research as source [${number}]: cite the fact as [${number}].`;
  }
}

/**
 * The research with the found facts added to the end of its facts, each one
 * only once: a fact already there from the same page is not added again.
 */
export function withFoundFacts(dossier: ResearchDossier, facts: readonly FoundDossierFact[]): ResearchDossier {
  const known = new Set((dossier.facts ?? []).map(factKey));
  const added: FoundDossierFact[] = [];
  for (const fact of facts) {
    const key = factKey(fact);
    if (known.has(key)) continue;
    known.add(key);
    added.push(fact);
  }
  return added.length === 0 ? dossier : { ...dossier, facts: [...(dossier.facts ?? []), ...added] };
}
