/**
 * Paper condor records in state/condor/<date>/trades/. A trade's entry file is written once and
 * never changed; its result is a second file beside it. Both are created with "wx", so a repeated
 * or overlapping run can't open or close the same trade twice. No order is ever sent anywhere.
 */
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { dailyDir } from './daily-result.mjs';
import { reason } from './action-gate.mjs';
import { LEG_ROLES, feesFor, maxLoss, profit, valueAtExpiration } from './action-rules.mjs';

const isDate = name => /^\d{4}-\d{2}-\d{2}$/.test(name);
const round = value => Math.round(value * 100) / 100;
const sum = list => round(list.reduce((total, value) => total + value, 0));
const list = path => readdir(path).catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});

export const tradesDir = (root, date) => join(dailyDir(root, date), 'trades');
export const tradeId = (date, symbol, variant) => `${date}-${symbol}-${variant}`;

/** Every paper trade ever opened, with its `exit` (null while open), oldest first. */
export async function readTrades(root) {
  const trades = [];
  for (const date of (await list(join(root, 'state/condor'))).filter(isDate).sort()) {
    const dir = tradesDir(root, date);
    for (const name of (await list(dir)).filter(item => item.endsWith('.entry.json')).sort()) {
      const trade = await readJson(join(dir, name));
      trades.push({ ...trade, exit: await readJson(join(dir, name.replace('.entry.json', '.exit.json')), null) });
    }
  }
  return trades;
}

async function writeOnce(path, value, message) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 }).catch(error => {
    if (error.code === 'EEXIST') throw new Error(message);
    throw error;
  });
}

/** The Monday of a date's week, as YYYY-MM-DD. */
export function weekOf(date) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

/** One version's result so far: finished trades at their result, unfinished ones at their full loss. */
const worstCase = trades => sum(trades.map(trade => (trade.exit ? trade.exit.profit : -maxLoss(trade))));

/**
 * Each version is held to Mathew's limits on its own, because only one of them would ever trade
 * real money. A new trade fits only if losing all of it, on top of what is lost or still at risk,
 * stays inside the limit.
 */
export function limitProblem({ trades, trade, config }) {
  const same = trades.filter(item => item.variant === trade.variant);
  const checks = [['daily', config.dailyLossLimit, same.filter(item => item.date === trade.date)],
    ['weekly', config.weeklyLossLimit, same.filter(item => weekOf(item.date) === weekOf(trade.date))]];
  for (const [name, limit, group] of checks) {
    if (limit === null) continue;
    const loss = round(maxLoss(trade) - worstCase(group));
    if (loss > limit) return reason(`${name.toUpperCase()}_LIMIT`, `A full loss would make it $${loss} lost, over the $${limit} ${name} limit`);
  }
  return null;
}

/** The entry record for a picked condor. `order` is the one four-option order it stands for. */
export function buildTrade({ picked, symbol, date, variant, config, gate, snapshotPath, snapshotAt, now }) {
  const legs = Object.fromEntries(LEG_ROLES.map(role => {
    const option = picked.legs[role];
    return [role, { contract: option.symbol, instrumentId: option.robinhoodInstrumentId, strike: option.strike,
      side: role.startsWith('short') ? 'sell' : 'buy',
      bid: option.bid, ask: option.ask, delta: option.greeks?.delta ?? null }];
  }));
  const trade = {
    schemaVersion: 1, paper: true, id: tradeId(date, symbol, variant.id), date, expiration: date, symbol, variant: variant.id,
    targetDelta: variant.targetDelta, openedAt: new Date(now).toISOString(), snapshot: snapshotPath, snapshotAt,
    price: picked.price, support: gate.support, resistance: gate.resistance, quantity: config.contracts, width: config.width,
    legs, credit: picked.prices.credit, mid: picked.prices.mid, takeProfit: picked.takeProfit, stop: picked.stop,
    stopMultiple: variant.stopMultiple, fees: { open: feesFor(config, 4), close: feesFor(config, 4) },
    order: { paper: true, direction: 'credit', type: 'limit', price: picked.prices.credit.toFixed(2), quantity: String(config.contracts),
      legs: Object.values(legs).map(({ instrumentId, side }) => ({ option_id: instrumentId, side, position_effect: 'open', ratio_quantity: 1 })) }
  };
  return { ...trade, maxLoss: maxLoss(trade), maxGain: profit(trade, 0, 0) };
}

export const saveEntry = (root, trade) => writeOnce(join(tradesDir(root, trade.date), `${trade.id}.entry.json`), trade,
  `${trade.id} already has a paper trade`);

const TRACKER_REASONS = ['TAKE_PROFIT', 'STOP_LOSS', 'TIME'];

/** The exit the Tracker already saw for this trade, or null. */
export async function trackerExit(root, trade) {
  const seen = await readJson(join(dailyDir(root, trade.date), 'tracker/exits', `${trade.id}.json`), null);
  if (!seen) return null;
  if (seen.tradeId !== trade.id || !TRACKER_REASONS.includes(seen.reason)) throw new Error(`The Tracker's exit file for ${trade.id} is not valid`);
  return seen;
}

/** Saves a trade's result. `debit` is what buying it back cost, or its value at expiration. */
export async function saveExit({ root, trade, debit, reasons, closeFees = trade.fees.close, details = {}, now }) {
  const exit = { schemaVersion: 1, paper: true, tradeId: trade.id, closedAt: new Date(now).toISOString(), debit, reasons,
    fees: round(trade.fees.open + closeFees), profit: profit(trade, debit, closeFees), ...details };
  await writeOnce(join(tradesDir(root, trade.date), `${trade.id}.exit.json`), exit, `${trade.id} is already closed`);
  return exit;
}

/** The result of a trade nobody closed before the market did, from that day's closing price. */
export function settlement(trade, history) {
  const bar = (history?.[trade.symbol] ?? []).find(item => item.date === trade.date);
  if (!bar) throw new Error(`The snapshot has no ${trade.symbol} closing price for ${trade.date}. Save get_equity_historicals (daily) in the capture`);
  return { debit: valueAtExpiration(trade, bar.close), closingPrice: bar.close };
}

/** Each version's results, kept apart, against Mathew's limits. */
export function summarize({ trades, config, today }) {
  return config.variants.map(variant => {
    const own = trades.filter(trade => trade.variant === variant.id);
    const done = own.filter(trade => trade.exit);
    const profits = done.map(trade => trade.exit.profit);
    const totals = keyOf => {
      const groups = new Map();
      for (const trade of done) groups.set(keyOf(trade.date), round((groups.get(keyOf(trade.date)) ?? 0) + trade.exit.profit));
      return [...groups].map(([date, total]) => ({ date, total })).sort((a, b) => a.total - b.total);
    };
    const days = totals(date => date);
    const weeks = totals(weekOf);
    const wins = profits.filter(value => value > 0);
    const losses = profits.filter(value => value <= 0);
    return {
      variant: variant.id, targetDelta: variant.targetDelta, stopMultiple: variant.stopMultiple,
      finished: done.length, open: own.filter(trade => !trade.exit && trade.date === today).map(trade => trade.id),
      notClosed: own.filter(trade => !trade.exit && trade.date < today).map(trade => trade.id),
      wins: wins.length, losses: losses.length, winRate: done.length ? round(wins.length / done.length) : null,
      averageWin: wins.length ? round(sum(wins) / wins.length) : null, averageLoss: losses.length ? round(sum(losses) / losses.length) : null,
      total: sum(profits), today: sum(done.filter(trade => trade.date === today).map(trade => trade.exit.profit)),
      thisWeek: sum(done.filter(trade => weekOf(trade.date) === weekOf(today)).map(trade => trade.exit.profit)),
      worstDay: days[0] ?? null, worstWeek: weeks[0] ?? null,
      daysPastDailyLimit: days.filter(day => day.total < -config.dailyLossLimit).length,
      weeksPastWeeklyLimit: config.weeklyLossLimit === null ? null : weeks.filter(week => week.total < -config.weeklyLossLimit).length
    };
  });
}
