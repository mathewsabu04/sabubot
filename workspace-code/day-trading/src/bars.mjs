/**
 * Price bars. A bar is { t, o, h, l, c, v } where t is its start in epoch milliseconds and v is its
 * volume, or null when that isn't known yet.
 *
 * Robinhood's finished bars can arrive many minutes late, so today's 1-minute bars are built here
 * from live quotes and replaced by Robinhood's own bars once those show up. Only Robinhood's have volume.
 */
import { MINUTE, OPEN_MINUTE, closeMinute, easternClock, isSession } from './clock.mjs';

const floorMinute = ms => Math.floor(ms / MINUTE) * MINUTE;

/** Joins finer bars into N-minute bars counted from the 9:30 open, as TradingView does. */
export function aggregate(bars, minutes) {
  const out = [];
  let key = null;
  for (const bar of bars) {
    const clock = easternClock(bar.t);
    const bucket = Math.floor((clock.minutes - OPEN_MINUTE) / minutes);
    const next = `${clock.date}#${bucket}`;
    if (next !== key) {
      key = next;
      out.push({ t: bar.t - ((clock.minutes - OPEN_MINUTE) - bucket * minutes) * MINUTE, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v ?? null });
    } else {
      const last = out.at(-1);
      last.h = Math.max(last.h, bar.h);
      last.l = Math.min(last.l, bar.l);
      last.c = bar.c;
      last.v = last.v === null || (bar.v ?? null) === null ? null : last.v + bar.v;
    }
  }
  return out;
}

/** When an N-minute bar that starts at t ends; the day's last bar is cut short by the close. */
export function endOf(t, minutes) {
  const { date, minutes: start } = easternClock(t);
  return t + Math.min(minutes, closeMinute(date) - start) * MINUTE;
}

export const finished = (bars, minutes, now) => bars.filter(bar => endOf(bar.t, minutes) <= now);

/** Today's 1-minute bars for one symbol. */
export class MinuteBars {
  #official = new Map();
  #live = new Map();

  addQuote(price, at) {
    const t = floorMinute(at);
    const bar = this.#live.get(t);
    if (!bar) this.#live.set(t, { t, o: price, h: price, l: price, c: price, v: null });
    else {
      bar.h = Math.max(bar.h, price);
      bar.l = Math.min(bar.l, price);
      bar.c = price;
    }
  }

  addOfficial(bars) {
    for (const bar of bars) this.#official.set(bar.t, bar);
  }

  /** The start of the newest bar Robinhood itself has sent, or null. */
  get newestOfficial() {
    return this.#official.size ? Math.max(...this.#official.keys()) : null;
  }

  /** Finished 1-minute bars of `date`, oldest first. */
  closed(date, now) {
    return this.soFar(date, now).filter(bar => bar.t + MINUTE <= now);
  }

  /** The same, plus the minute still being built. */
  soFar(date, now) {
    const all = new Map([...this.#live, ...this.#official]);
    return [...all.values()]
      .filter(bar => {
        const clock = easternClock(bar.t);
        return clock.date === date && clock.minutes >= OPEN_MINUTE && clock.minutes < closeMinute(date) && bar.t <= now;
      })
      .sort((a, b) => a.t - b.t);
  }

  /** How many finished minutes since the open have no bar. Any hole makes the averages wrong. */
  missing(date, now) {
    const { date: today, minutes } = easternClock(now);
    if (today !== date || !isSession(date)) return 0;
    const expected = Math.max(0, Math.min(minutes, closeMinute(date)) - OPEN_MINUTE);
    return expected - this.closed(date, now).length;
  }
}
