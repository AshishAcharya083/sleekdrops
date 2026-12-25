/**
 * What the Published tab says after it changes a live post: what changed, for
 * which slug, and whether the site rebuild that takes it live was dispatched.
 * A change the rebuild did not pick up is a warning, not a success.
 *
 * Pure on purpose: it is unit-tested in isolation (see published.test.ts).
 */
import type { PublishedDeleteReply, RebuildResult } from './api';
import type { NoticeTone } from './components';

/** A notice in three parts, so the page can set the slug in mono between them. */
export interface PublishedNotice {
  readonly tone: NoticeTone;
  readonly lead: string;
  readonly slug: string;
  readonly outcome: string;
}

/** The hero changes the drawer makes. */
export const HERO_CHANGES = ['attached', 'alt_saved', 'removed'] as const;

export type HeroChange = (typeof HERO_CHANGES)[number];

const HERO_CHANGE_LEAD: Record<HeroChange, string> = {
  attached: 'New hero image saved for ',
  alt_saved: 'Alt text saved for ',
  removed: 'Hero image removed for ',
};

const toneOf = (reply: RebuildResult): NoticeTone => (reply.dispatched ? 'ok' : 'warn');

const dispatchError = (reply: RebuildResult): string => reply.dispatchError ?? 'unknown';

export function deletedNotice(slug: string, reply: PublishedDeleteReply): PublishedNotice {
  const orphans = reply.removedLinks.length > 0 ? ` (+ ${reply.removedLinks.length} orphaned link(s))` : '';
  const rebuild = reply.dispatched
    ? ' - site rebuild dispatched.'
    : ` - rebuild NOT dispatched: ${dispatchError(reply)}`;
  return { tone: toneOf(reply), lead: 'Deleted ', slug, outcome: orphans + rebuild };
}

export function heroNotice(change: HeroChange, slug: string, reply: RebuildResult): PublishedNotice {
  const outcome = reply.dispatched
    ? ' - site rebuild dispatched (~90s to live).'
    : ` - saved in Supabase, but the rebuild was NOT dispatched: ${dispatchError(reply)}`;
  return { tone: toneOf(reply), lead: HERO_CHANGE_LEAD[change], slug, outcome };
}
