/**
 * Tab order inside an open Drawer or ConfirmDialog. The overlay keeps Tab and
 * Shift+Tab among its own controls; this module holds the wrap-around rule so
 * it can be tested without a browser.
 */

/** Elements that can take keyboard focus; the caller drops hidden and disabled ones. */
export const FOCUSABLE =
  'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/**
 * The index Tab (or Shift+Tab when `shift`) moves to among `count` focusable
 * elements, from `current` (-1 when focus is on none of them). Wraps at both
 * ends; -1 when there is nothing to focus.
 */
export function nextFocusIndex(count: number, current: number, shift: boolean): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return shift ? count - 1 : 0;
  if (shift) return current === 0 ? count - 1 : current - 1;
  return current === count - 1 ? 0 : current + 1;
}
