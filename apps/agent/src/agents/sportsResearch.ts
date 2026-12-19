// PunterGang articles and previews use the shared dossier format. The sources
// that can fill it are fixtures, reporting and market observations.
import { SPORT_SOURCES } from '../content/evidence.js';
import type { PlannedStratum } from './researcher.js';

export function sportsSearchPlan(title: string): PlannedStratum[] {
  return [
    {
      key: 'primary', label: 'OFFICIAL SOURCES', brief: SPORT_SOURCES.primary,
      queries: [`${title} official schedule rules`, `${title} team news match report`],
    },
    {
      key: 'expert', label: 'INDEPENDENT SPORTS REPORTING', brief: SPORT_SOURCES.expert,
      queries: [`${title} sports analysis statistics`, `${title} independent reporting form data`],
    },
    {
      key: 'price', label: 'PUBLISHED ODDS', brief: SPORT_SOURCES.price,
      queries: [`${title} decimal odds comparison`, `${title} market odds sports news`],
    },
    {
      key: 'competing', label: 'COMPETING COVERAGE', brief: SPORT_SOURCES.competing,
      queries: [`${title} analysis`, `${title} explainer`],
    },
  ];
}

const ODDS_RESEARCH_RULES = `File only published decimal odds for a market and selection in the event or
round being covered. Exclude other events, forecasts, probabilities, tickets,
subscriptions and monetary amounts. If no line is open, return [] for
priceObservations. Never estimate a price or observation time.
Use product for the fixture, market and selection. Set currency to "unknown"
because odds are unitless. Retailer names the news or odds-comparison publisher.
Record the source URL, observedAt with its UTC offset when you read the number,
and dateChecked as the calendar date of that observation.`;

export const SPORTS_RESEARCH_RULES = `Verify facts against the supplied evidence and the pages you open. Give each
fact its publisher, source URL and publication date where known. Use "primary"
for the organiser, governing body or team. Use "expert" for original independent
reporting or analysis with named evidence. A page repeating another source is
an "aggregator". If unsure, use "unknown". Never upgrade a source to hit a count.
Use competing coverage only for competitorNotes. Identify the reporting gap.
${ODDS_RESEARCH_RULES}`;

export const ODDS_SHAPE = `"priceObservations": [{"product": string, "value": number (decimal odds), "currency": "unknown",
 "retailer": string, "dateChecked": string (YYYY-MM-DD), "sourceUrl": string,
 "observedAt": string (ISO 8601 date-time with its UTC offset)}]`;

export const SPORTS_FIELDS = `"products": [], "failureModes": [], "whoShouldNotBuy": [], "ownerComplaints": [],
 "testedClaims": [], "claims": [], "launch": null,
 ${ODDS_SHAPE},`;
