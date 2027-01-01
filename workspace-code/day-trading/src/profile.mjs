/**
 * FitToFlourish's anchored volume profile: how much volume traded at each price since the last major
 * swing. It is only recorded with each paper trade, to see whether it would have helped. Nothing
 * here decides a trade, and Claude isn't shown it. He picks the swing by eye; the numbers are ours.
 */
import { volumeRows } from './indicators.mjs';
import { roomProblem } from './setups.mjs';

const SWING_DAYS = 2; // a major swing is followed by a move of at least 2 normal days the other way
const BUSY = 0.5; // a busy price has at least half the volume of the busiest one
const THIN = 0.25; // a thin stretch averages less than a quarter of it

/** The last high or low that price then moved at least `size` away from, as { t, price, side }, or null. */
export function lastSwing(bars, size) {
  if (!bars.length) return null;
  let [high, low] = [bars[0], bars[0]];
  let rising = null; // unknown until the first big move
  let swing = null;
  for (const bar of bars) {
    if (bar.h >= high.h) high = bar;
    if (bar.l <= low.l) low = bar;
    if (rising !== false && high.h - bar.l >= size && high !== bar) {
      swing = { t: high.t, price: high.h, side: 'high' };
      [rising, low] = [false, bar];
      high = bar;
    } else if (rising !== true && bar.h - low.l >= size && low !== bar) {
      swing = { t: low.t, price: low.l, side: 'low' };
      [rising, high] = [true, bar];
      low = bar;
    }
  }
  return swing;
}

/**
 * What the profile says about one trade, or null without a swing or volume. `twoHour` finds the
 * swing, `bars` are finer and carry the volume, and `dayMove` is the 14-day ATR.
 */
export function readProfile({ twoHour, bars, dayMove, direction, price, stopAt, minRewardToRisk }) {
  const swing = lastSwing(twoHour, dayMove * SWING_DAYS);
  if (!swing) return null;
  const rows = volumeRows(bars.filter(bar => bar.t >= swing.t && typeof bar.v === 'number'));
  const most = Math.max(0, ...rows.map(row => row.volume));
  if (!most) return null;
  const up = direction === 'up';
  const ahead = other => (up ? other > price : other < price);
  const volumeAt = i => rows[i]?.volume ?? 0;
  const busy = rows.filter((row, i) => row.volume >= most * BUSY && row.volume >= volumeAt(i - 1) && row.volume > volumeAt(i + 1))
    .map(row => row.price);
  const busiest = rows.find(row => row.volume === most).price;
  const next = busy.filter(ahead);
  const nextBusy = next.length ? (up ? Math.min(...next) : Math.max(...next)) : null;
  const between = nextBusy === null ? [] : rows.filter(row => ahead(row.price) && (up ? row.price < nextBusy : row.price > nextBusy));
  const average = between.reduce((sum, row) => sum + row.volume, 0) / between.length;
  const cents = value => (value === null ? null : Number(value.toFixed(2)));
  return {
    from: swing.t, side: swing.side, swing: cents(swing.price), busiest: cents(busiest), nextBusy: cents(nextBusy),
    rightSide: up ? price > busiest : price < busiest,
    thinAhead: between.length > 0 && average < most * THIN,
    tooClose: nextBusy !== null && roomProblem({ direction, price, stopAt, target: nextBusy, minRewardToRisk }) !== null
  };
}
