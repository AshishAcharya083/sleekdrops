// One way to hear that a reader followed a link, for every click tracker on
// the site ([code.shared-helpers]).

/** The middle mouse button, which opens a link in a new tab through auxclick. */
export const MIDDLE_BUTTON = 1;

/** Calls `report` when `link` is followed: a click, or a middle-click, which a click listener never hears. */
export function onLinkFollowed(link: HTMLElement, report: () => void): void {
  link.addEventListener('click', report);
  link.addEventListener('auxclick', (event) => {
    if (event.button === MIDDLE_BUTTON) report();
  });
}
