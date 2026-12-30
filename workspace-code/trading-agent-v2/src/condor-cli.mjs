#!/usr/bin/env node
/**
 * Daily iron condors, on paper. Fixed rules pick the strikes and decide every exit; no command
 * here sends an order. See grok-bot/action.md for when each one runs.
 */
import { join, resolve } from 'node:path';
import { dailyDir } from './condor/daily-result.mjs';
import { readGates, reason } from './condor/action-gate.mjs';
import { exitSignal, minutesOf, pickCondor, validateConfig } from './condor/action-rules.mjs';
import { buildTrade, limitProblem, readTrades, saveEntry, saveExit, settlement, summarize, trackerExit } from './condor/action-trades.mjs';
import { appendJsonLine, readJson } from './storage/json-files.mjs';
import { closeMinute, easternClock, isSession, buildSnapshot, verifiedSnapshot } from './swing/robinhood-raw.mjs';
import { createSnapshotBroker } from './swing/snapshot.mjs';

const root = process.cwd();
const now = Date.now();
const { date, minutes } = easternClock(now);
const USAGE = `Use one of:
  ready                              today's go or skip for each symbol
  snapshot <capture-id>              build a snapshot from saved Robinhood replies
  open <SYMBOL> --snapshot <file>    open every version's paper condor for one symbol
  check --snapshot <file>            what each open trade should do now (changes nothing)
  close <trade-id> --snapshot <file> [--asked]   close a trade when an exit rule or Mathew says so
  settle <trade-id> --snapshot <file>            finish a trade that was still open at the market close
  results                            each version's results and limits`;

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
    options: symbol => broker.chain(symbol, date)
  };
}

const marketOpen = () => isSession(date) && minutes >= 570 && minutes < closeMinute(date);

/** Why no condor may be opened at this moment, or null. */
function timingProblem(config) {
  if (!isSession(date)) return reason('NO_SESSION', `The market is closed on ${date}`);
  const { from, to } = config.entryWindow;
  if (minutes < minutesOf(from) || minutes > minutesOf(to)) return reason('OUTSIDE_ENTRY_TIME', `New condors open only from ${from} to ${to} Eastern`);
  return null;
}

async function ready(config) {
  const gates = await readGates({ root, symbols: config.symbols, now });
  const timing = timingProblem(config);
  return { date, paper: true, canOpenNow: !timing, ...(timing ? { timing } : {}), symbols: gates,
    versions: config.variants.map(variant => variant.id), weeklyLossLimit: config.weeklyLossLimit ?? 'not set by Mathew yet' };
}

async function openCondors(config, symbol, flags) {
  if (!config.symbols.includes(symbol)) throw new Error(`Name one of ${config.symbols.join(', ')}`);
  const gate = (await readGates({ root, symbols: [symbol], now }))[symbol];
  const timing = timingProblem(config);
  const blocked = [...(timing ? [timing] : []), ...gate.reasons];
  const feed = blocked.length ? null : await market(flags.snapshot);
  const results = [];
  for (const variant of config.variants) {
    // Read again each time, so a trade saved a moment ago counts.
    const trades = await readTrades(root);
    const existing = trades.find(trade => trade.date === date && trade.symbol === symbol && trade.variant === variant.id);
    let outcome;
    if (existing) {
      outcome = { decision: 'SKIP', reasons: [reason('ALREADY_TRADED', `${existing.id} was already opened today. There is no second try`)] };
    } else if (blocked.length) {
      outcome = { decision: 'SKIP', reasons: blocked };
    } else {
      const picked = pickCondor({ symbol, date, options: await feed.options(symbol), quote: await feed.quote(symbol),
        support: gate.support, resistance: gate.resistance, variant, config, now });
      if (!picked.ok) outcome = { decision: 'SKIP', reasons: picked.reasons };
      else {
        const trade = buildTrade({ picked, symbol, date, variant, config, gate, snapshotPath: flags.snapshot,
          snapshotAt: new Date(feed.at).toISOString(), now });
        const limit = limitProblem({ trades, trade, config });
        if (limit) outcome = { decision: 'SKIP', reasons: [limit] };
        else {
          await saveEntry(root, trade);
          outcome = { decision: 'OPENED', trade };
        }
      }
    }
    await appendJsonLine(join(dailyDir(root, date), 'action-log.jsonl'), { at: new Date(now).toISOString(), symbol, variant: variant.id,
      decision: outcome.decision, ...(outcome.trade ? { tradeId: outcome.trade.id } : { reasons: outcome.reasons }) });
    results.push({ variant: variant.id, ...outcome });
  }
  return { date, symbol, paper: true, results };
}

async function signalFor(trade, feed, config) {
  return exitSignal({ trade, options: await feed.options(trade.symbol), quote: await feed.quote(trade.symbol),
    minutesLeft: closeMinute(date) - minutes, config, now });
}

async function check(config, flags) {
  const open = (await readTrades(root)).filter(trade => !trade.exit);
  const stale = open.filter(trade => trade.date < date || (trade.date === date && !marketOpen())).map(trade => trade.id);
  const current = open.filter(trade => !stale.includes(trade.id));
  const feed = current.length ? await market(flags.snapshot) : null;
  const trades = [];
  for (const trade of current) {
    const signal = await signalFor(trade, feed, config);
    trades.push({ id: trade.id, symbol: trade.symbol, variant: trade.variant, credit: trade.credit, takeProfit: trade.takeProfit, stop: trade.stop, ...signal });
  }
  return { date, paper: true, trades, needsSettling: stale };
}

// The Tracker may ask twice, so a second close is an answer and not an error.
const alreadyClosed = trade => ({ id: trade.id, paper: true, alreadyClosed: true, ...trade.exit });

async function loadTrade(id) {
  const trade = (await readTrades(root)).find(item => item.id === id);
  if (!trade) throw new Error(`No paper trade called ${id ?? '(nothing)'}`);
  return trade;
}

async function close(config, id, flags) {
  const trade = await loadTrade(id);
  if (trade.exit) return alreadyClosed(trade);
  if (trade.date !== date || !marketOpen()) throw new Error(`The market has closed on ${id}. Use settle`);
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
  return { id, paper: true, closed: true, credit: trade.credit, ...exit };
}

async function settle(id, flags) {
  const trade = await loadTrade(id);
  if (trade.exit) return alreadyClosed(trade);
  if (trade.date === date && minutes < closeMinute(date)) throw new Error(`${id} can still be closed. Use close`);
  const feed = await market(flags.snapshot);
  const captured = easternClock(feed.at);
  if (captured.date === trade.date && captured.minutes < closeMinute(trade.date)) throw new Error('This snapshot is from before the market closed. Capture again');
  const { debit, closingPrice } = settlement(trade, feed.snapshot.history);
  const exit = await saveExit({ root, trade, debit, closeFees: 0, details: { snapshot: flags.snapshot, price: closingPrice },
    reasons: [reason('NOT_CLOSED_IN_TIME', 'It was still open at the market close. A real trade must never be')], now });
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
  if (command === 'open') return openCondors(config, args[0], flags);
  if (command === 'check') return check(config, flags);
  if (command === 'close') return close(config, args[0], flags);
  if (command === 'settle') return settle(args[0], flags);
  if (command === 'results') {
    return { date, paper: true, dailyLossLimit: config.dailyLossLimit, weeklyLossLimit: config.weeklyLossLimit ?? 'not set by Mathew yet',
      versions: summarize({ trades: await readTrades(root), config, today: date }) };
  }
  throw new Error(USAGE);
}

try {
  console.log(JSON.stringify(await run(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
