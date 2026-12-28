// When a post may go out on one channel.
//
// A site posts inside its posting hours, read on the clocks of its own time
// zone (so a daylight-saving change moves the opening with the clocks, not
// with UTC), no sooner than its minimum gap after the channel's latest post,
// and on a local day the channel still has room on under its daily limit. A
// post that cannot go now is given the first slot that satisfies all three;
// the schedule never fails a post.
//
// Pure: the caller says which posts already hold the channel's time, and the
// clock comes in through deps.
import { hourStartsAt, nextCalendarDay, todayIn } from '../content/contract.js';
import { MINUTE_MS } from '../lib/timeUnits.js';
import type { SocialPosting } from './socialPosting.js';

export type PostingWindow = Pick<
  SocialPosting,
  'time_zone' | 'start_hour' | 'end_hour' | 'daily_limit' | 'min_gap_minutes'
>;

export interface ScheduleDeps {
  now?: () => Date;
}

/**
 * How many local days ahead the search looks. Far more than any queue needs:
 * a channel with a daily limit of one has a free day within as many days as it
 * has posts waiting.
 */
const MAX_DAYS_AHEAD = 400;

/**
 * The earliest moment on or after now that a post may go out on a channel
 * whose posts, posted or scheduled, are at `taken`.
 */
export function nextPostingSlot(window: PostingWindow, taken: readonly Date[], deps: ScheduleDeps = {}): Date {
  const now = (deps.now ?? (() => new Date()))().getTime();
  const zone = window.time_zone;
  const latest = Math.max(...taken.map((at) => at.getTime()));
  const earliest = taken.length === 0 ? now : Math.max(now, latest + window.min_gap_minutes * MINUTE_MS);
  const takenDays = taken.map((at) => todayIn(zone, at));

  let day = todayIn(zone, new Date(earliest));
  for (let n = 0; n < MAX_DAYS_AHEAD; n++) {
    const closes = hourStartsAt(day, window.end_hour, zone).getTime();
    const postsThatDay = takenDays.filter((takenDay) => takenDay === day).length;
    if (earliest < closes && postsThatDay < window.daily_limit) {
      return new Date(Math.max(earliest, hourStartsAt(day, window.start_hour, zone).getTime()));
    }
    day = nextCalendarDay(day);
  }
  throw new Error(`no posting slot within ${MAX_DAYS_AHEAD} days of ${new Date(earliest).toISOString()}`);
}
