#!/usr/bin/env node
/**
 * Put credit spreads and same-day iron condors, on paper. Fixed rules pick the strikes and decide
 * every exit; no command here sends an order. See grok-bot/action.md for when each one runs.
 */
import { join, resolve } from 'node:path';
import { dailyDir } from './condor/daily-result.mjs';
import { readGates, reason } from './condor/action-gate.mjs';
import { STRATEGIES, exitSignal, expirationRange, minutesOf, pickCondor, pickPutSpread, rulesFor, validateConfig } from './condor/action-rules.mjs';
import { buildTrade, limitProblem, readBlocked, readTrades, saveEntry, saveExit, settlement, summarize, trackerExit, weekStatus } from './condor/action-trades.mjs';
import { appendJsonLine, readJson } from './storage/json-files.mjs';
import { closeMinute, easternClock, isSession, buildSnapshot, verifiedSnapshot } from './swing/robinhood-raw.mjs';
import { createSnapshotBroker } from './swing/snapshot.mjs';

const root = process.cwd();
const now = Date.now();
const { date, minutes } = easternClock(now);
const USAGE = `Use one of:
  ready                              today's go or skip for each trade and symbol, and the room left this week
  snapshot <capture-id>              build a snapshot from saved Robinhood replies
  open <put_spread|condor> <SYMBOL> --snapshot <file>   open that paper trade, every version of it
  check --snapshot <file>            what each open trade should do now (changes nothing)
  close <trade-id> --snapshot <file> [--asked]   close a trade when an exit rule or Mathew says so
  settle <trade-id> --snapshot <file>            finish a trade that was still open when it expired
  results                            results by trade and version, and the weekly limit`;

function parse(argv) {
  const rest = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--asked') flags.asked = true;
    else if (argv[i] === '--snapshot') {
      flags.snapshot = argv[i += 1];
      if (!flags.snapshot || flags.snapshot.startsWith('--')) throw new Error('--snapshot needs a file');
    } else if (argv[i].startsWith('--')) throw new Error(`Unknown option ${argv[i]}\n${USAGE}`);
    else rest.push(argv[i]);
  }
  return { command: rest[0], args: rest.slice(1), flags };
}

async function market(path) {
  if (!path) throw new Error('Pass --snapshot <file>, built from fresh Robinhood replies');
  const saved = await readJson(resolve(path));
  if (!saved) throw new Error(`Snapshot not found: ${path}`);
  const snapshot = await verifiedSnapshot({ root, snapshot: saved });
  const broker = createSnapshotBroker(snapshot, now);
  return {
    snapshot,
    at: broker.capturedAt,
    quote: async symbol => (await broker.quotes(symbol)).find(item => item.symbol === symbol),
    options: async (symbol, expiration) => (expiration ? broker.chain(symbol, expiration)
      : (await Promise.all([...new Set(snapshot.options.map(option => option.expiration))].map(day => broker.chain(symbol, day)))).flat())
  };
}

const marketOpen = () => isSession(date) && minutes >= 570 && minutes < closeMinute(date);

/** Why nothing may be opened at this moment, or null. */
function timingProblem(config) {
  if (!isSession(date)) return reason('NO_SESSION', `The market is closed on ${date}`);
  const { from, to } = config.entryWindow;
  if (minutes < minutesOf(from) || minutes > minutesOf(to)) return reason('OUTSIDE_ENTRY_TIME', `New trades open only from ${from} to ${to} Eastern`);
  return null;
}

async function ready(config) {
  const timing = timingProblem(config);
  const gates = Object.fromEntries(await Promise.all(STRATEGIES.map(async strategy =>
    [strategy, await readGates({ root, strategy, symbols: config.symbols, now })])));
  return { date, paper: true, canOpenNow: !timing, ...(timing ? { timing } : {}), ...gates,
    putSpreadExpiration: expirationRange(date, config), limits: weekStatus({ trades: await readTrades(root), config, date }) };
}

const PICK = { condor: pickCondor, put_spread: pickPutSpread };

/** Tries every version of one trade. One that only a limit stops is saved as blocked, to follow. */
async function openTrades(config, strategy, symbol, flags) {
  if (!STRATEGIES.includes(strategy)) throw new Error(`Name the trade first: ${STRATEGIES.join(' or ')}`);
  if (!config.symbols.includes(symbol)) throw new Error(`Name one of ${config.symbols.join(', ')}`);
  const gate = (await readGates({ root, strategy, symbols: [symbol], now }))[symbol];
  const timing = timingProblem(config);
  const stop = [...(timing ? [timing] : []), ...gate.reasons];
  const feed = stop.length ? null : await market(flags.snapshot);
  const results = [];
  for (const variant of rulesFor(config, strategy).variants) {
    // Read again each time, so a trade saved a moment ago counts.
    const [trades, blocked] = await Promise.all([readTrades(root), readBlocked(root)]);
    const existing = [...trades, ...blocked].find(trade => trade.date === date && trade.strategy === strategy && trade.symbol === symbol && trade.variant === variant.id);
    let outcome;
    if (existing) {
      outcome = { decision: 'SKIP', reasons: [reason('ALREADY_TRADED', `${existing.id} was already ${existing.blocked ? 'blocked' : 'opened'} today. There is no second try`)] };
    } else if (stop.length) {
      outcome = { decision: 'SKIP', reasons: stop };
    } else {
      const picked = PICK[strategy]({ symbol, date, options: await feed.options(symbol), quote: await feed.quote(symbol),
        support: gate.support, resistance: gate.resistance, expectedMove: gate.expectedMove, variant, config, now });
      if (!picked.ok) outcome = { decision: 'SKIP', reasons: picked.reasons };
      else {
        const trade = buildTrade({ strategy, picked, symbol, date, variant, config, gate, snapshotPath: flags.snapshot,
          snapshotAt: new Date(feed.at).toISOString(), now });
        const limit = limitProblem({ trades, trade, config, date });
        if (limit) Object.assign(trade, { blocked: true, blockedBy: limit });
        await saveEntry(root, trade);
        outcome = limit ? { decision: 'BLOCKED', reasons: [limit], trade } : { decision: 'OPENED', trade };
      }
    }
    await appendJsonLine(join(dailyDir(root, date), 'action-log.jsonl'), { at: new Date(now).toISOString(), strategy, symbol, variant: variant.id,
      decision: outcome.decision, ...(outcome.trade ? { tradeId: outcome.trade.id } : {}), ...(outcome.reasons ? { reasons: outcome.reasons } : {}) });
    results.push({ variant: variant.id, ...outcome });
  }
  return { date, strategy, symbol, paper: true, results, limits: weekStatus({ trades: await readTrades(root), config, date }) };
}

async function signalFor(trade, feed, config) {
  return exitSignal({ trade, options: await feed.options(trade.symbol, trade.expiration), quote: await feed.quote(trade.symbol), config, now });
}

/** True once the trade's options have stopped trading, so it can only be settled. */
const expired = trade => date > trade.expiration || (date === trade.expiration && minutes >= closeMinute(date));

async function check(config, flags) {
  const open = (await readTrades(root)).filter(trade => !trade.exit);
  const current = marketOpen() ? open.filter(trade => !expired(trade)) : [];
  const feed = current.length ? await market(flags.snapshot) : null;
  const trades = [];
  for (const trade of current) {
    const signal = await signalFor(trade, feed, config);
    trades.push({ id: trade.id, strategy: trade.strategy, symbol: trade.symbol, variant: trade.variant, closeBy: trade.closeBy,
      credit: trade.credit, takeProfit: trade.takeProfit, stop: trade.stop, ...signal });
  }
  return { date, paper: true, marketOpen: marketOpen(), trades, needsSettling: open.filter(expired).map(trade => trade.id) };
}

// The Tracker may ask twice, so a second close is an answer and not an error.
const alreadyClosed = trade => ({ id: trade.id, paper: true, alreadyClosed: true, ...trade.exit });

async function loadTrade(id) {
  const trade = [...await readTrades(root), ...await readBlocked(root)].find(item => item.id === id);
  if (!trade) throw new Error(`No paper trade called ${id ?? '(nothing)'}`);
  return trade;
}

async function close(config, id, flags) {
  const trade = await loadTrade(id);
  if (trade.exit) return alreadyClosed(trade);
  if (expired(trade)) throw new Error(`${id} has expired. Use settle`);
  if (!marketOpen()) throw new Error(`The market is closed, so ${id} has no price to close at. It stays open until the next market day`);
  const signal = await signalFor(trade, await market(flags.snapshot), config);
  if (signal.action === 'NOT_CHECKED') throw new Error(`${signal.reasons[0].text}. Capture again; nothing was closed`);
  // Once the Tracker saw an exit, a real order would be on its way, even if the price moved back.
  const seen = await trackerExit(root, trade);
  if (signal.action === 'HOLD' && !flags.asked && !seen) {
    throw new Error(`No exit rule is met: buying it back costs $${Math.round(signal.buyback * 100)}. Nothing was closed`);
  }
  const reasons = seen ? [reason(seen.reason, `The Tracker saw this exit at ${seen.at}`)]
    : signal.action === 'CLOSE' ? signal.reasons : [reason('MATHEW_ASKED', 'Mathew asked to close it')];
  const debit = reasons[0].code === 'TAKE_PROFIT' ? trade.takeProfit : signal.buyback;
  const exit = await saveExit({ root, trade, debit, reasons,
    details: { snapshot: flags.snapshot, buyback: signal.buyback, mid: signal.mid, price: signal.price ?? null }, now });
  return { id, paper: true, closed: true, credit: trade.credit, ...exit, limits: weekStatus({ trades: await readTrades(root), config, date }) };
}

async function settle(id, flags) {
  const trade = await loadTrade(id);
  if (trade.exit) return alreadyClosed(trade);
  if (!expired(trade)) throw new Error(`${id} has not expired yet. Use close`);
  const feed = await market(flags.snapshot);
  const captured = easternClock(feed.at);
  if (captured.date < trade.expiration || (captured.date === trade.expiration && captured.minutes < closeMinute(trade.expiration))) {
    throw new Error('This snapshot is from before the market closed. Capture again');
  }
  const { debit, closingPrice } = settlement(trade, feed.snapshot.history);
  const exit = await saveExit({ root, trade, debit, closeFees: 0, details: { snapshot: flags.snapshot, price: closingPrice },
    reasons: [reason('NOT_CLOSED_IN_TIME', 'It was still open when it expired. A real trade must never be')], now });
  return { id, paper: true, closed: true, credit: trade.credit, ...exit };
}

async function run() {
  const { command, args, flags } = parse(process.argv.slice(2));
  const config = validateConfig(await readJson(join(root, 'config/condor.json')));
  if (command === 'ready') return ready(config);
  if (command === 'snapshot') {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(args[0] ?? '')) throw new Error('Supply a valid capture ID');
    const { snapshot, path } = await buildSnapshot({ root, captureId: args[0] });
    return { snapshot: path, marketOpen: snapshot.marketOpen, stocks: snapshot.quotes.length, options: snapshot.options.length, warnings: snapshot.warnings };
  }
  if (command === 'open') return openTrades(config, args[0], args[1], flags);
  if (command === 'check') return check(config, flags);
  if (command === 'close') return close(config, args[0], flags);
  if (command === 'settle') return settle(args[0], flags);
  if (command === 'results') {
    const [trades, blocked] = await Promise.all([readTrades(root), readBlocked(root)]);
    return { date, paper: true, limits: weekStatus({ trades, config, date }), results: summarize({ trades, blocked, config }) };
  }
  throw new Error(USAGE);
}

try {
  console.log(JSON.stringify(await run(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
