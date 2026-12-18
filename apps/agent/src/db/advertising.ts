// Each site's Advertising settings: the address advertisers write to, and
// whether an offer space with no offer shows a 'Your brand here' card (house)
// or nothing (hide). One site_advertising row per platform; a site with no row
// reads as DEFAULT_ADVERTISING. The site's build reads its own row.
import { z } from 'zod';
import { describeIssue } from '../lib/inputIssue.js';
import { q } from './pool.js';

// Mirrors apps/peakodds/src/lib/offers.ts (OPEN_SPACES_MODES / NO_ADVERTISING /
// ADVERTISING_COLUMNS): the site's build reads the same row with the same
// default. Both sides' tests pin the same literals.
/** What an open offer space shows. */
export const OPEN_SPACES_MODES = ['house', 'hide'] as const;

export type OpenSpacesMode = (typeof OPEN_SPACES_MODES)[number];

export function isOpenSpacesMode(value: unknown): value is OpenSpacesMode {
  return typeof value === 'string' && (OPEN_SPACES_MODES as readonly string[]).includes(value);
}

/** The columns an advertising reply carries. */
export const ADVERTISING_COLUMNS = 'contact_email, open_spaces';

export interface Advertising {
  contact_email: string | null;
  open_spaces: OpenSpacesMode;
}

/** A site that has never saved its settings: no address, and open spaces hidden. */
export const DEFAULT_ADVERTISING: Readonly<Advertising> = { contact_email: null, open_spaces: 'hide' };

export const ADVERTISING_HOUSE_NEEDS_EMAIL_ERROR = "showing 'Your brand here' needs a contact email";

/** An Advertising settings request the operator can correct, with the status it answers. */
export class AdvertisingError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = 'AdvertisingError';
  }
}

const advertisingSchema = z
  .object({
    contact_email: z.string().trim().email().max(254).nullable(),
    open_spaces: z.enum(OPEN_SPACES_MODES),
  })
  .strict()
  .refine((settings) => settings.open_spaces !== 'house' || settings.contact_email !== null, {
    message: ADVERTISING_HOUSE_NEEDS_EMAIL_ERROR,
    path: ['contact_email'],
  });

/** A PUT body: both settings, checked together. */
export function parseAdvertisingUpdate(body: unknown): Advertising {
  const result = advertisingSchema.safeParse(body);
  if (!result.success) throw new AdvertisingError(describeIssue('', result.error.issues[0]));
  return result.data;
}

/** The site's settings, or the default when it has never saved any. */
export async function getAdvertising(platformId: string): Promise<Advertising> {
  const [row] = await q<Advertising>(`SELECT ${ADVERTISING_COLUMNS} FROM site_advertising WHERE platform_id = $1`, [
    platformId,
  ]);
  return row ?? { ...DEFAULT_ADVERTISING };
}

/** Save the site's settings over whatever it had. */
export async function saveAdvertising(platformId: string, settings: Advertising): Promise<Advertising> {
  const [row] = await q<Advertising>(
    `INSERT INTO site_advertising (platform_id, contact_email, open_spaces)
     VALUES ($1, $2, $3)
     ON CONFLICT (platform_id) DO UPDATE
       SET contact_email = EXCLUDED.contact_email, open_spaces = EXCLUDED.open_spaces
     RETURNING ${ADVERTISING_COLUMNS}`,
    [platformId, settings.contact_email, settings.open_spaces],
  );
  return row;
}
