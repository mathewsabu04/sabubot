/**
 * The 9:00 AM TA check: yesterday's high and low, support and resistance from the daily and 2-hour
 * charts, the overnight move, and the move options are pricing in for today.
 */
import { round } from '../swing/chart-math.mjs';
import { easternDate } from '../swing/robinhood-raw.mjs';
import { barsFor, twoHourBars } from './ta-bars.mjs';

/** Turning points: a bar whose low (high) is beyond the `side` bars on each side of it. */
export function turningPoints(bars, side) {
  const lows = [];
  const highs = [];
  for (let i = side; i < bars.length - side; i += 1) {
    const around = [...bars.slice(i - side, i), ...bars.slice(i + 1, i + side + 1)];
    if (around.every(bar => bars[i].low < bar.low)) lows.push(bars[i].low);
    if (around.every(bar => bars[i].high > bar.high)) highs.push(bars[i].high);
  }
  return { lows, highs };
}

/** The nearest lows below and highs above a price, nearest first. */
export function around(points, price, count) {
  const nearest = (values, compare) => [...new Set(values.map(value => round(value)))].sort(compare).slice(0, count);
  return {
    support: nearest(points.lows.filter(value => value < price), (a, b) => b - a),
    resistance: nearest(points.highs.filter(value => value > price), (a, b) => a - b)
  };
}

/**
 * What today's options say about the size of today's move: the cost of buying both the call and
 * the put at the strike nearest the price. Before the open these are the last session's quotes.
 */
export function pricedInMove({ options, symbol, date, price }) {
  const today = options.filter(option => option.underlying === symbol && option.expiration === date && option.bid > 0 && option.ask >= option.bid);
  const pairs = today.filter(option => option.type === 'call')
    .map(call => ({ call, put: today.find(option => option.type === 'put' && option.strike === call.strike) }))
    .filter(pair => pair.put)
    .sort((a, b) => Math.abs(a.call.strike - price) - Math.abs(b.call.strike - price));
  const pair = pairs[0];
  if (!pair || Math.abs(pair.call.strike / price - 1) > 0.005) return null;
  const mid = option => (option.bid + option.ask) / 2;
  const move = mid(pair.call) + mid(pair.put);
  return { points: round(move), pct: round(move / price * 100), strike: pair.call.strike,
    asOf: [pair.call.asOf, pair.put.asOf].sort((a, b) => Date.parse(a) - Date.parse(b))[0] };
}

/** One symbol's levels. Throws, saying why, when the replies can't support them. */
export function symbolLevels({ files, snapshot, symbol, date, priorSession, settings }) {
  const daily = barsFor(files, symbol, 'day').filter(bar => bar.date < date);
  const hourly = barsFor(files, symbol, 'hour').filter(bar => bar.date < date);
  const last = daily.at(-1);
  if (last?.date !== priorSession) throw new Error(`the daily bars end on ${last?.date ?? 'no day'}, not ${priorSession}`);
  if (daily.length < settings.dailySessions) throw new Error(`only ${daily.length} daily bars, ${settings.dailySessions} needed; save daily bars from an earlier start_time`);
  if (hourly.at(-1)?.date !== priorSession) throw new Error(`the hourly bars end on ${hourly.at(-1)?.date ?? 'no day'}, not ${priorSession}`);
  const twoHour = twoHourBars(hourly);
  if (twoHour.length < settings.twoHourBars) throw new Error(`only ${twoHour.length} two-hour bars, ${settings.twoHourBars} needed; save hourly bars from an earlier start_time`);

  const quote = snapshot.quotes.find(item => item.symbol === symbol);
  if (!quote) throw new Error('no price quote saved');
  const fromToday = easternDate(Date.parse(quote.asOf)) === date;
  const price = fromToday ? quote.last : last.close;
  const lines = {
    previousDay: { date: last.date, high: round(last.high), low: round(last.low), close: round(last.close) },
    daily: around(turningPoints(daily.slice(-settings.dailySessions), settings.pivotBars), price, settings.linesPerSide),
    twoHour: around(turningPoints(twoHour.slice(-settings.twoHourBars), settings.pivotBars), price, settings.linesPerSide)
  };
  const support = Math.max(...[lines.previousDay.low, lines.daily.support[0], lines.twoHour.support[0]].filter(value => value < price));
  const resistance = Math.min(...[lines.previousDay.high, lines.daily.resistance[0], lines.twoHour.resistance[0]].filter(value => value > price));
  const known = value => Number.isFinite(value) ? value : null;
  const notes = [];
  if (!fromToday) notes.push(`No price from today yet, so the lines are measured from the ${last.date} close.`);
  if (known(support) === null) notes.push('The price is below every line, so there is no support.');
  if (known(resistance) === null) notes.push('The price is above every line, so there is no resistance.');
  const pricedIn = pricedInMove({ options: snapshot.options, symbol, date, price });
  if (!pricedIn) notes.push("No usable pair of today's options near the price, so the priced-in move is unknown.");
  return {
    support: known(support), resistance: known(resistance), price: round(price), priceAsOf: fromToday ? quote.asOf : null,
    ...lines,
    overnightMove: fromToday ? { points: round(price - last.close), pct: round((price / last.close - 1) * 100) } : null,
    pricedInMove: pricedIn, notes
  };
}

/** The whole levels.json. A symbol whose data is missing or old is SKIP, never a guess. */
export function levelsResult({ files, snapshot, captureId, symbols, date, priorSession, settings, now }) {
  const one = symbol => {
    try {
      const levels = symbolLevels({ files, snapshot, symbol, date, priorSession, settings });
      const missing = [levels.support === null && 'support', levels.resistance === null && 'resistance'].filter(Boolean);
      return missing.length
        ? { decision: 'SKIP', reasons: [{ code: 'NO_LINE', text: `No ${missing.join(' or ')} line on the chart for ${symbol}` }], ...levels }
        : { decision: 'GO', reasons: [{ code: 'LEVELS_FOUND', text: `Support ${levels.support}, resistance ${levels.resistance}` }], ...levels };
    } catch (error) {
      return { decision: 'SKIP', reasons: [{ code: 'DATA_MISSING', text: `${symbol}: ${error.message}` }], support: null, resistance: null };
    }
  };
  return { schemaVersion: 1, check: 'levels', date, createdAt: new Date(now).toISOString(), rawCapture: captureId, settings,
    symbols: Object.fromEntries(symbols.map(symbol => [symbol, one(symbol)])) };
}
