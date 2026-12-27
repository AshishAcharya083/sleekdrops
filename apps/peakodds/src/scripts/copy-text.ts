// Wires every Copy control on the page ([peakodds.copy-button]). A control is
// the CopyButton's [data-copy-text] button and its [data-copy-status] live
// status, inside a [data-copy-scope] that also holds the text it copies,
// marked [data-copy-source]. The button starts hidden, so a page without
// scripts shows only the selectable text; wiring a button reveals it.
//
// A click writes the text to the clipboard and shows 'Copied'. When the
// clipboard is missing or refuses, the text is selected instead and the status
// says to copy it by hand. A button marked data-copy-kind="promo" copies an
// offer's promo code and reports promo_copy either way; data-copy-kind="link"
// copies a post's share link and reports post_link_copied either way, with how
// it was copied; data-copy-kind="text" reports nothing.
import { isEditionId } from '../data/editions.ts';
import { EVENTS, trackEvent, type EventQueue } from '../lib/analytics-events.ts';
import { isOfferPlacement } from '../lib/offer-placements.ts';
import { isPostType } from '../lib/post-types.ts';
import { COPY_STATUS_TEXT, createCopyControl, type CopyState, type CopyTimers } from '../lib/copy-state.ts';

type ClipboardWriter = Pick<Clipboard, 'writeText'>;

export interface CopyTextDeps extends Partial<CopyTimers> {
  /** Null where the browser offers no clipboard, such as a page served over plain http. */
  readonly clipboard?: ClipboardWriter | null;
  readonly trackEvent?: EventQueue['track'];
}

interface WiringDeps extends CopyTimers {
  readonly clipboard: ClipboardWriter | null;
  readonly trackEvent: EventQueue['track'];
}

/** Wires every [data-copy-text] button under root. A button missing its scope, source, status or text stays hidden. */
export function wireCopyButtons(root: ParentNode, deps: CopyTextDeps = {}): void {
  const wiring: WiringDeps = {
    clipboard: deps.clipboard === undefined ? (navigator.clipboard ?? null) : deps.clipboard,
    setTimeout: deps.setTimeout ?? ((callback, delayMs) => window.setTimeout(callback, delayMs)),
    clearTimeout: deps.clearTimeout ?? ((handle) => window.clearTimeout(handle)),
    trackEvent: deps.trackEvent ?? trackEvent,
  };
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-copy-text]')) {
    wireCopyButton(button, wiring);
  }
}

function wireCopyButton(button: HTMLButtonElement, deps: WiringDeps): void {
  const scope = button.closest('[data-copy-scope]');
  const source = scope?.querySelector<HTMLElement>('[data-copy-source]');
  const status = scope?.querySelector<HTMLElement>('[data-copy-status]');
  const alreadyWired = button.dataset.copyState !== undefined;
  if (!source || !status || (button.dataset.copyText ?? '') === '' || alreadyWired) return;

  const control = createCopyControl((state) => render(state, button, status), deps);
  const copy = async (): Promise<void> => {
    // Read at the click: a calculator's copy-link points the button at its address as the bet changes.
    const copied = await writeToClipboard(deps.clipboard, button.dataset.copyText ?? '');
    if (!copied) selectContents(source);
    control.settle(copied ? 'copied' : 'fallback');
    trackPromoCopy(button, deps.trackEvent);
    trackPostLinkCopy(button, copied, deps.trackEvent);
  };
  button.addEventListener('click', () => void copy());
  render('idle', button, status);
  button.hidden = false;
}

async function writeToClipboard(clipboard: ClipboardWriter | null, text: string): Promise<boolean> {
  if (!clipboard) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    // Refused (no permission, no focus) or unsupported: the caller selects the text instead.
    return false;
  }
}

function selectContents(element: HTMLElement): void {
  const selection = element.ownerDocument.getSelection();
  if (!selection) return;
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

function render(state: CopyState, button: HTMLElement, status: HTMLElement): void {
  button.dataset.copyState = state;
  status.dataset.copyState = state;
  status.textContent = COPY_STATUS_TEXT[state];
}

function trackPromoCopy(button: HTMLElement, send: WiringDeps['trackEvent']): void {
  const { copyKind, offerSlug, offerPlacement } = button.dataset;
  if (copyKind !== 'promo' || !offerSlug || !isOfferPlacement(offerPlacement)) return;
  send(EVENTS.promoCopy, { slug: offerSlug, placement: offerPlacement });
}

function trackPostLinkCopy(button: HTMLElement, copied: boolean, send: WiringDeps['trackEvent']): void {
  const { copyKind, postSlug, postType, postEdition = '' } = button.dataset;
  if (copyKind !== 'link' || !postSlug || !isPostType(postType) || !isEditionId(postEdition)) return;
  send(EVENTS.postLinkCopied, {
    slug: postSlug,
    post_type: postType,
    edition: postEdition,
    method: copied ? 'clipboard' : 'manual',
  });
}
