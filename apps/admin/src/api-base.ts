/**
 * Where the panel sends its API calls. The one admin portal is the panel the
 * agent serves itself, so every call goes to the origin that served the page;
 * only a local Vite build given VITE_API_BASE talks to an agent elsewhere.
 * There is no runtime override.
 *
 * Pure and dependency-free, so it is unit-tested in isolation the way
 * platform.ts is: api.ts hands it the build's value, and main.tsx hands it
 * localStorage on boot.
 */

/** Where the panel's retired "API base" header field kept its override. */
export const RETIRED_API_BASE_KEY = 'sleekdrops_api_base';

/** What every request path is appended to: the build's VITE_API_BASE without a trailing slash, else '' (this origin). */
export function apiBase(built: string | undefined): string {
  return (built ?? '').trim().replace(/\/+$/, '');
}

/**
 * Drop the API base an older panel saved. Nothing reads it any more, and it is
 * the address of whatever agent that panel was pointed at.
 */
export function forgetRetiredApiBase(storage: Pick<Storage, 'removeItem'>): void {
  try {
    storage.removeItem(RETIRED_API_BASE_KEY);
  } catch {
    // Storage unavailable (private mode, blocked): nothing is stored to drop.
  }
}
