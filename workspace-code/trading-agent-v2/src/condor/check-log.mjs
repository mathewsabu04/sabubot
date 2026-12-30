/**
 * When the Tracker's checks really ran. Each run and each check adds one line to a file in
 * state/condor/<date>/tracker/, stamped with the computer's clock, never with a time an agent typed.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function readLines(path) {
  try {
    return (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export const logPath = (folder, name) => join(folder, `${name}.jsonl`);
const minutes = ms => Number((ms / 60_000).toFixed(1));
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
};

/**
 * How well one trade was watched: the gaps from its opening, through every check that got a
 * price, to its close. A check without a price doesn't count as watching.
 */
export function watchGaps({ openedAt, endedAt, checks }) {
  const start = Date.parse(openedAt);
  const end = Date.parse(endedAt);
  const times = checks.filter(check => check.mark !== null).map(check => Date.parse(check.at))
    .filter(at => at >= start && at <= end).sort((a, b) => a - b);
  const points = [start, ...times, end];
  const gaps = points.slice(1).map((at, i) => ({ from: points[i], ms: at - points[i] }));
  const longest = gaps.reduce((best, gap) => (gap.ms > best.ms ? gap : best), { from: start, ms: 0 });
  const between = times.slice(1).map((at, i) => at - times[i]);
  return { pricedChecks: times.length, failedChecks: checks.filter(check => check.mark === null).length,
    typicalMinutes: between.length ? minutes(median(between)) : null,
    longestMinutes: minutes(longest.ms), longestFrom: new Date(longest.from).toISOString() };
}

/** The day's report: how often the checks ran, what late checks cost, and which warnings came first. */
export function dayReport({ date, trades, runs, checks, exits, usage, now, scheduleMinutes, watchFrom }) {
  const perTrade = trades.map(trade => {
    const mine = checks.flatMap(check => check.trades.filter(item => item.tradeId === trade.id).map(item => ({ ...item, at: check.at })));
    const exit = exits.find(item => item.tradeId === trade.id) ?? null;
    const endedAt = exit?.at ?? trade.exit?.closedAt ?? new Date(now).toISOString();
    const lastPriced = mine.filter(item => item.mark !== null).at(-1);
    return {
      tradeId: trade.id, strategy: trade.strategy, real: Boolean(trade.real), blocked: Boolean(trade.blocked),
      // Only today's market time counts for a trade held overnight.
      ...watchGaps({ openedAt: new Date(Math.max(Date.parse(trade.openedAt), watchFrom)).toISOString(), endedAt, checks: mine }),
      exit: exit && { reason: exit.reason, at: exit.at, mark: exit.mark },
      // How far past the loss exit the price already was when a check first saw it.
      pastStopDollars: exit?.reason === 'STOP_LOSS' ? Number(((exit.mark - trade.stop) * 100 * (trade.quantity ?? 1)).toFixed(2)) : null,
      profit: trade.exit?.profit ?? null, profitNow: trade.exit ? null : lastPriced?.profitNow ?? null,
      warnings: mine.flatMap(item => item.newWarnings.map(warning => ({ ...warning, seenAt: item.at, markThen: item.mark })))
    };
  });
  const starts = runs.map(run => Date.parse(run.at)).sort((a, b) => a - b);
  const slot = scheduleMinutes * 60_000;
  const wanted = starts.length ? Math.floor(starts.at(-1) / slot) - Math.floor(starts[0] / slot) + 1 : 0;
  const working = runs.reduce((sum, run) => {
    const last = checks.filter(check => check.runId === run.runId).at(-1);
    return sum + (last ? Date.parse(last.at) - Date.parse(run.at) : 0);
  }, 0);
  const readings = usage.filter(item => Number.isFinite(item.percent));
  const report = {
    date,
    runs: { total: runs.length, scheduledSlots: wanted, slotsWithNoRun: wanted - new Set(starts.map(at => Math.floor(at / slot))).size,
      nothingToDo: runs.filter(run => run.do === 'STOP').length, minutesWorking: minutes(working) },
    checks: checks.length, trades: perTrade,
    usage: readings.length > 1 ? { from: readings[0].percent, to: readings.at(-1).percent,
      used: Number((readings.at(-1).percent - readings[0].percent).toFixed(2)) } : null
  };
  return { ...report, lines: reportLines(report) };
}

/** The report in plain words, ready to send as it is. */
function reportLines({ runs, checks, trades, usage }) {
  const taken = trades.filter(trade => !trade.blocked);
  const nameOf = trade => `${trade.real ? 'REAL MONEY ' : ''}${trade.tradeId}`;
  const closest = taken.filter(trade => trade.typicalMinutes !== null);
  const dollars = value => `${value < 0 ? '-' : '+'}$${Math.abs(value).toFixed(2)}`;
  return [
    ...taken.filter(trade => trade.real && trade.profit !== null).map(trade => `${nameOf(trade)}: closed, ${dollars(trade.profit)}.`),
    ...taken.filter(trade => trade.profitNow !== null).map(trade => `${nameOf(trade)}: still open, ${dollars(trade.profitNow)} if closed at the last check.`),
    `Watching: ${checks} price checks in ${runs.total} runs, ${runs.minutesWorking} minutes of work. ${runs.slotsWithNoRun} of ${runs.scheduledSlots} scheduled times had no run.`,
    ...closest.map(trade => `${nameOf(trade)}: usually checked every ${trade.typicalMinutes} minutes, longest wait ${trade.longestMinutes} minutes${trade.failedChecks ? `, ${trade.failedChecks} checks had no price` : ''}.`),
    ...taken.filter(trade => trade.pastStopDollars !== null).map(trade =>
      `${nameOf(trade)}: the price was already $${trade.pastStopDollars.toFixed(2)} past the loss exit when a check first saw it.`),
    ...taken.filter(trade => trade.warnings.length).map(trade =>
      `${nameOf(trade)}: ${trade.warnings.length} warning${trade.warnings.length > 1 ? 's' : ''} today (${[...new Set(trade.warnings.map(item => item.code))].join(', ')}).`),
    usage ? `Grok usage went from ${usage.from} to ${usage.to}, ${usage.used} for the day, counting anything else you ran.` : 'Grok usage: not recorded today.'
  ];
}
