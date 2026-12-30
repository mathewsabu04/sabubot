/**
 * Runs the Tracker's checks of every open paper trade: the day's condors, and put credit spreads
 * until they close. Records go in state/condor/<today>/tracker/: runs.jsonl, checks.jsonl,
 * usage.jsonl and report.json. An exit goes in tracker/exits/ of the day the trade opened. Every time here comes from the computer's clock. No command can send an order.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { appendJsonLine, readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { buildSnapshot, capturePath, closeMinute, easternClock, easternDate, isSession, readRawCapture, records, sessionBefore } from '../swing/robinhood-raw.mjs';
import { createSnapshotBroker } from '../swing/snapshot.mjs';
import { minutesOf } from './action-rules.mjs';
import { readBlocked, readTrades, saveExit } from './action-trades.mjs';
import { dayReport, logPath, readLines } from './check-log.mjs';
import { buildScorecard } from './scorecard.mjs';
import { dailyDir } from './daily-result.mjs';
import { checkTrade, emaCrossovers } from './price-check.mjs';

const RUN_ID = /^tracker-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
// 5-minute EMAs only say something about a same-day trade.
const isCondor = trade => trade.strategy === 'condor';
const iso = ms => new Date(ms).toISOString();
const minutesSince = (from, now) => Math.round((now - Date.parse(from)) / 60_000);

export function validateSettings(settings) {
  for (const key of ['scheduleMinutes', 'secondsBetweenChecks', 'checksPerRun', 'closeWatchChecksPerRun', 'closeWatchStopShare',
    'nearStrikePercent', 'reportMinutesBeforeClose', 'chartEveryMinutes', 'tellAfterMinutesUnwatched']) {
    if (!(Number.isFinite(settings?.[key]) && settings[key] > 0)) throw new Error(`config/condor-tracker.json: ${key} must be a number above 0`);
  }
  if (settings.scheduleMinutes < 5) throw new Error('config/condor-tracker.json: Grok Bot runs a schedule at most every 5 minutes; raise checksPerRun to check more often');
  minutesOf(settings.firstCheck);
  return settings;
}

async function today(root, now) {
  const { date, minutes } = easternClock(now);
  const folder = join(dailyDir(root, date), 'tracker');
  const [real, blocked, runs, checks] = await Promise.all([readTrades(root), readBlocked(root), readLines(logPath(folder, 'runs')), readLines(logPath(folder, 'checks'))]);
  const all = [...real, ...blocked];
  const running = all.filter(trade => !trade.exit);
  // `trades` is everything that was open at some point today. A trade past its expiration has no quotes left to check.
  return { date, minutes, folder, runs, checks, open: running.filter(trade => trade.expiration >= date),
    expired: running.filter(trade => !trade.blocked && trade.expiration < date).map(trade => trade.id),
    trades: all.filter(trade => (trade.exit ? easternDate(Date.parse(trade.exit.closedAt)) === date : trade.expiration >= date)),
    marketOpen: isSession(date) && minutes >= 570 && minutes < closeMinute(date), minutesLeft: closeMinute(date) - minutes };
}

const exitPath = (root, trade) => join(dailyDir(root, trade.date), 'tracker/exits', `${trade.id}.json`);

/** What the agent has to fetch for one check. */
function captureStep(captureId, open, chart, date) {
  const symbolsOf = list => [...new Set(list.map(trade => trade.symbol))];
  const symbols = symbolsOf(open);
  return {
    captureId, get_equity_quotes: { symbols },
    get_option_quotes: { instrument_ids: [...new Set(open.flatMap(trade => Object.values(trade.legs).map(leg => leg.instrumentId)))] },
    ...(chart ? { chart: { captureId: `${captureId}-chart`,
      get_equity_historicals: { symbols: symbolsOf(open.filter(isCondor)), interval: '5minute', bounds: 'regular', start_time: `${sessionBefore(date)}T14:30:00Z` } } } : {})
  };
}

/** The first command of every scheduled run: records that it ran and says what to do. */
export async function startRun({ root, settings, now }) {
  const day = await today(root, now);
  const reported = await readJson(join(day.folder, 'report.json'), null);
  const last = day.checks.at(-1);
  const wrappedUp = reported && (!last || reported.savedAt >= last.at);
  const lastMinutes = day.minutesLeft <= settings.reportMinutesBeforeClose;
  const mustClose = day.open.some(trade => !trade.blocked && Date.parse(trade.closeBy) <= now);
  let plan;
  if (!isSession(day.date) || day.minutes < minutesOf(settings.firstCheck)) plan = { do: 'STOP', why: isSession(day.date) ? `Checks start at ${settings.firstCheck} Eastern` : 'The market is closed' };
  else if (day.open.length && day.marketOpen && !(reported && lastMinutes && !mustClose)) {
    plan = last && now - Date.parse(last.at) < settings.secondsBetweenChecks * 500
      ? { do: 'STOP', why: 'Another run checked a moment ago' } : { do: 'CAPTURE' };
  } else if (!day.trades.length) plan = { do: 'STOP', why: 'No trade is open' };
  else plan = wrappedUp ? { do: 'STOP', why: 'Today is finished' } : { do: 'REPORT' };
  const runId = `tracker-${iso(now).replace(/[:.]/g, '-')}`;
  await appendJsonLine(logPath(day.folder, 'runs'), { runId, at: iso(now), do: plan.do });
  const notSettled = day.expired.length ? { tell: day.expired.map(id => `${id} expired without being closed. Trading Action has to settle it.`) } : {};
  if (plan.do !== 'CAPTURE') return { runId, ...plan, ...notSettled };
  const lastChart = day.checks.filter(check => check.chart).at(-1);
  const chart = day.open.some(isCondor) && (!lastChart || now - Date.parse(lastChart.at) >= settings.chartEveryMinutes * 60_000);
  return { runId, ...plan, ...notSettled, capture: captureStep(`${runId}-1`, day.open, chart, day.date) };
}

/** 5-minute closes for one symbol from the chart capture. */
function fiveMinuteBars(files, symbol) {
  const bars = new Map();
  for (const { name, data } of files) {
    for (const item of records(data).filter(entry => entry?.symbol === symbol)) {
      if (item.interval !== '5minute') throw new Error(`${name}: ${symbol} bars are interval ${item.interval}, not 5minute`);
      for (const bar of item.bars ?? item.historicals ?? []) {
        const start = Date.parse(bar.begins_at);
        const close = Number(bar.close_price);
        if (!Number.isFinite(start) || !(close > 0)) throw new Error(`${name}: a ${symbol} bar has no time or price`);
        bars.set(start, { start, close });
      }
    }
  }
  if (bars.size < 21) throw new Error(`Too few 5-minute ${symbol} bars for a 20 EMA`);
  return [...bars.values()].sort((a, b) => a.start - b.start);
}

/** Crossovers by symbol since the last chart look. A bad chart reply is noted and never stops a price check. */
async function chartWarnings({ root, captureId, day, now }) {
  let files;
  try {
    files = await readRawCapture(capturePath(root, `${captureId}-chart`));
  } catch (error) {
    return /not found/.test(error.message) ? null : { problem: error.message };
  }
  const lastChart = day.checks.filter(check => check.chart).at(-1);
  try {
    return { crosses: Object.fromEntries([...new Set(day.open.filter(isCondor).map(trade => trade.symbol))].map(symbol =>
      [symbol, emaCrossovers({ bars: fiveMinuteBars(files, symbol), since: lastChart ? Date.parse(lastChart.at) : 0, now })])) };
  } catch (error) {
    return { problem: error.message };
  }
}

/** Writes an exit once. A later check returns the first one, so its reason and time never change. */
async function recordExit(path, exit) {
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, `${JSON.stringify(exit, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    return exit;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return readJson(path);
  }
}

/** Checks every open trade against one capture, records it, and says which to close and what to do next. */
export async function runCheck({ root, captureId, config, settings, now }) {
  const [, runId, count] = /^(.+)-(\d+)$/.exec(captureId ?? '') ?? [];
  if (!RUN_ID.test(runId ?? '')) throw new Error('Pass the captureId that start or the last check gave you');
  const day = await today(root, now);
  const run = day.runs.find(item => item.runId === runId);
  if (!run) throw new Error('That run did not start today. Run start first');
  if (day.checks.some(check => check.captureId === captureId)) throw new Error(`${captureId} was already checked. Fetch new prices for the next check`);
  if (!day.open.length) return { closes: [], tell: [], next: { do: 'STOP' } };

  let broker = null;
  let problem = null;
  try {
    broker = createSnapshotBroker((await buildSnapshot({ root, captureId, capturedAt: iso(now) })).snapshot, now);
  } catch (error) {
    problem = error.message;
  }
  const chart = await chartWarnings({ root, captureId, day, now });
  const trades = [];
  for (const trade of day.open) {
    const result = checkTrade({ trade, config, settings, now,
      options: broker ? await broker.chain(trade.symbol, trade.expiration) : [],
      quote: broker ? (await broker.quotes(trade.symbol))[0] : null });
    if (problem) result.problem = problem;
    const before = day.checks.flatMap(check => check.trades).filter(item => item.tradeId === trade.id).at(-1);
    const crosses = (isCondor(trade) ? chart?.crosses?.[trade.symbol] ?? [] : []).filter(cross => Date.parse(cross.at) > Date.parse(trade.openedAt));
    result.newWarnings = [...result.warnings.filter(code => !before?.warnings.includes(code)).map(code => ({ code })), ...crosses];
    trades.push(result);
  }
  await appendJsonLine(logPath(day.folder, 'checks'), { at: iso(now), runId, captureId, chart: Boolean(chart?.crosses),
    ...(chart?.problem ? { chartProblem: chart.problem } : {}), trades });

  const watchFrom = now - (day.minutes - minutesOf(settings.firstCheck)) * 60_000;
  const closes = [];
  const tell = [];
  for (const [i, item] of trades.entries()) {
    const trade = day.open[i];
    if (trade.blocked) {
      // Nobody opened it, so there is nothing for Action to close. Its result is saved right here, once it has a price.
      if (item.exit && item.natural !== null) {
        await saveExit({ root, trade, debit: item.exit === 'TAKE_PROFIT' ? trade.takeProfit : item.natural,
          reasons: [{ code: item.exit, text: 'The Tracker finished this blocked trade' }], details: { mid: item.mark, price: item.spot }, now });
      }
      continue;
    }
    const saved = await readJson(exitPath(root, trade), null);
    if (item.exit || saved) {
      const exit = saved ?? await recordExit(exitPath(root, trade), { tradeId: trade.id, reason: item.exit, at: iso(now), captureId,
        spot: item.spot, mark: item.mark, natural: item.natural });
      closes.push({ tradeId: trade.id, message: `Close ${trade.id}: ${exit.reason}` });
      if (minutesSince(exit.at, now) >= 10) tell.push(`${trade.id} should have closed ${minutesSince(exit.at, now)} minutes ago (${exit.reason}) and is still open. Check Trading Action.`);
      continue;
    }
    const priced = day.checks.filter(check => check.trades.some(entry => entry.tradeId === trade.id && entry.mark !== null)).at(-1);
    // Nobody checks overnight, so today's wait starts at the first check of the day.
    const unwatched = minutesSince(priced?.at ?? iso(Math.max(Date.parse(trade.openedAt), watchFrom)), now);
    if (unwatched >= settings.tellAfterMinutesUnwatched) {
      tell.push(item.mark === null ? `${trade.id} has had no price for ${unwatched} minutes, so its loss exit is not being watched: ${item.problem}`
        : `${trade.id} went ${unwatched} minutes without a price check. It is being watched again.`);
    }
  }
  return { checkedAt: iso(now), trades: trades.map(({ tradeId, mark, natural, profitNow, spot, exit, newWarnings, problem: why }) =>
    ({ tradeId, mark, natural, profitNow, spot, exit, newWarnings, ...(why ? { problem: why } : {}) })),
  ...(chart?.problem ? { chartProblem: chart.problem } : {}), closes, tell,
  next: nextStep({ settings, run, runId, count: Number(count), now, day, watching: trades.filter((item, i) => !day.open[i].blocked && !closes.some(close => close.tradeId === item.tradeId)), reported: await readJson(join(day.folder, 'report.json'), null) }) };
}

/** Another check in this same run, the day's report, or stop and leave it to the next scheduled run. */
function nextStep({ settings, run, runId, count, now, day, watching, reported }) {
  // A trade that was only blocked is never worth extra checks.
  const wanted = watching.some(item => item.closeWatch) ? Math.max(settings.closeWatchChecksPerRun, settings.checksPerRun) : settings.checksPerRun;
  const wait = settings.secondsBetweenChecks;
  // End before the next scheduled run is due, so runs don't pile up.
  if (watching.length && count < wanted && now + wait * 1000 - Date.parse(run.at) < settings.scheduleMinutes * 60_000) {
    const open = day.open.filter(trade => watching.some(item => item.tradeId === trade.id));
    return { do: 'CHECK_AGAIN', waitSeconds: wait, capture: captureStep(`${runId}-${count + 1}`, open, false, day.date) };
  }
  // Put spreads stay open overnight, so the day's report can't wait for every trade to close.
  return { do: day.minutesLeft <= settings.reportMinutesBeforeClose && !reported ? 'REPORT' : 'STOP' };
}

/** Saves what Grok's usage page shows, so the report can say what a day of checking used. */
export async function recordUsage({ root, percent, now }) {
  const value = Number(percent);
  if (String(percent ?? '').trim() === '' || !Number.isFinite(value) || value < 0) throw new Error('Give the usage number Mathew typed, such as 37');
  const { folder } = await today(root, now);
  await appendJsonLine(logPath(folder, 'usage'), { at: iso(now), percent: value });
  return { saved: value };
}

/** The day's report on every trade that was open today. Saved near the close, or once every trade has closed. */
export async function makeReport({ root, settings, now }) {
  const day = await today(root, now);
  const exits = (await Promise.all(day.trades.map(trade => readJson(exitPath(root, trade), null)))).filter(Boolean);
  const report = dayReport({ ...day, exits, usage: await readLines(logPath(day.folder, 'usage')), now, scheduleMinutes: settings.scheduleMinutes,
    watchFrom: now - (day.minutes - minutesOf(settings.firstCheck)) * 60_000 });
  const finished = !day.open.length || day.minutesLeft <= settings.reportMinutesBeforeClose;
  if (finished && day.trades.length) await writeJsonAtomic(join(day.folder, 'report.json'), { ...report, savedAt: iso(now) });
  // A put spread that may stay open overnight is not late.
  const late = day.open.filter(trade => !trade.blocked && Date.parse(trade.closeBy) <= now);
  return { ...report, finished, notClosed: [...day.expired, ...late.map(trade => trade.id)] };
}

/** Every finished paper trade so far, by strategy and by the TA signals it was opened on. */
export const scorecard = async ({ root }) => buildScorecard([...await readTrades(root), ...await readBlocked(root)]);
