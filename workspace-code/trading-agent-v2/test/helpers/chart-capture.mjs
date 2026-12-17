import { join } from 'node:path';
import { writeJsonAtomic } from '../../src/storage/json-files.mjs';

const DAY = 86_400_000;

/** `count` weekday dates (YYYY-MM-DD) ending the day before `today`, oldest first. */
export function weekdaysBefore(today, count) {
  const out = [];
  for (let time = Date.parse(`${today}T00:00:00Z`) - DAY; out.length < count; time -= DAY) {
    if (![0, 6].includes(new Date(time).getUTCDay())) out.unshift(new Date(time).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Writes a raw Robinhood chart capture the way TA Agent saves one: daily bars with the given
 * closes ending the day before `today`, optional hourly bars, and a quote whose regular-session
 * last trade is `price` at `asOf` (with a later after-hours trade that the chart must ignore).
 */
export async function writeChartCapture(root, { captureId, ticker, today, closes, price, asOf, hourly = [], volume = () => 1_000_000 }) {
  const folder = join(root, 'outputs/robinhood-raw', captureId);
  const bars = weekdaysBefore(today, closes.length).map((date, i) => ({
    begins_at: `${date}T00:00:00Z`, open_price: String(closes[i]), close_price: String(closes[i]),
    high_price: String(closes[i] + 1), low_price: String(closes[i] - 1), volume: volume(i), session: 'reg'
  }));
  await writeJsonAtomic(join(folder, 'get_equity_historicals-1.json'),
    { data: { results: [{ symbol: ticker, interval: 'day', bounds: 'regular', bars }] } });
  if (hourly.length) {
    await writeJsonAtomic(join(folder, 'get_equity_historicals-2.json'), { data: { results: [{ symbol: ticker, interval: 'hour', bounds: 'regular',
      bars: hourly.map(bar => ({ begins_at: bar.time, close_price: String(bar.close), high_price: String(bar.close + 0.5),
        low_price: String(bar.close - 0.5), volume: bar.volume, session: 'reg' })) }] } });
  }
  await writeJsonAtomic(join(folder, 'get_equity_quotes.json'), { data: { results: [{ symbol: ticker, quote: {
    symbol: ticker, last_trade_price: String(price), venue_last_trade_time: asOf,
    last_non_reg_trade_price: String(price + 5), venue_last_non_reg_trade_time: new Date(Date.parse(asOf) + 3_600_000).toISOString()
  } }] } });
  return captureId;
}
