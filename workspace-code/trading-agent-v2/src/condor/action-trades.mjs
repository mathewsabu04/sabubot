/**
 * Paper trade records. A trade opened on <date> is saved in state/condor/<date>/trades/, whatever
 * day it closes. One that Mathew's limits stopped is saved the same way in <date>/blocked/, so the
 * Tracker can follow how it would have done. The entry file is written once and never changed; the
 * result is a second file beside it. Both are created with "wx", so a repeated or overlapping run
 * can't open or close the same trade twice. No order is ever sent anywhere.
 */
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { easternDate } from '../swing/robinhood-raw.mjs';
import { dailyDir } from './daily-result.mjs';
import { reason } from './action-gate.mjs';
import { LEG_ROLES, STRATEGIES, closeByFor, feesFor, maxLoss, profit, rolesOf, rulesFor, scoredApart, valueAtExpiration } from './action-rules.mjs';

const isDate = name => /^\d{4}-\d{2}-\d{2}$/.test(name);
const round = value => Math.round(value * 100) / 100;
const sum = list => round(list.reduce((total, value) => total + value, 0));
const list = path => readdir(path).catch(error => {
  if (error.code === 'ENOENT') return [];
  throw error;
});

export const tradesDir = (root, date) => join(dailyDir(root, date), 'trades');
export const blockedDir = (root, date) => join(dailyDir(root, date), 'blocked');
const dirOf = (root, trade) => (trade.blocked ? blockedDir : tradesDir)(root, trade.date);

async function readAll(root, folder) {
  const trades = [];
  for (const date of (await list(join(root, 'state/condor'))).filter(isDate).sort()) {
    const dir = folder(root, date);
    for (const name of (await list(dir)).filter(item => item.endsWith('.entry.json')).sort()) {
      const trade = await readJson(join(dir, name));
      trades.push({ ...trade, exit: await readJson(join(dir, name.replace('.entry.json', '.exit.json')), null) });
    }
  }
  return trades;
}

/** Every paper trade ever opened, with its `exit` (null while open), oldest first. */
export const readTrades = root => readAll(root, tradesDir);
/** Every trade a limit stopped, in the same shape. They count toward no limit and no result. */
export const readBlocked = root => readAll(root, blockedDir);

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

/**
 * Mathew's weekly limit (2026-12-30): what was lost this week, plus everything the open trades of
 * both strategies can still lose. A loss counts in the week the trade closed. A trade that closes
 * early frees its room. Wins don't add room, so the limit is on what is lost, not on the net.
 *
 * Copies of one condor (the profit tests) would be one trade with real money, so a group counts
 * once, at its worst copy.
 */
export function weekStatus({ trades, config, date }) {
  const groups = new Map();
  for (const trade of trades) {
    const closed = trade.exit;
    const lost = closed && weekOf(easternDate(Date.parse(closed.closedAt))) === weekOf(date) ? Math.max(0, -closed.profit) : 0;
    const item = { atRisk: closed ? 0 : maxLoss(trade), lost };
    const worst = groups.get(trade.group);
    if (!worst || item.atRisk + item.lost > worst.atRisk + worst.lost) groups.set(trade.group, item);
  }
  const all = [...groups.values()];
  const lost = sum(all.map(item => item.lost));
  const atRisk = sum(all.map(item => item.atRisk));
  return {
    weekOf: weekOf(date), limit: config.weeklyLossLimit, lost, atRisk, room: round(config.weeklyLossLimit - lost - atRisk),
    openPutSpreads: trades.filter(trade => trade.strategy === 'put_spread' && !trade.exit).length, maxOpenPutSpreads: config.putSpread.maxOpen
  };
}

/** Why a limit stops this trade, or null. A second copy of a condor already counted adds nothing. */
export function limitProblem({ trades, trade, config, date }) {
  const before = weekStatus({ trades, config, date });
  if (trade.strategy === 'put_spread' && before.openPutSpreads >= config.putSpread.maxOpen) {
    return reason('MAX_OPEN', `${before.openPutSpreads} put spreads are already open, and ${config.putSpread.maxOpen} is the most`);
  }
  const after = weekStatus({ trades: [...trades, { ...trade, exit: null }], config, date });
  if (after.room < 0) {
    return reason('WEEKLY_LIMIT', `$${before.lost} lost this week and $${before.atRisk} at risk in open trades leave $${before.room} of the $${before.limit} weekly limit. This trade can lose $${trade.maxLoss}`);
  }
  return null;
}

/** The entry record for a picked trade. `order` is the one order, of two or four options, it stands for. */
export function buildTrade({ strategy, picked, symbol, date, variant, config, gate, snapshotPath, snapshotAt, now }) {
  const legs = Object.fromEntries(LEG_ROLES.filter(role => picked.legs[role]).map(role => {
    const option = picked.legs[role];
    return [role, { contract: option.symbol, instrumentId: option.robinhoodInstrumentId, strike: option.strike,
      side: role.startsWith('short') ? 'sell' : 'buy', bid: option.bid, ask: option.ask, delta: option.greeks?.delta ?? null }];
  }));
  const expiration = picked.expiration ?? date;
  const group = `${date}-${symbol}-${strategy}`;
  const count = rolesOf(legs).length;
  const trade = {
    schemaVersion: 2, paper: true, id: variant.id === 'main' ? group : `${group}-${variant.id}`, group, strategy, date, expiration,
    closeBy: closeByFor({ strategy, expiration, config }), symbol, variant: variant.id,
    openedAt: new Date(now).toISOString(), checksBefore: gate.checksBefore ?? null, snapshot: snapshotPath, snapshotAt,
    price: picked.price, support: gate.support, resistance: gate.resistance ?? null, expectedMove: gate.expectedMove ?? null, signals: gate.signals ?? {},
    quantity: config.contracts, width: config.width,
    legs, credit: picked.prices.credit, mid: picked.prices.mid, takeProfit: picked.takeProfit, stop: picked.stop,
    takeProfitFraction: variant.takeProfitFraction, stopMultiple: variant.stopMultiple,
    fees: { open: feesFor(config, count), close: feesFor(config, count) },
    order: { paper: true, direction: 'credit', type: 'limit', price: picked.prices.credit.toFixed(2), quantity: String(config.contracts),
      legs: Object.values(legs).map(({ instrumentId, side }) => ({ option_id: instrumentId, side, position_effect: 'open', ratio_quantity: 1 })) },
    blocked: false, blockedBy: null
  };
  return { ...trade, maxLoss: maxLoss(trade), maxGain: profit(trade, 0, 0) };
}

export const saveEntry = (root, trade) => writeOnce(join(dirOf(root, trade), `${trade.id}.entry.json`), trade,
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
  await writeOnce(join(dirOf(root, trade), `${trade.id}.exit.json`), exit, `${trade.id} is already closed`);
  return exit;
}

/** The result of a trade nobody closed before it expired, from that day's closing price. */
export function settlement(trade, history) {
  const bar = (history?.[trade.symbol] ?? []).find(item => item.date === trade.expiration);
  if (!bar) throw new Error(`The snapshot has no ${trade.symbol} closing price for ${trade.expiration}. Save get_equity_historicals (daily) in the capture`);
  return { debit: valueAtExpiration(trade, bar.close), closingPrice: bar.close };
}

function totals(trades) {
  const profits = trades.filter(trade => trade.exit).map(trade => trade.exit.profit);
  const wins = profits.filter(value => value > 0);
  const losses = profits.filter(value => value <= 0);
  const average = values => (values.length ? round(sum(values) / values.length) : null);
  return { finished: profits.length, open: trades.filter(trade => !trade.exit).map(trade => trade.id), wins: wins.length, losses: losses.length,
    averageWin: average(wins), averageLoss: average(losses), total: sum(profits) };
}

/** Each strategy and version on its own, and each ticker in scoreApart on its own too, with the trades a limit stopped kept apart. */
export function summarize({ trades, blocked, config }) {
  const apart = scoredApart(config);
  const groups = [config.symbols.filter(symbol => !apart.includes(symbol)), ...apart.map(symbol => [symbol])];
  return groups.flatMap(symbols => STRATEGIES.flatMap(strategy => rulesFor(config, strategy).variants.map(variant => {
    const own = items => items.filter(trade => symbols.includes(trade.symbol) && trade.strategy === strategy && trade.variant === variant.id);
    return { symbols, strategy, variant: variant.id, ...totals(own(trades)), blocked: totals(own(blocked)) };
  })));
}
