/**
 * The iron condor answer, an early look at 9:45 AM and the real one at 10:00 AM: is SPY calm, and is QQQ calm? Calm means the 9 and 20 EMA on the
 * 5-minute chart are flat and close together, and the price has stayed near VWAP since the open. While `rsiDecides` is false (Mathew's choice for paper trading, 2026-12-30),
 * RSI is only recorded: a reading outside its range is noted but never causes a SKIP. The limits live in config/condor-ta.json.
 */
import { emaSeries, round, rsi } from '../swing/chart-math.mjs';
import { easternClock } from '../swing/robinhood-raw.mjs';
import { OPEN_MINUTE, barsFor, finishedBars } from './ta-bars.mjs';
import { pricedInMove } from './ta-levels.mjs';

const minuteOf = text => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

// An EMA or RSI needs this many bars before it settles down.
const MIN_FIVE_MINUTE = 60;
const MIN_HOURLY = 50;

/**
 * VWAP from today's finished 5-minute bars, and the furthest any of their closes sat from the VWAP
 * at that moment, as a percent.
 */
export function vwapReading(todays) {
  let value = 0;
  let volume = 0;
  let furthest = 0;
  for (const bar of todays) {
    if (!(bar.volume > 0)) throw new Error('a 5-minute candle from today has no volume, so VWAP is unknown');
    value += (bar.high + bar.low + bar.close) / 3 * bar.volume;
    volume += bar.volume;
    furthest = Math.max(furthest, Math.abs(bar.close / (value / volume) - 1) * 100);
  }
  return { vwap: round(value / volume), vwapFurthestPct: round(furthest, 3) };
}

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
  if (readings.vwapFurthestPct > settings.vwapMaxPct) {
    add('AWAY_FROM_VWAP', `The price was up to ${readings.vwapFurthestPct}% from VWAP since the open (limit ${settings.vwapMaxPct}%)`);
  }
  for (const [key, chart] of [['rsi5m', '5-minute'], ['rsi1h', '1-hour']]) {
    const { min, max } = settings[key];
    if (readings[key] >= min && readings[key] <= max) continue;
    const text = `${chart} RSI is ${readings[key]} (calm is ${min} to ${max})`;
    if (settings.rsiDecides) add(key === 'rsi5m' ? 'RSI_5M' : 'RSI_1H', text);
    else rsiNotes.push(`${text}; recorded only`);
  }
  const inRange = key => readings[key] >= settings[key].min && readings[key] <= settings[key].max;
  const signals = { ema: !reasons.some(reason => ['EMA_APART', 'EMA_NOT_FLAT', 'FRESH_CROSS'].includes(reason.code)),
    vwap: readings.vwapFurthestPct <= settings.vwapMaxPct, rsi5m: inRange('rsi5m'), rsi1h: inRange('rsi1h') };
  if (reasons.length) return { decision: 'SKIP', reasons, rsiNotes, signals };
  return { decision: 'GO', reasons: [{ code: 'CALM', text: `EMAs flat and close (${Math.abs(readings.emaGapPct)}% apart), price within ${readings.vwapFurthestPct}% of VWAP, RSI ${readings.rsi5m} on 5-minute and ${readings.rsi1h} on 1-hour` }], rsiNotes, signals };
}

/** The saved price of one symbol. Throws when it is missing or too old to decide on. */
export function freshQuote({ snapshot, symbol, maxQuoteAgeMinutes, now }) {
  const quote = snapshot.quotes.find(item => item.symbol === symbol);
  if (!quote) throw new Error('no price quote saved');
  const at = Date.parse(quote.asOf);
  const age = (now - at) / 60_000;
  if (!(age <= maxQuoteAgeMinutes && age >= -1)) throw new Error(`the price is from ${quote.asOf}, not from the last ${maxQuoteAgeMinutes} minutes`);
  return { price: quote.last, at, asOf: quote.asOf };
}

/** One symbol's readings from the saved replies. Throws, saying why, when they are missing or old. */
export function symbolReadings({ files, snapshot, symbol, date, priorSession, settings, notBefore, now }) {
  const { price, at, asOf } = freshQuote({ snapshot, symbol, maxQuoteAgeMinutes: settings.maxQuoteAgeMinutes, now });
  const five = finishedBars(barsFor(files, symbol, '5minute'), '5minute', at);
  const hourly = finishedBars(barsFor(files, symbol, 'hour'), 'hour', at);
  const todays = five.filter(bar => bar.date === date);
  const expected = Math.floor((easternClock(at).minutes - OPEN_MINUTE) / 5);
  if (expected < (minuteOf(notBefore) - OPEN_MINUTE) / 5) throw new Error(`the last candle before ${notBefore} had not finished when the price was saved; capture again`);
  if (todays.length !== expected || todays[0].minutes !== OPEN_MINUTE) {
    throw new Error(`${todays.length} finished 5-minute candles from today, ${expected} expected`);
  }
  const before = five.filter(bar => bar.date < date);
  if (before.at(-1)?.date !== priorSession) throw new Error(`the 5-minute bars before today end on ${before.at(-1)?.date ?? 'no day'}, not ${priorSession}`);
  if (hourly.findLast(bar => bar.date < date)?.date !== priorSession) throw new Error(`the hourly bars before today don't reach ${priorSession}`);
  if (five.length < MIN_FIVE_MINUTE) throw new Error(`only ${five.length} 5-minute bars, ${MIN_FIVE_MINUTE} needed`);
  if (hourly.length < MIN_HOURLY) throw new Error(`only ${hourly.length} hourly bars, ${MIN_HOURLY} needed`);
  const move = pricedInMove({ options: snapshot.options, symbol, date, price });
  if (!move) throw new Error("no usable call and put for today at the strike nearest the price, so the expected move is unknown");
  if ((now - Date.parse(move.asOf)) / 60_000 > settings.maxQuoteAgeMinutes) throw new Error(`the option prices are from ${move.asOf}, too old for the expected move`);
  return { price: round(price), priceAsOf: asOf,
    expectedMove: { points: move.points, low: round(price - move.points), high: round(price + move.points), asOf: move.asOf }, ...vwapReading(todays),
    ...calmReadings({ fiveMinute: five.map(bar => bar.close), hourly: hourly.map(bar => bar.close), price, settings }) };
}

/** The nearest 9:00 AM lines still on the right side of the price now; null when it is past them all. */
export function linesNow(level, price) {
  const below = [level.previousDay.low, ...level.daily.support, ...level.twoHour.support].filter(value => value < price);
  const above = [level.previousDay.high, ...level.daily.resistance, ...level.twoHour.resistance].filter(value => value > price);
  return { support: below.length ? Math.max(...below) : null, resistance: above.length ? Math.min(...above) : null };
}

/**
 * One symbol's condor answer, from prices no older than `notBefore`. `checked` is true once it got a
 * real reading, and that answer stands until the next check; one that failed on data can be retried.
 */
export function condorAnswer({ symbol, level, captureId, ...input }) {
  const skip = (checked, code, text) => ({ decision: 'SKIP', checked, reasons: [{ code, text }] });
  // No line on a good chart is a real answer. Missing data can still be fixed and tried again.
  if (level.decision !== 'GO') return skip(level.reasons[0].code === 'NO_LINE', 'NO_LEVELS', `No support and resistance to use: ${level.reasons[0].text}`);
  try {
    const { expectedMove, ...readings } = symbolReadings({ symbol, ...input });
    const lines = linesNow(level, readings.price);
    const answer = { checked: true, rawCapture: captureId, ...lines, expectedMove, readings, ...judgeCalm(readings, input.settings) };
    if (lines.support !== null && lines.resistance !== null) return answer;
    const lost = { code: 'PAST_LEVELS', text: `The price moved past every ${lines.support === null ? 'support' : 'resistance'} line since 9:00` };
    return { ...answer, decision: 'SKIP', reasons: [lost, ...answer.reasons.filter(reason => reason.code !== 'CALM')] };
  } catch (error) {
    return skip(false, 'DATA_MISSING', `${symbol}: ${error.message}`);
  }
}

/**
 * A 9:45 answer as it is saved. Condors only open after 10:00, so it is always a SKIP, with what it
 * would have been in `earlyDecision`. A 9:45 GO can then never open a condor if the 10:00 check fails.
 */
export function earlyLook(answer, condorTime) {
  const said = answer.reasons.map(reason => reason.text).join('; ');
  return { ...answer, decision: 'SKIP', earlyDecision: answer.decision, reasons: [{ code: 'EARLY_LOOK', text: `Decided at ${condorTime}. Early look: ${answer.decision}. ${said}` }] };
}
