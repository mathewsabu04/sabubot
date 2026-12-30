/**
 * The 9:45 AM TA check: is SPY calm, and is QQQ calm? For an iron condor, calm means the 9 and 20
 * EMA on the 5-minute chart are flat and close together, and RSI on the 5-minute and 1-hour charts
 * is near the middle. While `rsiDecides` is false (Mathew's choice for paper trading, 2026-12-30),
 * RSI is only recorded: a reading outside its range is noted but never causes a SKIP. The limits live in config/condor-ta.json.
 */
import { emaSeries, round, rsi } from '../swing/chart-math.mjs';
import { easternClock } from '../swing/robinhood-raw.mjs';
import { OPEN_MINUTE, barsFor, finishedBars } from './ta-bars.mjs';

// An EMA or RSI needs this many bars before it settles down.
const MIN_FIVE_MINUTE = 60;
const MIN_HOURLY = 50;

/** The numbers: finished 5-minute closes, and finished hourly closes ending with the latest price. */
export function calmReadings({ fiveMinute, hourly, price, settings }) {
  const fast = emaSeries(fiveMinute, 9);
  const slow = emaSeries(fiveMinute, 20);
  const end = fiveMinute.length - 1;
  const gap = i => (fast[i] - slow[i]) / price * 100;
  let barsSinceCross = null;
  for (let i = end; i > 19 && barsSinceCross === null; i -= 1) {
    if ((gap(i) > 0) !== (gap(i - 1) > 0)) barsSinceCross = end - i;
  }
  return {
    ema9: round(fast[end]), ema20: round(slow[end]), emaGapPct: round(gap(end), 3),
    emaSlopePct: round((slow[end] - slow[end - settings.emaSlopeBars]) / price * 100, 3),
    spreading: Math.abs(gap(end)) > Math.abs(gap(end - 1)), barsSinceCross,
    rsi5m: round(rsi(fiveMinute), 1), rsi1h: round(rsi([...hourly, price]), 1)
  };
}

/** GO when every reading that decides is inside its limit; otherwise SKIP with each reason. */
export function judgeCalm(readings, settings) {
  const reasons = [];
  const rsiNotes = [];
  const add = (code, text) => reasons.push({ code, text });
  const side = readings.emaGapPct > 0 ? 'up' : 'down';
  if (Math.abs(readings.emaGapPct) > settings.emaMaxGapPct) {
    add('EMA_APART', `The 9 and 20 EMA are ${Math.abs(readings.emaGapPct)}% apart, pointing ${side} (limit ${settings.emaMaxGapPct}%)`);
  }
  if (Math.abs(readings.emaSlopePct) > settings.emaMaxSlopePct) {
    add('EMA_NOT_FLAT', `The 20 EMA moved ${readings.emaSlopePct}% in the last ${settings.emaSlopeBars * 5} minutes (limit ${settings.emaMaxSlopePct}%)`);
  }
  if (readings.barsSinceCross !== null && readings.barsSinceCross < settings.freshCrossBars && readings.spreading) {
    add('FRESH_CROSS', `The 9 EMA crossed ${side} through the 20 EMA ${readings.barsSinceCross * 5} minutes ago and the gap is growing`);
  }
  for (const [key, chart] of [['rsi5m', '5-minute'], ['rsi1h', '1-hour']]) {
    const { min, max } = settings[key];
    if (readings[key] >= min && readings[key] <= max) continue;
    const text = `${chart} RSI is ${readings[key]} (calm is ${min} to ${max})`;
    if (settings.rsiDecides) add(key === 'rsi5m' ? 'RSI_5M' : 'RSI_1H', text);
    else rsiNotes.push(`${text}; recorded only`);
  }
  if (reasons.length) return { decision: 'SKIP', reasons, rsiNotes };
  return { decision: 'GO', reasons: [{ code: 'CALM', text: `EMAs flat and close (${Math.abs(readings.emaGapPct)}% apart), RSI ${readings.rsi5m} on 5-minute and ${readings.rsi1h} on 1-hour` }], rsiNotes };
}

/** One symbol's readings from the saved replies. Throws, saying why, when they are missing or old. */
export function symbolReadings({ files, snapshot, symbol, date, priorSession, settings, now }) {
  const quote = snapshot.quotes.find(item => item.symbol === symbol);
  if (!quote) throw new Error('no price quote saved');
  const at = Date.parse(quote.asOf);
  const age = (now - at) / 60_000;
  if (age > settings.maxQuoteAgeMinutes || age < -1) throw new Error(`the price is from ${quote.asOf}, not from the last ${settings.maxQuoteAgeMinutes} minutes`);
  const five = finishedBars(barsFor(files, symbol, '5minute'), '5minute', at);
  const hourly = finishedBars(barsFor(files, symbol, 'hour'), 'hour', at);
  const todays = five.filter(bar => bar.date === date);
  const expected = Math.floor((easternClock(at).minutes - OPEN_MINUTE) / 5);
  if (expected < 3) throw new Error('the 9:40 candle had not finished when the price was saved; capture again after 9:45');
  if (todays.length !== expected || todays[0].minutes !== OPEN_MINUTE) {
    throw new Error(`${todays.length} finished 5-minute candles from today, ${expected} expected`);
  }
  const before = five.filter(bar => bar.date < date);
  if (before.at(-1)?.date !== priorSession) throw new Error(`the 5-minute bars before today end on ${before.at(-1)?.date ?? 'no day'}, not ${priorSession}`);
  if (hourly.findLast(bar => bar.date < date)?.date !== priorSession) throw new Error(`the hourly bars before today don't reach ${priorSession}`);
  if (five.length < MIN_FIVE_MINUTE) throw new Error(`only ${five.length} 5-minute bars, ${MIN_FIVE_MINUTE} needed`);
  if (hourly.length < MIN_HOURLY) throw new Error(`only ${hourly.length} hourly bars, ${MIN_HOURLY} needed`);
  return { price: round(quote.last), priceAsOf: quote.asOf,
    ...calmReadings({ fiveMinute: five.map(bar => bar.close), hourly: hourly.map(bar => bar.close), price: quote.last, settings }) };
}

/**
 * The whole calm.json. `checked` is true once a symbol got a real reading, and that answer stands
 * for the day; a symbol that failed on data can be tried again until the window ends.
 */
export function calmResult({ files, snapshot, captureId, symbols, date, priorSession, settings, levels, previous = null, now }) {
  const one = symbol => {
    if (previous?.symbols?.[symbol]?.checked) return previous.symbols[symbol];
    const level = levels.symbols[symbol];
    if (level.decision !== 'GO') {
      // No line on a good chart is a real answer. Missing data can still be fixed and tried again.
      return { decision: 'SKIP', checked: level.reasons[0].code === 'NO_LINE', reasons: [{ code: 'NO_LEVELS', text: `No support and resistance to use: ${level.reasons[0].text}` }] };
    }
    try {
      const readings = symbolReadings({ files, snapshot, symbol, date, priorSession, settings, now });
      return { ...judgeCalm(readings, settings), checked: true, rawCapture: captureId, readings };
    } catch (error) {
      return { decision: 'SKIP', checked: false, reasons: [{ code: 'DATA_MISSING', text: `${symbol}: ${error.message}` }] };
    }
  };
  return { schemaVersion: 1, check: 'calm', date, createdAt: new Date(now).toISOString(), settings,
    symbols: Object.fromEntries(symbols.map(symbol => [symbol, one(symbol)])) };
}
