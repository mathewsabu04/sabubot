import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { exitSignal, pickCondor, validateConfig, valueAtExpiration } from '../src/condor/action-rules.mjs';
import { buildTrade, limitProblem, readTrades, saveEntry, saveExit, summarize } from '../src/condor/action-trades.mjs';
import { writeDailyResult } from '../src/condor/daily-result.mjs';
import { writeCapture } from './helpers/raw-replies.mjs';

const run = promisify(execFile);
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(join(project, 'config/condor.json'), 'utf8'));
const [d10, d25] = config.variants;
const date = '2026-12-30';
const at = clock => Date.parse(`${date}T${clock}:00-05:00`);
const now = at('09:50');

// SPY at $600. Delta falls 4 points per dollar; prices give a $40 credit at 10 delta.
const optionRow = (type, strike, bid, ask, delta, symbol = 'SPY') => ({ symbol: `${symbol}261230${type === 'put' ? 'P' : 'C'}${String(strike * 1000).padStart(8, '0')}`,
  underlying: symbol, expiration_date: date, option_type: type, strike, bid, ask, ask_date: now, robinhoodInstrumentId: `${symbol}-${type}-${strike}`,
  greeks: { delta: type === 'put' ? -delta : delta } });
const rows = [
  [3, 0.80, 0.81, 0.25], [6, 0.35, 0.36, 0.10], [9, 0.14, 0.15, 0.04]
].flatMap(([away, bid, ask, delta]) => [optionRow('put', 600 - away, bid, ask, delta), optionRow('call', 600 + away, bid, ask, delta)]);
const base = { symbol: 'SPY', date, options: rows, quote: { last: 600, trade_date: now }, support: 595, resistance: 605, variant: d10, config, now };
const code = result => result.reasons[0].code;

const makeTrade = (options = {}) => buildTrade({ picked: pickCondor({ ...base, ...options }), symbol: 'SPY', date: options.date ?? date, variant: options.variant ?? d10,
  config, gate: { support: 595, resistance: 605 }, snapshotPath: 'x', snapshotAt: 'x', now });

test('picks the plan\'s example condor and sets its exits', () => {
  const trade = makeTrade();
  assert.deepEqual(Object.values(trade.legs).map(leg => leg.strike), [594, 591, 606, 609]);
  assert.equal(trade.credit, 0.4);
  assert.equal(trade.takeProfit, 0.2);
  assert.equal(trade.stop, 1.2);
  assert.equal(trade.maxLoss, 260.32);
  assert.deepEqual(trade.order.legs.map(leg => leg.side), ['sell', 'buy', 'sell', 'buy']);
  assert.equal(trade.order.price, '0.40');
});

test('skips instead of moving a strike to fit', () => {
  assert.equal(code(pickCondor({ ...base, variant: d25 })), 'PUT_INSIDE_SUPPORT');
  assert.equal(pickCondor({ ...base, variant: d25, support: 598, resistance: 602 }).ok, true);
  assert.equal(code(pickCondor({ ...base, support: 597, resistance: 607 })), 'CALL_INSIDE_RESISTANCE');
  assert.equal(code(pickCondor({ ...base, support: 594 })), 'PUT_INSIDE_SUPPORT', 'a strike on the line is not outside it');
  assert.equal(code(pickCondor({ ...base, support: 601 })), 'PRICE_OUTSIDE_LEVELS');
  assert.equal(code(pickCondor({ ...base, options: rows.filter(row => row.strike !== 609) })), 'NO_WING');
  assert.equal(code(pickCondor({ ...base, options: rows.filter(row => row.strike !== 594) })), 'NO_STRIKE_AT_DELTA');
  assert.equal(code(pickCondor({ ...base, options: rows.map(row => ({ ...row, expiration_date: '2026-12-31' })) })), 'NO_SAME_DAY_QUOTES');
  assert.equal(code(pickCondor({ ...base, now: now + 6 * 60_000 })), 'PRICE_NOT_FRESH');
  assert.equal(code(pickCondor({ ...base, options: rows.map(row => ({ ...row, ask: row.ask + 0.05 })) })), 'GAP_TOO_WIDE');
  assert.equal(code(pickCondor({ ...base, config: { ...config, minCredit: 0.41 } })), 'TOO_LITTLE_CREDIT');
  assert.equal(code(pickCondor({ ...base, support: 598, resistance: 602, variant: { ...d25, stopMultiple: 3.5 } })), 'STOP_CANNOT_WORK');
});

test('exits: profit on the price on offer, stop on the midpoint, then time', () => {
  const trade = makeTrade();
  // Each side: short at bid/ask, long at 0.05 x 0.06.
  const quotes = (bid, ask) => rows.map(row => ({ ...row, ...([594, 606].includes(row.strike) ? { bid, ask } : { bid: 0.05, ask: 0.06 }) }));
  const signal = (options, minutesLeft = 200) => exitSignal({ trade, options, quote: base.quote, minutesLeft, config, now });
  assert.equal(signal(quotes(0.2, 0.21)).action, 'HOLD');
  const win = signal(quotes(0.13, 0.14));
  assert.deepEqual([win.action, code(win), win.fill, win.buyback], ['CLOSE', 'TAKE_PROFIT', 0.2, 0.18]);
  const loss = signal(quotes(0.66, 0.68));
  assert.deepEqual([code(loss), loss.fill], ['STOP_LOSS', 1.26]);
  assert.equal(signal(quotes(0.4, 0.68)).action, 'HOLD', 'a wide quote alone is not a stop');
  assert.equal(code(signal(quotes(0.2, 0.21), 45)), 'TIME');
  assert.equal(signal(quotes(0.2, 0.21).filter(row => row.strike !== 609), 45).action, 'NOT_CHECKED');
  assert.equal(valueAtExpiration(trade, 600), 0);
  assert.equal(valueAtExpiration(trade, 607.5), 1.5);
  assert.equal(valueAtExpiration(trade, 580), 3);
});

test('limits hold for each version on its own, and a weekly limit counts when set', () => {
  const trade = makeTrade();
  const lost = (variant, day, profit) => ({ ...trade, variant, date: day, exit: { profit } });
  assert.equal(limitProblem({ trades: [lost('d10', date, -300)], trade, config }), null);
  assert.equal(limitProblem({ trades: [lost('d10', date, -340)], trade, config }).code, 'DAILY_LIMIT');
  assert.equal(limitProblem({ trades: [lost('d25', date, -340)], trade, config }), null);
  assert.equal(limitProblem({ trades: [{ ...trade, exit: null }, { ...trade, exit: null }], trade, config }).code, 'DAILY_LIMIT', 'open trades count at their full loss');
  const weekly = { ...config, weeklyLossLimit: 300 };
  assert.equal(limitProblem({ trades: [lost('d10', '2026-12-28', -80)], trade, config: weekly }).code, 'WEEKLY_LIMIT');
  assert.equal(limitProblem({ trades: [lost('d10', '2026-12-25', -80)], trade, config: weekly }), null, 'last week does not count');
  const [ten, twentyFive] = summarize({ trades: [lost('d10', date, 19.68), lost('d10', '2026-12-29', -650), lost('d25', date, -5)], config, today: date });
  assert.deepEqual([ten.finished, ten.wins, ten.total, ten.today, ten.daysPastDailyLimit, twentyFive.total], [2, 1, -630.32, 19.68, 1, -5]);
});

test('config refuses real money and bad numbers; a trade opens and closes only once', async () => {
  assert.throws(() => validateConfig({ ...config, mode: 'live' }), /no way to trade real money/);
  assert.throws(() => validateConfig({ ...config, dailyLossLimit: null }), /dailyLossLimit/);
  assert.throws(() => validateConfig({ ...config, weeklyLossLimit: 0 }), /weeklyLossLimit/);
  const root = await mkdtemp(join(tmpdir(), 'condor-'));
  const trade = makeTrade();
  await saveEntry(root, trade);
  await assert.rejects(saveEntry(root, trade), /already has/);
  await saveExit({ root, trade, debit: 0.2, reasons: [], now });
  await assert.rejects(saveExit({ root, trade, debit: 0.2, reasons: [], now }), /already closed/);
  assert.equal((await readTrades(root))[0].exit.profit, 19.68);
});

// ---- The whole day through the command line, from raw Robinhood replies. ----

function replies({ time, short = ['0.3500', '0.3600'], instruments = true, price = '600.0000', close }) {
  const legs = rows.map(row => ({ id: row.robinhoodInstrumentId, row }));
  const asOf = new Date(time - 30_000).toISOString();
  return {
    'get_equity_quotes.json': { results: [{ symbol: 'SPY', last_trade_price: price, venue_last_trade_time: asOf }] },
    ...(instruments ? { 'get_option_instruments.json': { results: legs.map(({ id, row }) => ({ id, chain_symbol: 'SPY', expiration_date: date, type: row.option_type, strike_price: String(row.strike) })) } } : {}),
    'get_option_quotes.json': { results: legs.filter(({ row }) => instruments || ![597, 603].includes(row.strike)).map(({ id, row }) => {
      const sold = [594, 606].includes(row.strike);
      return { instrument_id: id, bid_price: sold ? short[0] : String(row.bid), ask_price: sold ? short[1] : String(row.ask), delta: String(row.greeks.delta), updated_at: asOf };
    }) },
    ...(close ? { 'get_equity_historicals.json': { results: [{ symbol: 'SPY', interval: 'day', historicals: [{ begins_at: `${date}T00:00:00Z`, close_price: close }] }] } } : {})
  };
}

async function day() {
  const root = await mkdtemp(join(tmpdir(), 'condor-day-'));
  await cp(join(project, 'config/condor.json'), join(root, 'config/condor.json'));
  const cli = async (clock, ...args) => {
    const env = { ...process.env, TEST_NOW: String(at(clock)) };
    const { stdout } = await run('node', ['--import', join(project, 'test/helpers/fixed-clock.mjs'), join(project, 'src/condor-cli.mjs'), ...args], { cwd: root, env });
    return JSON.parse(stdout);
  };
  const capture = async (clock, id, options = {}) => {
    await writeCapture(root, id, replies({ time: at(clock), ...options }));
    return (await cli(clock, 'snapshot', id)).snapshot;
  };
  const results = async (changes = {}) => {
    for (const [check, clock] of [['research', '08:45'], ['levels', '09:00'], ['calm', '09:46']]) {
      const item = { decision: 'GO', reasons: [{ code: 'OK', text: 'fine' }], ...(check === 'levels' ? { support: 595, resistance: 605 } : {}), ...changes[check] };
      await writeDailyResult({ root, result: { schemaVersion: 1, check, date, createdAt: new Date(at(clock)).toISOString(), symbols: { SPY: item, QQQ: item } } });
    }
  };
  return { root, cli, capture, results };
}

test('a full paper day: skip without checks, open once, watch, close once, report', async () => {
  const { cli, capture, results } = await day();
  let snapshot = await capture('09:50', 'open-1');
  const blocked = await cli('09:50', 'open', 'SPY', '--snapshot', snapshot);
  assert.ok(blocked.results.every(item => item.decision === 'SKIP' && item.reasons[0].code === 'NO_RESULT'));

  await results({ calm: { decision: 'SKIP', reasons: [{ code: 'RSI_STRONG', text: 'RSI is 70' }] } });
  assert.equal((await cli('09:50', 'open', 'SPY', '--snapshot', snapshot)).results[0].reasons[0].code, 'RSI_STRONG');

  await results();
  assert.equal((await cli('09:40', 'ready')).canOpenNow, false);
  assert.equal((await cli('09:50', 'ready')).symbols.SPY.decision, 'GO');
  assert.equal((await cli('10:45', 'open', 'SPY', '--snapshot', snapshot)).results[0].reasons[0].code, 'OUTSIDE_ENTRY_TIME');
  const opened = await cli('09:50', 'open', 'SPY', '--snapshot', snapshot);
  assert.deepEqual(opened.results.map(item => item.decision), ['OPENED', 'SKIP']);
  assert.equal(opened.results[0].trade.credit, 0.4);
  assert.equal((await cli('09:51', 'open', 'SPY', '--snapshot', snapshot)).results[0].reasons[0].code, 'ALREADY_TRADED');

  // Held legs are matched through the saved trade, with no instruments reply.
  const id = opened.results[0].trade.id;
  snapshot = await capture('11:00', 'watch-1', { instruments: false });
  assert.equal((await cli('11:00', 'check', '--snapshot', snapshot)).trades[0].action, 'HOLD');
  await assert.rejects(cli('11:00', 'close', id, '--snapshot', snapshot), /No exit rule is met/);
  snapshot = await capture('12:00', 'watch-2', { instruments: false, short: ['0.8000', '0.8100'] });
  assert.equal((await cli('12:00', 'check', '--snapshot', snapshot)).trades[0].reasons[0].code, 'STOP_LOSS');
  const closed = await cli('12:00', 'close', id, '--snapshot', snapshot);
  assert.equal(closed.debit, 1.34);
  assert.equal(closed.profit, -94.32);
  const again = await cli('12:01', 'close', id, '--snapshot', snapshot);
  assert.deepEqual([again.alreadyClosed, again.profit], [true, -94.32]);
  assert.equal((await cli('12:01', 'results')).versions[0].total, -94.32);
});

test('an exit the Tracker saw still closes after the price moves back', async () => {
  const { root, cli, capture, results } = await day();
  await results();
  let snapshot = await capture('09:50', 'open-1');
  const id = (await cli('09:50', 'open', 'SPY', '--snapshot', snapshot)).results[0].trade.id;
  const exits = join(root, 'state/condor', date, 'tracker/exits');
  await mkdir(exits, { recursive: true });
  await writeFile(join(exits, `${id}.json`), JSON.stringify({ tradeId: id, reason: 'TAKE_PROFIT', at: new Date(at('13:00')).toISOString() }));
  snapshot = await capture('13:02', 'close-1', { instruments: false });
  const closed = await cli('13:02', 'close', id, '--snapshot', snapshot);
  assert.deepEqual([closed.reasons[0].code, closed.debit, closed.profit], ['TAKE_PROFIT', 0.2, 19.68]);
});

test('a trade nobody closed is settled from the closing price, never from before the close', async () => {
  const { cli, capture, results } = await day();
  await results();
  const opened = await cli('09:50', 'open', 'SPY', '--snapshot', await capture('09:50', 'open-1'));
  const id = opened.results[0].trade.id;
  const early = await capture('15:00', 'early', { instruments: false, close: '606.0000' });
  await assert.rejects(cli('15:00', 'settle', id, '--snapshot', early), /can still be closed/);
  await assert.rejects(cli('16:30', 'settle', id, '--snapshot', early), /before the market closed/);
  assert.deepEqual((await cli('16:30', 'check')).needsSettling, [id]);
  const late = await capture('16:30', 'late', { instruments: false, close: '607.5000' });
  await assert.rejects(cli('16:30', 'close', id, '--snapshot', late), /Use settle/);
  const settled = await cli('16:30', 'settle', id, '--snapshot', late);
  assert.deepEqual([settled.debit, settled.profit, settled.reasons[0].code], [1.5, -110.16, 'NOT_CLOSED_IN_TIME']);
});
