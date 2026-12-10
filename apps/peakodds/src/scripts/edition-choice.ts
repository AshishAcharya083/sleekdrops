// Remembers the edition a reader picks from the header switcher or the footer
// link, on any element carrying data-edition-choice="<edition id>", and
// reports the pick if they have accepted analytics.
import { isEditionId } from '../data/editions.ts';
import { EVENTS, trackEvent } from '../lib/analytics-events.ts';
import { editionChoiceCookie } from '../lib/edition-choice.ts';

for (const link of document.querySelectorAll<HTMLElement>('[data-edition-choice]')) {
  link.addEventListener('click', () => {
    const editionId = link.dataset.editionChoice ?? '';
    if (!isEditionId(editionId)) return;
    document.cookie = editionChoiceCookie(editionId);
    trackEvent(EVENTS.editionChosen, { edition: editionId });
  });
}
