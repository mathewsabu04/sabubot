/**
 * The put credit spread answer, given every 5 minutes from 9:50 AM to noon: is this stock holding or rising? Support must hold, and
 * the 9 EMA must be above the 20 on the daily chart (Mathew's choice for paper trading, 2026-12-30).
 * RSI turning up from low, a dip toward the 20-day average, and a fresh 1-hour cross are recorded.
 * `requiredSignals` and `signalsNeeded` can make RSI and the dip count again. Uses the daily and 1-hour charts. The limits live in config/condor-ta.json.
 */
import { emaSeries, round, rsi } from '../swing/chart-math.mjs';
import { easternDate } from '../swing/robinhood-raw.mjs';
import { barsFor, finishedBars } from './ta-bars.mjs';
import { freshQuote } from './ta-calm.mjs';
import { around, turningPoints } from './ta-levels.mjs';

const MIN_HOURLY = 50;

/**
 * Support holds when no close since `supportSessions` sessions ago, and not the price now, is more
 * than `supportBreakPct` below the line that was nearest under the price back then. The sold put
 * goes below `next`: the nearest line under the price now.
 */
export function supportState({ daily, price, settings }) {
  const past = daily.slice(-settings.dailySessions);
  const lowsOf = bars => ({ lows: turningPoints(bars, settings.pivotBars).lows, highs: [] });
  const before = past.slice(0, past.length - settings.supportSessions);
  const tested = around(lowsOf(before), before.at(-1).close, 1).support[0] ?? null;
  const next = around(lowsOf(past), price, 1).support[0] ?? null;
  const lowestClose = Math.min(...past.slice(-settings.supportSessions).map(bar => bar.close), price);
  return { tested, next, lowestClose: round(lowestClose),
    holds: tested !== null && lowestClose >= tested * (1 - settings.supportBreakPct / 100) };
}

/** Bars since the 9 EMA last crossed to its current side of the 20 EMA, and which side that is. */
function emaSide(closes) {
  const fast = emaSeries(closes, 9);
  const slow = emaSeries(closes, 20);
  const above = i => fast[i] > slow[i];
  const end = closes.length - 1;
  let since = null;
  for (let i = end; i > 19 && since === null; i -= 1) if (above(i) !== above(i - 1)) since = end - i;
  return { above: above(end), barsSinceCross: since, gapPct: round((fast[end] - slow[end]) / closes[end] * 100, 2) };
}

/** Every reading and signal. `daily` and `hourly` are finished bars; the price now is added to both. */
export function putSpreadReadings({ daily, hourly, price, settings }) {
  const dayCloses = [...daily.map(bar => bar.close), price];
  const hourCloses = [...hourly.map(bar => bar.close), price];
  const average20 = dayCloses.slice(-20).reduce((sum, value) => sum + value, 0) / 20;
  const emaDaily = emaSide(dayCloses);
  const emaHourly = emaSide(hourCloses);
  const rsiPath = Array.from({ length: settings.rsiLookbackBars + 1 }, (_, i) => rsi(hourCloses.slice(0, hourCloses.length - i)));
  const rsiHourly = rsiPath[0];
  const rsiLow = Math.min(...rsiPath);
  const rsiDaily = rsi(dayCloses);
  const aboveAveragePct = (price / average20 - 1) * 100;
  return {
    price: round(price), average20: round(average20), aboveAveragePct: round(aboveAveragePct),
    ema: { daily: emaDaily, hourly: emaHourly },
    rsi: { hourly: round(rsiHourly, 1), hourlyLow: round(rsiLow, 1), daily: round(rsiDaily, 1) },
    support: supportState({ daily, price, settings }),
    signals: {
      ema: emaDaily.above,
      emaHourlyCross: emaHourly.above && emaHourly.barsSinceCross !== null && emaHourly.barsSinceCross < settings.freshCrossBars,
      rsi: rsiLow <= settings.rsiLow && rsiHourly >= rsiLow + settings.rsiRise && rsiDaily <= settings.rsiMax,
      dipStrict: aboveAveragePct <= 0,
      dipLoose: aboveAveragePct <= settings.dipLoosePct
    }
  };
}

/** GO when support holds, there is a line for the sold put, and enough signals agree. */
export function judgePutSpread(readings, settings) {
  const { support, signals } = readings;
  const reasons = [];
  const dip = settings.dipRule === 'strict' ? signals.dipStrict : signals.dipLoose;
  const said = [
    [signals.ema, 'the 9 EMA is above the 20 on the daily chart'],
    [signals.rsi, `1-hour RSI turned up from ${readings.rsi.hourlyLow} to ${readings.rsi.hourly}`],
    [dip, `price is ${Math.abs(readings.aboveAveragePct)}% ${readings.aboveAveragePct <= 0 ? 'below' : 'above'} its 20-day average`]
  ];
  const required = settings.requiredSignals.filter(name => !{ ema: signals.ema, rsi: signals.rsi, dip }[name]);
  const count = said.filter(([yes]) => yes).length;
  if (support.tested === null) reasons.push({ code: 'NO_SUPPORT', text: 'There was no support line under the price to hold' });
  else if (!support.holds) reasons.push({ code: 'SUPPORT_BROKE', text: `Support at ${support.tested} broke: the lowest recent price is ${support.lowestClose}` });
  if (support.next === null) reasons.push({ code: 'NO_LINE', text: 'No support line below the price for the sold put to sit under' });
  if (required.length) reasons.push({ code: 'NO_REQUIRED_SIGNAL', text: required.map(name => ({ ema: 'The 9 EMA is not above the 20 on the daily chart', rsi: '1-hour RSI has not turned up from low', dip: 'No dip toward the 20-day average' })[name]).join('; ') });
  else if (count < settings.signalsNeeded) {
    const names = ['EMA', 'RSI', 'dip'].filter((_, i) => !said[i][0]);
    reasons.push({ code: 'FEW_SIGNALS', text: `${count} of 3 signals, ${settings.signalsNeeded} needed (missing: ${names.join(', ')})` });
  }
  if (reasons.length) return { decision: 'SKIP', reasons };
  return { decision: 'GO', reasons: [{ code: 'HOLDING',
    text: `Support at ${support.tested} is holding; ${said.filter(([yes]) => yes).map(([, text]) => text).join('; ')}` }] };
}

/** One symbol's readings from the saved replies. Throws, saying why, when they are missing or old. */
export function putSpreadFromFiles({ files, snapshot, symbol, date, priorSession, settings, maxQuoteAgeMinutes, now }) {
  const { price, at, asOf } = freshQuote({ snapshot, symbol, maxQuoteAgeMinutes, now });
  const daily = barsFor(files, symbol, 'day').filter(bar => bar.date < date);
  const hourly = finishedBars(barsFor(files, symbol, 'hour'), 'hour', at);
  if (daily.at(-1)?.date !== priorSession) throw new Error(`the daily bars end on ${daily.at(-1)?.date ?? 'no day'}, not ${priorSession}`);
  if (daily.length < settings.dailySessions) throw new Error(`only ${daily.length} daily bars, ${settings.dailySessions} needed`);
  if (hourly.findLast(bar => bar.date < easternDate(at))?.date !== priorSession) throw new Error(`the hourly bars before today don't reach ${priorSession}`);
  if (hourly.length < MIN_HOURLY) throw new Error(`only ${hourly.length} hourly bars, ${MIN_HOURLY} needed`);
  return { priceAsOf: asOf, dayFinal: emaOutOfReach({ daily, price, settings }), ...putSpreadReadings({ daily, hourly, price, settings }) };
}

// The daily EMAs include the price now, so a big enough rise could still lift the 9 above the 20.
// A 2% rise during one morning is rare, so a gap that even this would not close is final for the day.
const RISE_BY_NOON = 0.02;

/** Whether the required daily EMA signal is out of reach today. */
export function emaOutOfReach({ daily, price, settings }) {
  return settings.requiredSignals.includes('ema') && !emaSide([...daily.map(bar => bar.close), price * (1 + RISE_BY_NOON)]).above;
}

/** One symbol's put spread answer. `checked` and `dayFinal` work as in the condor answer. */
export function putSpreadAnswer({ symbol, captureId, ...input }) {
  try {
    const { signals, dayFinal, ...readings } = putSpreadFromFiles({ symbol, ...input });
    return { ...judgePutSpread({ ...readings, signals }, input.settings), checked: true, dayFinal, rawCapture: captureId,
      support: readings.support.next, signals, readings };
  } catch (error) {
    return { decision: 'SKIP', checked: false, dayFinal: false, reasons: [{ code: 'DATA_MISSING', text: `${symbol}: ${error.message}` }] };
  }
}
