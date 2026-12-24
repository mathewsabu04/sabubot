/**
 * Earnings dates, looked up by code from Nasdaq's free calendar. A real trade must be out more
 * than a week before the next report; when code can't show that, there is no trade (Mathew's
 * decision, 2026-12-23). Agents never supply a date. Only the ticker is sent to Nasdaq.
 *
 * Most listed dates are estimates, so the week is the margin for one that moves earlier. When
 * Nasdaq lists no date, the trade must be out within 45 days of the last report: the shortest gap
 * between two reports in the year to 2026-12-23, across 22 followed stocks, was 50 days.
 */
import { easternDate } from './robinhood-raw.mjs';

const DAY = 86_400_000;
const BASE = 'https://api.nasdaq.com/api';
const HEADERS = { 'user-agent': 'research-agent/2.0', accept: 'application/json' };
const TIMEOUT = 10_000;
const UNKNOWN_SYMBOL = 1001;
const LOOKUPS_AT_ONCE = 5;
/** Days a trade must be out before the next report: more than a week. */
export const EARNINGS_MARGIN_DAYS = 8;
/** Days after the last report a trade may run when no next date is listed. */
export const AFTER_REPORT_DAYS = 45;
/** A next date further than this from the last report has probably skipped one, so it isn't used. */
export const MAX_REPORT_GAP_DAYS = 120;

const calendarDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const time = date => Date.parse(`${date}T00:00:00Z`);
export const shortDay = date => calendarDay.format(time(date));
export const addDays = (date, days) => new Date(time(date) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((time(to) - time(from)) / DAY);

function isoDate(value, year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`Nasdaq sent a date code can't read: ${value}`);
  }
  return date.toISOString().slice(0, 10);
}

const slashDate = value => {
  const match = String(value).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) throw new Error(`Nasdaq sent a date code can't read: ${value}`);
  return isoDate(value, Number(match[3]), Number(match[1]), Number(match[2]));
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const wordDate = value => {
  const match = value.match(/^([A-Z][a-z]{2})[a-z]* (\d{1,2}), (\d{4})$/);
  if (!match || !MONTHS.includes(match[1])) throw new Error(`Nasdaq sent a date code can't read: ${value}`);
  return isoDate(value, Number(match[3]), MONTHS.indexOf(match[1]) + 1, Number(match[2]));
};

const number = value => {
  const parsed = Number(String(value ?? '').replace(/[$,%\s]/g, '') || NaN);
  return Number.isFinite(parsed) ? parsed : null;
};

/** Runs `work` on every item, a few at a time, keeping order. */
export async function each(items, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(LOOKUPS_AT_ONCE, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

/** One Nasdaq reply's `data`, or null when Nasdaq has no such stock or no record. Anything else throws. */
async function ask(path, { fetchImpl, retryDelay, what = 'earnings calendar' }) {
  let failure;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt) await new Promise(done => setTimeout(done, retryDelay));
    try {
      const response = await fetchImpl(`${BASE}/${path}`, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      const code = body?.status?.rCode;
      if (code === 200) return body.data ?? null;
      if (code === 400 && (body.status.bCodeMessage ?? []).some(item => item.code === UNKNOWN_SYMBOL)) return null;
      throw new Error(`Nasdaq answered with status ${code ?? 'missing'}`);
    } catch (error) {
      failure = error;
    }
  }
  throw new Error(`Nasdaq's ${what} could not be read (${failure.message})`);
}

function readNext(data, ticker) {
  if (data === null) return { next: null, forecast: null };
  const match = String(data.announcement ?? '').match(/^Earnings announcement\*? for ([A-Z0-9.]+):\s*(.*)$/);
  if (!match || match[1] !== ticker) throw new Error("Nasdaq's earnings date reply changed format");
  const text = String(data.reportText ?? '');
  const forecast = text.match(/consensus EPS forecast for the quarter is (\$?-?[\d.,]+\d)/);
  const yearAgo = text.match(/same quarter last year was (\$?-?[\d.,]+\d)/);
  return {
    next: match[2].trim() ? { date: wordDate(match[2].trim()), estimated: /\bis estimated to report\b/.test(text) } : null,
    forecast: forecast ? { eps: number(forecast[1]), yearAgoEps: yearAgo ? number(yearAgo[1]) : null } : null
  };
}

function readPast(data) {
  if (data === null) return [];
  const rows = data.earningsSurpriseTable?.rows;
  if (!Array.isArray(rows)) throw new Error("Nasdaq's past earnings reply changed format");
  return rows.map(row => ({ date: slashDate(row.dateReported), surprisePct: number(row.percentageSurprise) }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** What Nasdaq lists for one stock: the next report, past reports (newest first), and the profit forecast. */
export async function lookUpEarnings(ticker, { fetchImpl = fetch, now = Date.now(), retryDelay = 500 } = {}) {
  if (!/^[A-Z][A-Z0-9]{0,9}$/.test(ticker ?? '')) throw new Error('Supply a valid standard U.S. equity ticker');
  const options = { fetchImpl, retryDelay };
  const [next, past] = await Promise.all([
    ask(`analyst/${ticker}/earnings-date`, options), ask(`company/${ticker}/earnings-surprise`, options)
  ]);
  return { ticker, ...readNext(next, ticker), past: readPast(past), checkedAt: new Date(now).toISOString() };
}

/** Daily closes from Nasdaq, oldest first, for finished days only. Used to keep score, never for a trade. */
export async function dailyCloses(ticker, { from, fetchImpl = fetch, now = Date.now(), retryDelay = 500 }) {
  const today = easternDate(now);
  const data = await ask(`quote/${ticker}/historical?assetclass=stocks&fromdate=${from}&todate=${today}&limit=400`,
    { fetchImpl, retryDelay, what: 'price history' });
  return (data?.tradesTable?.rows ?? []).map(row => ({ date: slashDate(row.date), close: number(row.close) }))
    .filter(bar => bar.date < today && bar.close > 0).sort((a, b) => a.date.localeCompare(b.date));
}

/** The next report code will rely on: still ahead, and not so far out that one was probably skipped. */
export function upcomingReport({ next, past }, today) {
  if (!next || next.date < today) return null;
  if (past.length && daysBetween(past[0].date, next.date) > MAX_REPORT_GAP_DAYS) return null;
  return next;
}

/**
 * The last day a trade in this stock may be held, or `latestExit: null` when code can't show any
 * day is clear of earnings. `line` says why in one sentence.
 */
export function earningsWindow(lookup, now = Date.now()) {
  const { ticker, checkedAt } = lookup;
  const today = easternDate(now);
  const past = lookup.past.filter(report => report.date <= today);
  const next = upcomingReport({ next: lookup.next, past }, today);
  const lastReport = past[0]?.date ?? null;
  const base = { ticker, nextReport: next?.date ?? null, estimated: next?.estimated ?? null, lastReport, checkedAt, source: 'Nasdaq' };
  if (next) {
    const latestExit = addDays(next.date, -EARNINGS_MARGIN_DAYS);
    return { ...base, latestExit, basis: 'NEXT_REPORT',
      line: `${ticker} is expected to report earnings ${shortDay(next.date)}${next.estimated ? ' (an estimate)' : ''}, so a trade must be out by ${shortDay(latestExit)}.` };
  }
  if (lastReport) {
    const latestExit = addDays(lastReport, AFTER_REPORT_DAYS);
    return { ...base, latestExit, basis: 'LAST_REPORT',
      line: `${ticker} has no usable next earnings date yet. It last reported ${shortDay(lastReport)}, so a trade must be out by ${shortDay(latestExit)}.` };
  }
  return { ...base, latestExit: null, basis: null, line: `Nasdaq has no earnings dates for ${ticker}, so no exit date can be shown to be safe.` };
}

export const earningsFor = async (ticker, options = {}) =>
  earningsWindow(await lookUpEarnings(ticker, options), options.now ?? Date.now());

/**
 * Adds an earnings line to each open trade in an exit check. It only warns: it never changes an
 * action or a reason, and a failed lookup never stops the check, so a sale is never held up.
 */
export async function withEarnings(check, { look = earningsFor, now = Date.now() } = {}) {
  const tickers = [...new Set(check.positions.map(position => position.ticker))];
  const found = new Map(await Promise.all(tickers.map(async ticker =>
    [ticker, await look(ticker, { now }).catch(error => ({ error: error.message }))])));
  return { ...check, positions: check.positions.map(position => {
    const earnings = found.get(position.ticker);
    if (earnings.error) {
      return { ...position, earnings: { warning: true, line: `Earnings date not checked for ${position.ticker}: ${earnings.error}.` } };
    }
    const { latestExit, nextReport, lastReport } = earnings;
    const warning = latestExit === null || position.exitDate > latestExit;
    return { ...position, earnings: { warning, nextReport, lastReport, latestExit, line: warning
      ? `Earnings warning: ${earnings.line} This trade's exit date is ${shortDay(position.exitDate)}. Mathew decides whether to close it early.`
      : earnings.line } };
  }) };
}
