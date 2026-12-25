// The trust pages every edition has, in the order the footer and the trust
// pages' side navigation list them. Each id is the page's path segment.

export type TrustPageId = 'responsible-gambling' | 'privacy' | 'cookies';

export interface TrustPage {
  readonly id: TrustPageId;
  readonly title: string;
}

export const TRUST_PAGES: readonly TrustPage[] = [
  { id: 'responsible-gambling', title: 'Responsible gambling' },
  { id: 'privacy', title: 'Privacy' },
  { id: 'cookies', title: 'Cookies' },
];

export function trustPage(id: TrustPageId): TrustPage {
  const page = TRUST_PAGES.find((candidate) => candidate.id === id);
  if (!page) throw new Error(`Unknown PunterGang trust page '${id}'`);
  return page;
}
