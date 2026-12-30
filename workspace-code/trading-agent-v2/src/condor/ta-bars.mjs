/**
 * Reads price bars for the condor TA checks out of raw Robinhood replies (get_equity_historicals
 * with interval day, hour, or 5minute, regular hours only). Nothing is guessed: an unknown
 * interval or a missing price stops the read with an error that names the file.
 */
import { easternClock, records } from '../swing/robinhood-raw.mjs';

export const OPEN_MINUTE = 570;
export const BAR_MINUTES = Object.freeze({ '5minute': 5, hour: 60 });

function price(value, label, file) {
  const parsed = value === undefined || value === null || value === '' ? NaN : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${file}: ${label} is missing or not a price`);
  return parsed;
}

/** Bars of one symbol and interval, oldest first, duplicates merged. */
export function barsFor(files, symbol, interval) {
  const bars = new Map();
  for (const { name, data } of files.filter(file => file.tool === 'get_equity_historicals')) {
    for (const item of records(data)) {
      if (String(item?.symbol ?? '').toUpperCase() !== symbol) continue;
      if (!['day', 'hour', '5minute'].includes(item.interval)) {
        throw new Error(`${name}: ${symbol} bars have interval ${item.interval ?? 'missing'}; save day, hour, or 5minute bars only`);
      }
      if (item.interval !== interval) continue;
      if (interval !== 'day' && item.bounds && item.bounds !== 'regular') {
        throw new Error(`${name}: ${symbol} ${interval} bars are bounds ${item.bounds}; save them with bounds regular`);
      }
      const list = item.bars ?? item.historicals ?? item.data_points;
      if (!Array.isArray(list)) throw new Error(`${name}: ${symbol} has no bars list`);
      for (const bar of list) {
        if (bar.interpolated === true) continue; // Robinhood filled this one in; no trade made it
        const start = Date.parse(bar.begins_at ?? '');
        if (!Number.isFinite(start)) throw new Error(`${name}: a ${symbol} bar has no begins_at time`);
        const label = part => `${symbol} ${bar.begins_at} ${part}`;
        const clock = easternClock(start);
        bars.set(start, {
          start, date: interval === 'day' ? String(bar.begins_at).slice(0, 10) : clock.date, minutes: clock.minutes,
          high: price(bar.high_price ?? bar.high, label('high_price'), name),
          low: price(bar.low_price ?? bar.low, label('low_price'), name),
          close: price(bar.close_price ?? bar.close, label('close_price'), name),
          volume: Number.isFinite(Number(bar.volume ?? NaN)) ? Number(bar.volume) : null
        });
      }
    }
  }
  return [...bars.values()].sort((a, b) => a.start - b.start);
}

/** Bars that had finished at this moment. The one still forming is left out. */
export const finishedBars = (bars, interval, at) => bars.filter(bar => bar.start + BAR_MINUTES[interval] * 60_000 <= at);

/** Two-hour bars from hourly ones: each day's hourly bars paired in order from the open. */
export function twoHourBars(hourly) {
  const out = [];
  let index = 0;
  for (const [i, bar] of hourly.entries()) {
    index = hourly[i - 1]?.date === bar.date ? index + 1 : 0;
    if (index % 2 === 0) out.push({ ...bar });
    else {
      const block = out.at(-1);
      Object.assign(block, { close: bar.close, high: Math.max(block.high, bar.high), low: Math.min(block.low, bar.low) });
    }
  }
  return out;
}
