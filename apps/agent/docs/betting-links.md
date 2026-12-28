# Betting-link offers and Advertising settings

A betting site (PunterGang) shows partner offers in three offer spaces on every edition.
The offers come from its betting links, and what an empty place shows comes from the site's Advertising settings.
`src/db/bettingLinks.ts`, `src/db/adSlots.ts` and `src/db/advertising.ts` hold the rules.

## Offer spaces

| Placement | Where it shows | Capacity |
| --- | --- | --- |
| `home` | Home offers board | 3 |
| `preview_rail` | Match preview rail | 1 |
| `guide_end` | End of guides | 2 |

`OFFER_PLACEMENTS` and `OFFER_PLACEMENT_CAPACITY` define them.
`apps/peakodds/src/lib/offers.ts` mirrors both, and each side's tests pin the same values.
A space shows its live offers by partner name, then slug, up to its capacity.

## An offer on a betting link

`POST /api/betting-links` and `PUT /api/betting-links/:slug` accept these optional fields beside the link's own:

- `offer_title` - the offer line, 1-90 characters after trimming.
- `promo_code` - trimmed and uppercased, then 1-24 characters of A-Z, 0-9 and hyphens.
- `terms` - the T&Cs line, 1-200 characters after trimming, shown as written.
- `placements` - the offer spaces it appears in, each at most once.
- `ends_on` - the offer's last day, inclusive, as `YYYY-MM-DD`.

A promo code or an offer space needs an offer line and a T&Cs line, and an offer line needs a T&Cs line.
Each of those refusals is a 400 with its own message.

`ends_on` is the last day in the link's edition.
It is stored as `expires_at = ends_on + 1 day`, so the `/go/` redirect keeps the link working through that day, and replies derive `ends_on` back from `expires_at` (null when the link never expires).
A new or changed `ends_on` must not be before today in the link's edition.
`ends_on` is at most `9999-12-30`, so `expires_at` keeps the four-digit year PunterGang's build reads; an offer that never ends leaves `ends_on` null.
A link for every edition (`edition_id` null) is held to the latest of its editions' todays, so its offer never starts out already over somewhere.
An `ends_on` an edit sends unchanged is not checked again, so an offer that has ended can still be edited.

On an edit, a field the request leaves out keeps its stored value and `null` clears it.
The offer checks run on the record as it will be stored, so the admin's edit form, which sends only the partner, destination and edition, never wipes an offer.

## Ad-slot summary

`GET /api/betting-links/ad-slots` replies `{ ad_slots }`: one entry per edition of the site and offer space, with `placement`, `edition_id`, `capacity`, `filled`, `waiting` and `partners`.
A link is live in an edition when it carries the placement, is for that edition or for every edition, and its last day is not before the edition's today.
`filled` is the live links up to the capacity, `waiting` the ones with no room, and `partners` the names showing.

## Advertising settings

`GET /api/advertising` replies `{ advertising: { contact_email, open_spaces } }` for the current site.
A site that has never saved any reads no email and `hide`.

`PUT /api/advertising` takes both fields and replies `{ advertising, rebuild }`:

- `contact_email` - an email address up to 254 characters, or `null`.
- `open_spaces` - `house` (a 'Your brand here' card with the contact email) or `hide` (nothing).

`house` with no contact email is refused.
PunterGang starts on `contact@puntergang.com` and `house`: the boot seed (`seedPlatforms`) adds the row when it creates the platform.
Migration 030 seeded the row with an earlier address where the platform already existed, and migration 038 moves a site still on that seeded address to `contact@puntergang.com`.
Neither overwrites settings a site has saved.

The publishable key may read `site_advertising`, as it reads `affiliate_links`, and may not write to it.
PunterGang's build reads both tables and leaves out offers that ended before the build; the browser hides one that ends later.

Several Australian states restrict advertising gambling inducements, and a promo code tied to a bonus can count as one.
Have each operator's terms checked before running a code on the AU edition.
