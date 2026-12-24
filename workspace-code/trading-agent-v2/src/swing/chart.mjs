/**
 * The TA chart read, with every number computed by code from raw Robinhood replies.
 *
 * TA Agent saves Robinhood's replies, exactly as they came back, in
 * outputs/robinhood-raw/<capture-id>/:
 *   get_equity_historicals-1.json  daily bars (interval day, about 400 days back)
 *   get_equity_historicals-2.json  hourly bars (interval hour, bounds regular, about 30 days; optional)
 *   get_equity_quotes.json         the latest price
 *
 * `npm run swing -- chart <capture-id> <TICKER>` computes the 9/20 EMA (weekly, daily, 2-hour,
 * 1-hour), RSI, volume against its 20-day average, support and resistance lines, and the swing
 * highs and lows. TA Agent adds only words: the pattern, the swing lean and why, and a short-term
 * note. Every reader rebuilds the numbers from the same replies and refuses a read whose numbers
 * differ (verifiedChartRead), so no number in a chart read is ever typed by an agent.
 *
 * Every read carries the CHART_VERSION of the code that built it. A read from older chart code is
 * refused as outdated (not as edited), so a reader can ask for a fresh read instead of treating
 * it as tampered with.
 */
import { capturePath, easternDate, marketOpenAt, readRawCapture, records } from './robinhood-raw.mjs';
import { emaSeries, levelsFrom, round, rsiReading, weekKey } from './chart-math.mjs';

/**
 * Bump this whenever a change here, in chart-math.mjs, or in the NYSE calendar can change any
 * number or note of a chart read. Reads with no version (the first code-built ones) are version 1.
 * test/swing-chart.test.mjs pins the numbers for each version and fails until it is bumped.
 */
export const CHART_VERSION = 2;
export const OUTDATED = 'CHART_OUTDATED';

export const LEANS = Object.freeze(['bullish', 'bearish', 'neutral']);
export const TINY_GAP_PCT = 0.5;
export const SETTLED_DAILY_BARS = 200;
const RECENT_CROSS_BARS = 3;
const SWING_SESSIONS = 60;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const TICKER = /^[A-Z][A-Z0-9]{0,9}$/;

/** The fields code computes. Verification compares exactly these against a fresh rebuild. */
export const NUMBER_FIELDS = Object.freeze([
  'ticker', 'asOf', 'capturedAt', 'rawCapture', 'computedBy', 'chartVersion', 'price', 'priorClose', 'changePct',
  'ema9vs20', 'rsi', 'volume', 'support', 'resistance', 'swings', 'history', 'dataNotes'
]);

const blank = value => value === undefined || value === null || value === '';
function num(value, label, file) {
  if (blank(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${file}: ${label} is not a number (${JSON.stringify(value)})`);
  return parsed;
}

// ---- Reading the capture ----

function intervalOf(item, bars, file) {
  const stated = blank(item.interval) ? null : String(item.interval).toLowerCase();
  if (stated && !['day', 'hour'].includes(stated)) {
    throw new Error(`${file}: ${item.symbol} bars are interval ${item.interval}; save daily (day) and hourly (hour) bars only`);
  }
  if (stated) return stated;
  return bars.every(bar => /T00:00:00/.test(String(bar.begins_at ?? ''))) ? 'day' : 'hour';
}

function barsOf(item, ticker, interval, file) {
  const series = item.bars ?? item.historicals ?? item.data_points;
  if (!Array.isArray(series)) throw new Error(`${file}: ${ticker} has no bars list`);
  return series.map(bar => {
    const time = String(bar.begins_at ?? '');
    if (!Number.isFinite(Date.parse(time))) throw new Error(`${file}: a ${ticker} bar has no begins_at time`);
    const close = num(bar.close_price ?? bar.close, `${ticker} ${time} close_price`, file);
    if (close === null) throw new Error(`${file}: ${ticker} ${time} close_price is missing`);
    return {
      time,
      date: interval === 'day' ? time.slice(0, 10) : easternDate(Date.parse(time)),
      high: num(bar.high_price ?? bar.high, `${ticker} ${time} high_price`, file) ?? close,
      low: num(bar.low_price ?? bar.low, `${ticker} ${time} low_price`, file) ?? close,
      close,
      volume: num(bar.volume, `${ticker} ${time} volume`, file)
    };
  });
}

/** Daily and hourly bars for one ticker, each sorted and with duplicates (same begins_at) merged. */
function seriesOf(files, ticker) {
  const series = { day: new Map(), hour: new Map() };
  for (const { name, data } of files.filter(file => file.tool === 'get_equity_historicals')) {
    for (const item of records(data)) {
      if (String(item.symbol ?? '').toUpperCase() !== ticker) continue;
      const raw = item.bars ?? item.historicals ?? item.data_points ?? [];
      const interval = intervalOf(item, raw, name);
      if (interval === 'hour' && !blank(item.bounds) && item.bounds !== 'regular') {
        throw new Error(`${name}: ${ticker} hourly bars are bounds ${item.bounds}; save them with bounds regular`);
      }
      for (const bar of barsOf(item, ticker, interval, name)) series[interval].set(bar.time, bar);
    }
  }
  const sorted = map => [...map.values()].sort((a, b) => a.time.localeCompare(b.time));
  return { daily: sorted(series.day), hourly: sorted(series.hour) };
}

/** Times in a Robinhood quote that move while the market is quiet too (bid, ask, after-hours trades). */
const QUOTE_TIMES = ['venue_last_trade_time', 'venue_last_non_reg_trade_time', 'venue_bid_time', 'venue_ask_time', 'updated_at'];

/**
 * The regular-session last trade (not after-hours), so the chart uses the same prices as the
 * bars, and `capturedAt`: the latest time anywhere in the quote, which is about when TA saved the
 * replies. A quote saved at 9 AM Monday has `asOf` Friday 4 PM but `capturedAt` Monday morning.
 */
function quoteOf(files, ticker) {
  let found = null;
  let latest = -Infinity;
  for (const { name, data } of files.filter(file => file.tool === 'get_equity_quotes')) {
    for (const raw of records(data)) {
      const q = raw?.quote && typeof raw.quote === 'object' ? { ...raw, ...raw.quote } : raw;
      if (String(q?.symbol ?? '').toUpperCase() !== ticker) continue;
      const price = num(q.last_trade_price, `${ticker} last_trade_price`, name);
      const at = q.venue_last_trade_time ?? q.updated_at;
      if (price === null || price <= 0 || !Number.isFinite(Date.parse(at))) {
        throw new Error(`${name}: ${ticker} quote has no last_trade_price with a time`);
      }
      if (!found || Date.parse(at) > Date.parse(found.asOf)) found = { price, asOf: String(at) };
      for (const field of QUOTE_TIMES) {
        const time = blank(q[field]) ? NaN : Date.parse(q[field]);
        if (Number.isFinite(time)) latest = Math.max(latest, time);
      }
    }
  }
  if (!found) throw new Error(`No get_equity_quotes reply for ${ticker} in the capture; save it with the bars`);
  return { ...found, capturedAt: new Date(latest).toISOString() };
}

// ---- The numbers ----

/** Two-hour bars from hourly ones: each session's hourly bars paired in order from the open. */
function twoHourBars(hourly) {
  const out = [];
  let day = null;
  let index = 0;
  for (const bar of hourly) {
    if (bar.date !== day) {
      day = bar.date;
      index = 0;
    }
    if (index % 2 === 0) out.push({ ...bar });
    else {
      const block = out.at(-1);
      Object.assign(block, { close: bar.close, high: Math.max(block.high, bar.high), low: Math.min(block.low, bar.low),
        volume: block.volume === null || bar.volume === null ? null : block.volume + bar.volume });
    }
    index += 1;
  }
  return out;
}

/**
 * The 9/20 EMA on one timeframe: which is on top, the gap as a percent of the price, when they
 * last crossed (the label of the first bar after the cross), and whether the gap is narrowing.
 */
export function emaState(closes, labels, price) {
  if (closes.length < 21) return { state: null, ema9: null, ema20: null, gapPct: null, lastCross: null, barsSinceCross: null, narrowing: null };
  const fast = emaSeries(closes, 9);
  const slow = emaSeries(closes, 20);
  const gap = i => fast[i] - slow[i];
  const last = closes.length - 1;
  let cross = null;
  for (let i = last; i >= 20; i -= 1) {
    if ((gap(i) > 0) !== (gap(i - 1) > 0)) {
      cross = i;
      break;
    }
  }
  return {
    state: gap(last) > 0 ? 'above' : 'below',
    ema9: round(fast[last]), ema20: round(slow[last]),
    gapPct: round((gap(last) / price) * 100),
    lastCross: cross === null ? null : labels[cross],
    barsSinceCross: cross === null ? null : last - cross,
    narrowing: Math.abs(gap(last)) < Math.abs(gap(last - 1))
  };
}

/** Turning points in the last 60 sessions: a daily high (low) above (below) the two bars on each side. */
function swingsOf(bars) {
  const recent = bars.slice(-SWING_SESSIONS);
  const highs = [];
  const lows = [];
  for (let i = 2; i < recent.length - 2; i += 1) {
    const around = [recent[i - 2], recent[i - 1], recent[i + 1], recent[i + 2]];
    if (around.every(bar => recent[i].high > bar.high)) highs.push({ date: recent[i].date, price: round(recent[i].high) });
    if (around.every(bar => recent[i].low < bar.low)) lows.push({ date: recent[i].date, price: round(recent[i].low) });
  }
  return { highs, lows };
}

/** The latest session's volume against the 20 complete sessions before it. */
function volumeOf({ prior, daily, hourly, today, asOf }) {
  const todayHours = hourly.filter(bar => bar.date === today);
  const todayBar = daily.find(bar => bar.date === today);
  let session;
  let volume;
  let from;
  if (todayHours.length && todayHours.every(bar => bar.volume !== null)) {
    [session, volume, from] = [today, todayHours.reduce((sum, bar) => sum + bar.volume, 0), 'hourly bars'];
  } else if (todayBar?.volume != null) {
    [session, volume, from] = [today, todayBar.volume, 'daily bar'];
  } else {
    const last = prior.at(-1);
    [session, volume, from] = [last?.date ?? null, last?.volume ?? null, 'daily bar'];
  }
  const before = prior.filter(bar => bar.date < session).slice(-20).map(bar => bar.volume);
  const average20 = before.length === 20 && before.every(value => value !== null)
    ? Math.round(before.reduce((sum, value) => sum + value, 0) / 20) : null;
  const vsAverage = volume !== null && average20 ? round(volume / average20) : null;
  return {
    session, volume, average20, vsAverage,
    aboveAverage: vsAverage === null ? null : vsAverage >= 1,
    partial: session === today && marketOpenAt(Date.parse(asOf)), from
  };
}

/**
 * Every number of a chart read from one capture's replies. Daily and weekly series end with
 * today's regular-session price; support and resistance are measured from the last close before
 * today, so a line broken today still shows.
 */
export function chartNumbers({ files, ticker, captureId }) {
  const { daily, hourly } = seriesOf(files, ticker);
  if (!daily.length) throw new Error(`No daily get_equity_historicals bars for ${ticker} in the capture (interval day, about 400 days back)`);
  const { price, asOf, capturedAt } = quoteOf(files, ticker);
  const today = easternDate(Date.parse(asOf));
  const prior = daily.filter(bar => bar.date < today);
  if (!prior.length) throw new Error(`The daily bars for ${ticker} have no session before ${today}`);
  const priorClose = prior.at(-1).close;

  const dayCloses = [...prior.map(bar => bar.close), price];
  const dayLabels = [...prior.map(bar => bar.date), today];
  const weeks = new Map();
  for (const bar of prior) weeks.set(weekKey(bar.date), bar.close);
  weeks.set(weekKey(today), price);
  const twoHour = twoHourBars(hourly);
  const volume = volumeOf({ prior, daily, hourly, today, asOf });
  const tiny = state => state.state === null || state.barsSinceCross === null ? null
    : state.barsSinceCross < RECENT_CROSS_BARS && Math.abs(state.gapPct) < TINY_GAP_PCT && volume.vsAverage !== null && volume.vsAverage < 1;
  const withTiny = state => ({ ...state, tinyCross: tiny(state) });

  const ema9vs20 = {
    weekly: withTiny(emaState([...weeks.values()], [...weeks.keys()], price)),
    daily: withTiny(emaState(dayCloses, dayLabels, price)),
    '2h': emaState(twoHour.map(bar => bar.close), twoHour.map(bar => bar.time), price),
    '1h': emaState(hourly.map(bar => bar.close), hourly.map(bar => bar.time), price)
  };
  const { support, resistance } = levelsFrom(prior.map(bar => bar.close));
  const dataNotes = [];
  if (prior.length < SETTLED_DAILY_BARS) dataNotes.push(`Only ${prior.length} daily bars: the weekly EMA and RSI are less settled than with a year of history`);
  if (!hourly.length) dataNotes.push('No hourly bars saved: 1-hour and 2-hour readings are missing');
  if (ema9vs20.weekly.state === null) dataNotes.push('Under 21 weeks of history: no weekly 9/20 EMA');
  if (volume.partial) dataNotes.push(`Volume for ${volume.session} is so far today; the session is still open`);
  if (volume.session !== today) dataNotes.push(`No volume for ${today} yet; volume is for ${volume.session}`);

  return {
    ticker, asOf, capturedAt, rawCapture: captureId, computedBy: 'code', chartVersion: CHART_VERSION,
    price, priorClose, changePct: round((price / priorClose - 1) * 100),
    ema9vs20,
    rsi: {
      weekly: rsiReading([...weeks.values()]), daily: rsiReading(dayCloses),
      '2h': rsiReading(twoHour.map(bar => bar.close)), '1h': rsiReading(hourly.map(bar => bar.close))
    },
    volume, support, resistance,
    swings: swingsOf(prior),
    history: { dailyBars: prior.length, firstDay: prior[0].date, hourlyBars: hourly.length, weeks: weeks.size },
    dataNotes
  };
}

/** The chart numbers for one ticker from outputs/robinhood-raw/<captureId>/. */
export async function chartFromCapture({ root, captureId, ticker }) {
  if (!SAFE_ID.test(captureId ?? '')) throw new Error('Supply a valid capture ID');
  if (!TICKER.test(ticker ?? '')) throw new Error('Supply a valid standard U.S. equity ticker');
  const files = await readRawCapture(capturePath(root, captureId));
  return chartNumbers({ files, ticker, captureId });
}

// ---- TA Agent's words ----

/** Checks TA Agent's words: a swing lean with one reason, the pattern (or "none clear"), and optional notes. */
export function chartWords({ lean, why, pattern, shortTerm = null, notes = [] }) {
  const text = (value, label, max, required = true) => {
    if (blank(value)) {
      if (required) throw new Error(`Give ${label}`);
      return null;
    }
    const clean = String(value).trim();
    if (!clean || clean.length > max) throw new Error(`${label} must be 1 to ${max} characters`);
    return clean;
  };
  if (!LEANS.includes(lean)) throw new Error(`Give --lean ${LEANS.join(', ')}`);
  return {
    lean,
    why: text(why, '--why (one sentence on the swing lean)', 500),
    pattern: text(pattern, '--pattern (or "none clear")', 1000),
    shortTermNote: text(shortTerm, '--short-term', 500, false),
    notes: notes.map(note => text(note, '--note', 500))
  };
}

const numbersOf = read => JSON.stringify(NUMBER_FIELDS.map(key => read?.[key] ?? null));

/**
 * Every chart read must come from code: rebuild its numbers from the capture it names and
 * refuse it if any number differs, if it is for another ticker, or if its lean is not valid.
 * A read from older chart code is refused with `error.code` OUTDATED before any rebuild.
 */
export async function verifiedChartRead({ root, read, ticker = read?.ticker }) {
  if (!read || typeof read !== 'object' || read.computedBy !== 'code' || !SAFE_ID.test(read.rawCapture ?? '')) {
    throw new Error('This chart read was not built by code from saved Robinhood replies. Rebuild it with npm run swing -- chart <capture-id> <TICKER> --for ...');
  }
  if (read.ticker !== ticker) throw new Error(`This chart read is for ${read.ticker}, not ${ticker}`);
  const version = read.chartVersion ?? 1;
  if (version !== CHART_VERSION) {
    const error = new Error(`The ${read.ticker} chart read was built by older chart code (version ${version}, now ${CHART_VERSION}); ask TA Agent to save it again with npm run swing -- chart ${read.rawCapture} ${read.ticker} --for ...`);
    error.code = OUTDATED;
    throw error;
  }
  const rebuilt = await chartFromCapture({ root, captureId: read.rawCapture, ticker: read.ticker });
  if (numbersOf(rebuilt) !== numbersOf(read)) {
    throw new Error(`The ${read.ticker} chart read's numbers don't match the Robinhood replies in outputs/robinhood-raw/${read.rawCapture}; rebuild it with npm run swing -- chart ${read.rawCapture} ${read.ticker} --for ...`);
  }
  if (!LEANS.includes(read.lean)) throw new Error(`The ${read.ticker} chart read has no valid swing lean`);
  return read;
}

/**
 * The chart read a stop or take-profit review decides with (`names` are that review's two
 * commands). It must be the same read that Jev's request for the review carries, so Jev and the
 * decision see the same chart. Returns null when no read is
 * saved, and `{ rejected }` when its numbers fail the check (the review then sells). Throws, so
 * no decision is written, when the read is from older chart code or differs from the one in
 * Jev's request (a read saved after the request, or one Jev never saw).
 */
export async function reviewChart({ root, saved, request, ticker, names }) {
  if (!saved) return null;
  let read;
  try {
    read = await verifiedChartRead({ root, read: saved, ticker });
  } catch (error) {
    if (error.code === OUTDATED) {
      throw new Error(`${error.message}; then run ${names.request} again and have Jev Label resend it. No decision was written.`);
    }
    return { rejected: error.message };
  }
  if (request && JSON.stringify(request.state?.chartRead) !== JSON.stringify(read)) {
    throw new Error(`The chart read is not the one in Jev's ${names.review} request (it was saved after the request, or Jev never saw it). Run ${names.request} again and have Jev Label resend it, then run ${names.review}. No decision was written.`);
  }
  return read;
}
