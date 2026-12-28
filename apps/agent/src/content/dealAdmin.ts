// What the admin Deals tab may do: list a platform's deals, take one down, and
// read or change its automatic deals switch and daily target. The deals
// themselves are read and written only through db/deals.ts; this module holds
// the refusal for a platform without deals and the shape of each request.
import { z } from 'zod';
import { DEALS_SETTING, dealsDailyTargetSchema, dealsSettings, type DealsSettings } from '../db/deals.js';
import { mergeSetting } from '../db/pool.js';
import { offersDeals, type Platform } from '../platform/types.js';

export const DEALS_UNAVAILABLE_ERROR = 'this site does not offer deals';
export const DEALS_SETTINGS_EMPTY_ERROR = 'give enabled, daily_target or both';

/** An operator-correctable refusal of a deal request, with the status it answers with. */
export class DealAdminError extends Error {
  readonly status: 409;

  constructor(message: string) {
    super(message);
    this.name = 'DealAdminError';
    this.status = 409;
  }
}

/** Refuse every deal request for a platform that does not offer deals. */
export function requireDeals(platform: Pick<Platform, 'monetisation'>): void {
  if (!offersDeals(platform.monetisation)) throw new DealAdminError(DEALS_UNAVAILABLE_ERROR);
}

/** The most deals one list reply carries. Mirrors apps/admin/src/deals.ts (DEALS_LIST_LIMIT). */
export const MAX_DEALS_LIST_LIMIT = 200;

/** GET /api/deals?limit= */
export const dealsListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_DEALS_LIST_LIMIT).default(50),
});

/** PUT /api/deals/settings: either field, or both, and nothing else. */
export const dealsSettingsUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    daily_target: dealsDailyTargetSchema.optional(),
  })
  .strict()
  .refine((update) => update.enabled !== undefined || update.daily_target !== undefined, {
    message: DEALS_SETTINGS_EMPTY_ERROR,
  });

export type DealsSettingsUpdate = z.infer<typeof dealsSettingsUpdateSchema>;

/** The deals settings as the admin API replies them. */
export interface DealsSettingsReply {
  enabled: boolean;
  daily_target: number;
}

export function dealsSettingsReply(settings: DealsSettings): DealsSettingsReply {
  return { enabled: settings.enabled, daily_target: settings.dailyTarget };
}

/** Write the fields the update names, leaving the other as stored, and return the settings now in force. */
export async function saveDealsSettings(
  platform: Pick<Platform, 'id' | 'monetisation'>,
  update: DealsSettingsUpdate,
): Promise<DealsSettings> {
  requireDeals(platform);
  const set: Record<string, unknown> = {};
  if (update.enabled !== undefined) set.enabled = update.enabled;
  if (update.daily_target !== undefined) set.daily_target = update.daily_target;
  await mergeSetting(platform.id, DEALS_SETTING, set, []);
  return dealsSettings(platform);
}
