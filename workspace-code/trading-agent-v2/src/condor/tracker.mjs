/**
 * Runs the Tracker's checks for today's paper condors and keeps their records in
 * state/condor/<date>/tracker/: runs.jsonl, checks.jsonl, usage.jsonl, exits/<trade-id>.json and
 * report.json. Every time here comes from the computer's clock. No command can send an order.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { appendJsonLine, readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { buildSnapshot, capturePath, closeMinute, easternClock, isSession, readRawCapture, records, sessionBefore } from '../swing/robinhood-raw.mjs';
import { createSnapshotBroker } from '../swing/snapshot.mjs';
import { LEG_ROLES } from './action-rules.mjs';
import { readTrades } from './action-trades.mjs';
import { dayReport, logPath, readLines } from './check-log.mjs';
import { dailyDir } from './daily-result.mjs';
import { checkCondor, emaCrossovers } from './price-check.mjs';

const RUN_ID = /^tracker-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const iso = ms => new Date(ms).toISOString();
const minutesSince = (from, now) => Math.round((now - Date.parse(from)) / 60_000);

export function validateSettings(settings) {
  for (const key of ['scheduleMinutes', 'secondsBetweenChecks', 'checksPerRun', 'closeWatchChecksPerRun', 'closeWatchStopShare',
    'nearStrikePercent', 'chartEveryMinutes', 'tellAfterMinutesUnwatched']) {
    if (!(Number.isFinite(settings?.[key]) && settings[key] > 0)) throw new Error(`config/condor-tracker.json: ${key} must be a number above 0`);
  }
  if (settings.scheduleMinutes < 5) throw new Error('config/condor-tracker.json: Grok Bot runs a schedule at most every 5 minutes; raise checksPerRun to check more often');
  return settings;
}

async function today(root, now) {
  const { date, minutes } = easternClock(now);
  const folder = join(dailyDir(root, date), 'tracker');
  const [all, runs, checks] = await Promise.all([readTrades(root), readLines(logPath(folder, 'runs')), readLines(logPath(folder, 'checks'))]);
  const trades = all.filter(trade => trade.date === date);
  return { date, minutes, folder, runs, checks, trades, open: trades.filter(trade => !trade.exit),
    marketOpen: isSession(date) && minutes >= 570 && minutes < closeMinute(date) };
}

/** What the agent has to fetch for one check. */
function captureStep(captureId, open, chart, date) {
  const symbols = [...new Set(open.map(trade => trade.symbol))];
  return {
    captureId, get_equity_quotes: { symbols },
    get_option_quotes: { instrument_ids: [...new Set(open.flatMap(trade => LEG_ROLES.map(role => trade.legs[role].instrumentId)))] },
    ...(chart ? { chart: { captureId: `${captureId}-chart`,
      get_equity_historicals: { symbols, interval: '5minute', bounds: 'regular', start_time: `${sessionBefore(date)}T14:30:00Z` } } } : {})
  };
}

/** The first command of every scheduled run: records that it ran and says what to do. */
export async function startRun({ root, settings, now }) {
  const day = await today(root, now);
  const reported = await readJson(join(day.folder, 'report.json'), null);
  const last = day.checks.at(-1);
  let plan;
  if (!day.trades.length) plan = { do: 'STOP', why: day.marketOpen ? 'No condor has been opened today' : 'The market is closed' };
  else if (!day.open.length || !day.marketOpen) plan = reported ? { do: 'STOP', why: 'Today is finished' } : { do: 'REPORT' };
  else if (last && now - Date.parse(last.at) < settings.secondsBetweenChecks * 500) plan = { do: 'STOP', why: 'Another run checked a moment ago' };
  else plan = { do: 'CAPTURE' };
  const runId = `tracker-${iso(now).replace(/[:.]/g, '-')}`;
  await appendJsonLine(logPath(day.folder, 'runs'), { runId, at: iso(now), do: plan.do });
  if (plan.do !== 'CAPTURE') return { runId, ...plan };
  const lastChart = day.checks.filter(check => check.chart).at(-1);
  const chart = !lastChart || now - Date.parse(lastChart.at) >= settings.chartEveryMinutes * 60_000;
  return { runId, ...plan, capture: captureStep(`${runId}-1`, day.open, chart, day.date) };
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
    return { crosses: Object.fromEntries([...new Set(day.open.map(trade => trade.symbol))].map(symbol =>
      [symbol, emaCrossovers({ bars: fiveMinuteBars(files, symbol), since: lastChart ? Date.parse(lastChart.at) : 0, now })])) };
  } catch (error) {
    return { problem: error.message };
  }
}

/** Writes an exit once. A later check returns the first one, so its reason and time never change. */
async function recordExit(folder, exit) {
  const path = join(folder, 'exits', `${exit.tradeId}.json`);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, `${JSON.stringify(exit, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    return exit;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return readJson(path);
  }
}

/** Checks every open condor against one capture, records it, and says which to close and what to do next. */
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
    const result = checkCondor({ trade, config, settings, now, minutesLeft: closeMinute(day.date) - day.minutes,
      options: broker ? await broker.chain(trade.symbol, trade.expiration) : [],
      quote: broker ? (await broker.quotes(trade.symbol))[0] : null });
    if (problem) result.problem = problem;
    const before = day.checks.flatMap(check => check.trades).filter(item => item.tradeId === trade.id).at(-1);
    const crosses = (chart?.crosses?.[trade.symbol] ?? []).filter(cross => Date.parse(cross.at) > Date.parse(trade.openedAt));
    result.newWarnings = [...result.warnings.filter(code => !before?.warnings.includes(code)).map(code => ({ code })), ...crosses];
    trades.push(result);
  }
  await appendJsonLine(logPath(day.folder, 'checks'), { at: iso(now), runId, captureId, chart: Boolean(chart?.crosses),
    ...(chart?.problem ? { chartProblem: chart.problem } : {}), trades });

  const closes = [];
  const tell = [];
  for (const [i, item] of trades.entries()) {
    const trade = day.open[i];
    const saved = await readJson(join(day.folder, 'exits', `${trade.id}.json`), null);
    if (item.exit || saved) {
      const exit = saved ?? await recordExit(day.folder, { tradeId: trade.id, reason: item.exit, at: iso(now), captureId,
        spot: item.spot, mark: item.mark, natural: item.natural });
      closes.push({ tradeId: trade.id, message: `Close ${trade.id}: ${exit.reason}` });
      if (minutesSince(exit.at, now) >= 10) tell.push(`${trade.id} should have closed ${minutesSince(exit.at, now)} minutes ago (${exit.reason}) and is still open. Check Trading Action.`);
      continue;
    }
    const priced = day.checks.filter(check => check.trades.some(entry => entry.tradeId === trade.id && entry.mark !== null)).at(-1);
    const unwatched = minutesSince(priced?.at ?? trade.openedAt, now);
    if (unwatched >= settings.tellAfterMinutesUnwatched) {
      tell.push(item.mark === null ? `${trade.id} has had no price for ${unwatched} minutes, so its loss exit is not being watched: ${item.problem}`
        : `${trade.id} went ${unwatched} minutes without a price check. It is being watched again.`);
    }
  }
  return { checkedAt: iso(now), trades: trades.map(({ tradeId, mark, natural, profitNow, spot, exit, newWarnings, problem: why }) =>
    ({ tradeId, mark, natural, profitNow, spot, exit, newWarnings, ...(why ? { problem: why } : {}) })),
  ...(chart?.problem ? { chartProblem: chart.problem } : {}), closes, tell,
  next: nextStep({ settings, run, runId, count: Number(count), now, day, watching: trades.filter(item => !item.exit && !closes.some(close => close.tradeId === item.tradeId)) }) };
}

/** Another check in this same run, or stop and leave it to the next scheduled one. */
function nextStep({ settings, run, runId, count, now, day, watching }) {
  if (!watching.length) return { do: 'STOP' };
  const wanted = watching.some(item => item.closeWatch) ? Math.max(settings.closeWatchChecksPerRun, settings.checksPerRun) : settings.checksPerRun;
  const wait = settings.secondsBetweenChecks;
  // End before the next scheduled run is due, so runs don't pile up.
  if (count >= wanted || now + wait * 1000 - Date.parse(run.at) >= settings.scheduleMinutes * 60_000) return { do: 'STOP' };
  const open = day.open.filter(trade => watching.some(item => item.tradeId === trade.id));
  return { do: 'CHECK_AGAIN', waitSeconds: wait, capture: captureStep(`${runId}-${count + 1}`, open, false, day.date) };
}

/** Saves what Grok's usage page shows, so the report can say what a day of checking used. */
export async function recordUsage({ root, percent, now }) {
  const value = Number(percent);
  if (String(percent ?? '').trim() === '' || !Number.isFinite(value) || value < 0) throw new Error('Give the usage number Mathew typed, such as 37');
  const { folder } = await today(root, now);
  await appendJsonLine(logPath(folder, 'usage'), { at: iso(now), percent: value });
  return { saved: value };
}

/** The day's watching report. Saved once every trade is closed or the market is. */
export async function makeReport({ root, settings, now }) {
  const day = await today(root, now);
  const exits = (await Promise.all(day.trades.map(trade => readJson(join(day.folder, 'exits', `${trade.id}.json`), null)))).filter(Boolean);
  const report = dayReport({ ...day, exits, usage: await readLines(logPath(day.folder, 'usage')), now, scheduleMinutes: settings.scheduleMinutes });
  const finished = !day.open.length || !day.marketOpen;
  if (finished && day.trades.length) await writeJsonAtomic(join(day.folder, 'report.json'), { ...report, savedAt: iso(now) });
  return { ...report, finished, notClosed: day.open.map(trade => trade.id) };
}
