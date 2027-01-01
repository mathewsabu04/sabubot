/** Keeps score of how much of the trading day the agent really saw live prices. */
import { MINUTE, OPEN_MINUTE, clockText, closeMinute, easternClock, isSession } from './clock.mjs';

export const GAP = 90_000; // shorter breaks are normal: slow replies, a restart

export const newWatch = date => ({ date, seenAt: null, gaps: [] });

/** The day's opening and closing moments. `now` is any moment on that Eastern date. */
function hours(now) {
  const { date, minutes } = easternClock(now);
  const midnight = Math.floor(now / MINUTE) * MINUTE - minutes * MINUTE;
  return { opened: midnight + OPEN_MINUTE * MINUTE, closes: midnight + closeMinute(date) * MINUTE };
}

/** Records that SPY and every stock with an open trade had a fresh price at `now`, while the market is open. */
export function sawPrices(watch, now) {
  const since = watch.seenAt ?? hours(now).opened;
  if (now - since > GAP) watch.gaps.push([since, now]);
  watch.seenAt = now;
}

/** One line for the recap, or null when there is nothing to judge yet. */
export function watchText(watch, date, now) {
  if (!isSession(date)) return null;
  const { opened, closes } = hours(Date.parse(`${date}T17:00:00Z`));
  const end = Math.min(now, closes);
  if (end <= opened) return null;
  const gaps = [...(watch?.gaps ?? [])];
  const last = watch?.seenAt ?? opened;
  if (end - last > GAP) gaps.push([last, end]);
  if (!gaps.length) return 'Watched the whole time: no break in live prices longer than 90 seconds.';
  const length = ([from, to]) => Math.max(1, Math.round((to - from) / MINUTE));
  const missed = gaps.reduce((sum, gap) => sum + length(gap), 0);
  return `NOT WATCHED for ${missed} of ${Math.round((end - opened) / MINUTE)} minutes: `
    + `${gaps.map(gap => `${clockText(gap[0])} to ${clockText(gap[1])}`).join(', ')}. Stops and targets could have been missed then.`;
}
