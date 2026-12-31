import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { closeByFor, exitSignal, pickCondor, pickPutSpread, validateConfig, valueAtExpiration } from '../src/condor/action-rules.mjs';
import { buildTrade, limitProblem, readBlocked, readTrades, saveEntry, saveExit, weekStatus } from '../src/condor/action-trades.mjs';
import { writeDailyResult } from '../src/condor/daily-result.mjs';
import { stillToOpen } from '../src/condor/still-to-open.mjs';
import { writeCapture } from './helpers/raw-replies.mjs';

const run = promisify(execFile);
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// These tests are about paper trades, so real money is off here whatever Mathew's own setting is.
const config = JSON.parse(await readFile(join(project, 'config/condor.json'), 'utf8'));
config.condor.realMoney = false;
config.putSpread.realMoney = false;
const [tp25, tp50] = config.condor.variants;
const [main] = config.putSpread.variants;
const date = '2026-12-30';
const twoWeeks = '2027-01-13';
const at = (clock, day = date) => Date.parse(`${day}T${clock}:00-05:00`);
const now = at('10:05');

const optionRow = (type, expiration, strike, bid, ask, delta) => ({
  symbol: `SPY${expiration.replaceAll('-', '').slice(2)}${type === 'put' ? 'P' : 'C'}${String(strike * 1000).padStart(8, '0')}`,
  underlying: 'SPY', expiration_date: expiration, option_type: type, strike, bid, ask, ask_date: now,
  robinhoodInstrumentId: `SPY-${expiration}-${type}-${strike}`, greeks: { delta: type === 'put' ? -delta : delta } });
// SPY at $600. Today's prices give a $40 condor at 10 delta.
const todays = [[3, 0.80, 0.81, 0.25], [6, 0.35, 0.36, 0.10], [9, 0.14, 0.15, 0.04]]
  .flatMap(([away, bid, ask, delta]) => [optionRow('put', date, 600 - away, bid, ask, delta), optionRow('call', date, 600 + away, bid, ask, delta)]);
// Two weeks out, the $582/$579 put spread pays $34.
const later = [[584, 2.80, 2.82, 0.21], [583, 2.60, 2.62, 0.195], [582, 2.42, 2.44, 0.18], [580, 2.20, 2.22, 0.165], [579, 2.06, 2.08, 0.15]]
  .map(([strike, bid, ask, delta]) => optionRow('put', twoWeeks, strike, bid, ask, delta));
const quote = { last: 600, trade_date: now };
const lines = { support: 595, resistance: 605, expectedMove: { low: 595.5, high: 604.5 } };
const condor = { symbol: 'SPY', date, options: todays, quote, ...lines, variant: tp50, config, now };
const spread = { symbol: 'SPY', date, options: later, quote, support: 583, variant: main, config, now };
const code = result => result.reasons[0].code;
const make = (strategy, variant, picked, gate) => buildTrade({ strategy, picked, symbol: 'SPY', date, variant, config, gate, snapshotPath: 'x', snapshotAt: 'x', now });
const makeCondor = (variant = tp50) => make('condor', variant, pickCondor({ ...condor, variant }), { ...lines, signals: { ema: true } });
const makeSpread = () => make('put_spread', main, pickPutSpread(spread), { support: 583, signals: { ema: true, dipStrict: false } });

test('condor: the plan\'s example, with a 25% and a 50% profit copy', () => {
  const trade = makeCondor();
  assert.deepEqual(Object.values(trade.legs).map(leg => leg.strike), [594, 591, 606, 609]);
  assert.deepEqual([trade.credit, trade.takeProfit, trade.stop, trade.maxLoss], [0.4, 0.2, 1.2, 260.32]);
  assert.equal(makeCondor(tp25).takeProfit, 0.3);
  assert.deepEqual([trade.id, trade.group, makeCondor(tp25).group], [`${date}-SPY-condor-d10-tp50`, `${date}-SPY-condor`, `${date}-SPY-condor`]);
  assert.equal(trade.closeBy, new Date(at('15:15')).toISOString());
  assert.deepEqual(trade.order.legs.map(leg => leg.side), ['sell', 'buy', 'sell', 'buy']);
});

test('condor: skips instead of moving a strike to fit', () => {
  const skips = changes => code(pickCondor({ ...condor, ...changes }));
  assert.equal(skips({ support: 594 }), 'PUT_TOO_CLOSE', 'a strike on the line is not outside it');
  assert.equal(skips({ resistance: 607 }), 'CALL_TOO_CLOSE');
  assert.match(pickCondor({ ...condor, expectedMove: { low: 593, high: 604 } }).reasons[0].text, /expected move at \$593/);
  assert.equal(skips({ variant: { ...tp50, targetDelta: 0.25 } }), 'PUT_TOO_CLOSE', '25 delta sits inside the expected move');
  assert.equal(skips({ support: 601 }), 'PRICE_OUTSIDE_LEVELS');
  assert.equal(skips({ options: todays.filter(row => row.strike !== 609) }), 'NO_WING');
  assert.equal(skips({ options: todays.filter(row => row.strike !== 594) }), 'NO_STRIKE_AT_DELTA');
  assert.equal(skips({ options: later }), 'NO_SAME_DAY_QUOTES');
  assert.equal(skips({ now: now + 6 * 60_000 }), 'PRICE_NOT_FRESH');
  assert.equal(skips({ options: todays.map(row => ({ ...row, ask: row.ask + 0.05 })) }), 'GAP_TOO_WIDE');
  assert.equal(skips({ config: { ...config, condor: { ...config.condor, minCredit: 0.41 } } }), 'TOO_LITTLE_CREDIT');
});

test('put spread: the highest put under 20 delta and below support, about two weeks out', () => {
  const trade = makeSpread();
  assert.deepEqual(Object.entries(trade.legs).map(([role, leg]) => [role, leg.strike]), [['shortPut', 582], ['longPut', 579]]);
  assert.deepEqual([trade.id, trade.expiration, trade.credit, trade.takeProfit, trade.stop], [`${date}-SPY-put_spread`, twoWeeks, 0.34, 0.17, 1.02]);
  assert.equal(trade.maxLoss, 266.16);
  assert.equal(trade.closeBy, new Date(at('15:15', '2027-01-12')).toISOString());
  assert.deepEqual([trade.signals, trade.resistance, trade.order.legs.length], [{ ema: true, dipStrict: false }, null, 2]);
  assert.equal(pickPutSpread({ ...spread, support: 590 }).legs?.shortPut.strike, 583, 'delta decides when support is higher');

  const skips = changes => code(pickPutSpread({ ...spread, ...changes }));
  assert.equal(skips({ support: 570 }), 'NO_STRIKE_AT_DELTA');
  assert.equal(skips({ support: 601 }), 'PRICE_OUTSIDE_LEVELS');
  assert.equal(skips({ options: todays }), 'NO_EXPIRATION');
  assert.equal(skips({ options: later.filter(row => row.strike < 583) }), 'NOT_ENOUGH_STRIKES');
  assert.equal(skips({ options: later.filter(row => row.strike !== 579) }), 'NO_WING');
  // $27 against $273 is under 10%; $28 against $272 is over it.
  const paying = bid => later.map(row => (row.strike === 582 ? { ...row, bid, ask: bid + 0.01 } : row));
  assert.equal(skips({ options: paying(2.35) }), 'TOO_LITTLE_CREDIT');
  assert.equal(pickPutSpread({ ...spread, options: paying(2.36) }).ok, true);
});

test('close times: the last market day before expiration, in summer time and around holidays', () => {
  const by = expiration => closeByFor({ strategy: 'put_spread', expiration, config });
  assert.equal(by('2027-01-19'), new Date(at('15:15', '2027-01-15')).toISOString(), 'Monday Jan 18 is a holiday');
  assert.equal(by('2027-07-14'), '2027-07-13T19:15:00.000Z');
  assert.equal(by('2027-11-29'), new Date(at('12:15', '2027-11-26')).toISOString(), 'the Friday after Thanksgiving closes at 1 PM');
});

test('exits: profit on the price on offer, stop on the midpoint, then time', () => {
  const trade = makeCondor();
  const quotes = (bid, ask) => todays.map(row => ({ ...row, ...([594, 606].includes(row.strike) ? { bid, ask } : { bid: 0.05, ask: 0.06 }) }));
  const signal = (options, when = now, of = trade) => exitSignal({ trade: of, options: options.map(row => ({ ...row, ask_date: when })), quote, config, now: when });
  assert.equal(signal(quotes(0.2, 0.21)).action, 'HOLD');
  const win = signal(quotes(0.13, 0.14));
  assert.deepEqual([win.action, code(win), win.fill, win.buyback], ['CLOSE', 'TAKE_PROFIT', 0.2, 0.18]);
  assert.equal(code(signal(quotes(0.18, 0.19), now, makeCondor(tp25))), 'TAKE_PROFIT', 'the 25% copy takes profit sooner');
  const loss = signal(quotes(0.66, 0.68));
  assert.deepEqual([code(loss), loss.fill], ['STOP_LOSS', 1.26]);
  assert.equal(signal(quotes(0.4, 0.68)).action, 'HOLD', 'a wide quote alone is not a stop');
  assert.equal(signal(quotes(0.2, 0.21), at('15:14')).action, 'HOLD');
  assert.equal(code(signal(quotes(0.2, 0.21), at('15:15'))), 'TIME');
  assert.equal(signal(quotes(0.2, 0.21).filter(row => row.strike !== 609)).action, 'NOT_CHECKED');

  const held = makeSpread();
  assert.equal(signal(later, at('15:30'), held).action, 'HOLD', 'a put spread stays open overnight');
  assert.equal(signal(later, at('11:00', '2027-01-12'), held).action, 'HOLD');
  assert.equal(code(signal(later, at('15:15', '2027-01-12'), held)), 'TIME');
  assert.deepEqual([valueAtExpiration(trade, 607.5), valueAtExpiration(held, 607.5), valueAtExpiration(held, 581), valueAtExpiration(held, 500)], [1.5, 0, 1, 3]);
});

test('the weekly limit: this week\'s losses plus all open risk, condor copies once, wins add nothing', () => {
  const put = (id, changes = {}) => ({ ...makeSpread(), id, group: id, ...changes });
  const closed = (profit, day) => ({ exit: { profit, closedAt: new Date(at('12:00', day)).toISOString() } });
  const status = trades => weekStatus({ trades, config, date });
  const copies = [{ ...makeCondor(tp25), ...closed(9.68, date) }, { ...makeCondor(tp50), exit: null }];
  assert.deepEqual([status(copies).atRisk, status(copies).lost], [260.32, 0]);
  assert.equal(status([put('a', closed(-68, '2026-12-28')), put('b', closed(-68, '2026-12-25')), put('c', closed(17, date))]).lost, 68, 'last week and wins do not count');
  assert.equal(status([put('old', { date: '2026-12-22', exit: null })]).atRisk, 266.16, 'a trade from last week is still at risk');

  const blocked = (trades, trade) => limitProblem({ trades, trade, config, date })?.code ?? null;
  const two = [put('a', { exit: null }), put('b', { exit: null })];
  assert.equal(blocked(two.slice(0, 1), put('n')), null);
  assert.equal(blocked(two, put('n')), 'WEEKLY_LIMIT');
  assert.equal(blocked(two, makeCondor()), 'WEEKLY_LIMIT');
  assert.equal(blocked([two[0], { ...two[1], ...closed(17, date) }], put('n')), null, 'an early close frees its room');
  assert.equal(blocked([two[0], { ...makeCondor(tp25), exit: null }], makeCondor(tp50)), null, 'the second copy adds nothing');
  const small = { ...makeSpread(), credit: 2.5, maxLoss: 50.16, exit: null };
  assert.equal(blocked(['a', 'b', 'c'].map(id => ({ ...small, id, group: id })), { ...small, id: 'n', group: 'n' }), 'MAX_OPEN');
});

test('config refuses real money and bad numbers; a trade opens and closes only once', async () => {
  assert.throws(() => validateConfig({ ...config, contracts: 2, condor: { ...config.condor, realMoney: true } }), /contracts must be 1/);
  assert.throws(() => validateConfig({ ...config, weeklyLossLimit: null }), /weeklyLossLimit/);
  assert.throws(() => validateConfig({ ...config, putSpread: { ...config.putSpread, minDays: 30 } }), /in order/);
  const root = await mkdtemp(join(tmpdir(), 'condor-'));
  const trade = makeCondor();
  await saveEntry(root, trade);
  await assert.rejects(saveEntry(root, trade), /already has/);
  await saveExit({ root, trade, debit: 0.2, reasons: [], now });
  await assert.rejects(saveExit({ root, trade, debit: 0.2, reasons: [], now }), /already closed/);
  assert.equal((await readTrades(root))[0].exit.profit, 19.68);
  const stopped = { ...makeSpread(), blocked: true, blockedBy: { code: 'WEEKLY_LIMIT', text: 'x' } };
  await saveEntry(root, stopped);
  await saveExit({ root, trade: stopped, debit: 0.17, reasons: [], now });
  assert.deepEqual([(await readTrades(root)).length, (await readBlocked(root))[0].exit.profit], [1, 16.84]);
});

// ---- Whole days through the command line, from raw Robinhood replies. ----

/** Replies for rows of options; `sold` sets the bid and ask of every sold strike. */
function replies({ time, rows, sold, instruments = true, close, closeDate }) {
  const asOf = new Date(time - 30_000).toISOString();
  return {
    'get_equity_quotes.json': { results: [{ symbol: 'SPY', last_trade_price: '600.0000', venue_last_trade_time: asOf }] },
    ...(instruments ? { 'get_option_instruments.json': { results: rows.map(row => ({ id: row.robinhoodInstrumentId, chain_symbol: 'SPY', expiration_date: row.expiration_date, type: row.option_type, strike_price: String(row.strike) })) } } : {}),
    'get_option_quotes.json': { results: rows.map(row => {
      const [bid, ask] = sold && [594, 606, 582].includes(row.strike) ? sold : [row.bid, row.ask];
      return { instrument_id: row.robinhoodInstrumentId, bid_price: String(bid), ask_price: String(ask), delta: String(row.greeks.delta), updated_at: asOf };
    }) },
    ...(close ? { 'get_equity_historicals.json': { results: [{ symbol: 'SPY', interval: 'day', historicals: [{ begins_at: `${closeDate}T00:00:00Z`, close_price: close }] }] } } : {})
  };
}
const heldCondor = todays.filter(row => row.strike !== 597 && row.strike !== 603);
const heldSpread = later.filter(row => [582, 579].includes(row.strike));

async function day() {
  const root = await mkdtemp(join(tmpdir(), 'condor-day-'));
  await mkdir(join(root, 'config'));
  await writeFile(join(root, 'config/condor.json'), JSON.stringify(config));
  const cli = async (time, ...args) => {
    const env = { ...process.env, TEST_NOW: String(time) };
    const { stdout } = await run('node', ['--import', join(project, 'test/helpers/fixed-clock.mjs'), join(project, 'src/condor-cli.mjs'), ...args], { cwd: root, env });
    return JSON.parse(stdout);
  };
  const capture = async (time, id, options) => {
    await writeCapture(root, id, replies({ time, ...options }));
    return (await cli(time, 'snapshot', id)).snapshot;
  };
  const answers = async ({ on = date, condorCheck = {}, spreadCheck = {}, clock = '10:01' } = {}) => {
    const go = { decision: 'GO', reasons: [{ code: 'OK', text: 'fine' }] };
    const both = item => ({ SPY: item, QQQ: item });
    const write = (check, time, symbols, putSpread) => writeDailyResult({ root, result: { schemaVersion: 1, check, date: on, createdAt: new Date(at(time, on)).toISOString(), symbols, putSpread } });
    await write('research', '08:45', both(go), both(go));
    const checkedAt = new Date(at(clock, on)).toISOString();
    await write('calm', clock, both({ ...go, checkedAt, ...lines, signals: { ema: true }, ...condorCheck }), both({ ...go, checkedAt, support: 583, signals: { rsi: true }, ...spreadCheck }));
  };
  return { root, cli, capture, answers };
}

test('a full paper day: skip without checks, open both trades once, watch, close, free the room', async () => {
  const { root, cli, capture, answers } = await day();
  const open = at('10:05');
  let snapshot = await capture(open, 'open-1', { time: open, rows: [...todays, ...later] });
  assert.equal(code((await cli(open, 'open', 'condor', 'SPY', '--snapshot', snapshot)).results[0]), 'NO_RESULT');
  await answers({ condorCheck: { decision: 'SKIP', reasons: [{ code: 'EMA_APART', text: 'trending' }] } });
  assert.equal(code((await cli(open, 'open', 'condor', 'SPY', '--snapshot', snapshot)).results[0]), 'EMA_APART');
  assert.equal((await cli(open, 'ready')).put_spread.SPY.decision, 'GO', 'a condor skip does not stop a put spread');
  await answers({ condorCheck: { expectedMove: null } });
  assert.equal(code((await cli(open, 'open', 'condor', 'SPY', '--snapshot', snapshot)).results[0]), 'NO_LEVELS');

  await answers();
  assert.deepEqual((await cli(at('09:50'), 'ready')).canOpenNow, { put_spread: true, condor: true });
  assert.deepEqual((await cli(at('09:49'), 'ready')).canOpenNow, { put_spread: false, condor: false });
  assert.equal(code((await cli(at('12:01'), 'open', 'put_spread', 'SPY', '--snapshot', snapshot)).results[0]), 'OUTSIDE_ENTRY_TIME');
  const put = await cli(open, 'open', 'put_spread', 'SPY', '--snapshot', snapshot);
  assert.deepEqual([put.results[0].decision, put.results[0].trade.signals, put.limits.room], ['OPENED', { rsi: true }, 333.84]);
  const opened = await cli(open, 'open', 'condor', 'SPY', '--snapshot', snapshot);
  assert.deepEqual([opened.results.map(item => item.decision), opened.limits.room], [['OPENED', 'OPENED'], 73.52]);
  assert.equal(code((await cli(open, 'open', 'put_spread', 'SPY', '--snapshot', snapshot)).results[0]), 'ALREADY_TRADED');

  // Held options are matched through the saved trades, with no instruments reply.
  const noon = at('12:00');
  snapshot = await capture(noon, 'watch-1', { time: noon, rows: [...heldCondor, ...heldSpread], instruments: false });
  const watched = await cli(noon, 'check', '--snapshot', snapshot);
  assert.deepEqual(watched.trades.map(item => item.action), ['HOLD', 'HOLD', 'HOLD']);
  const [first, second] = opened.results.map(item => item.trade.id);
  await assert.rejects(cli(noon, 'close', first, '--snapshot', snapshot), /No exit rule is met/);

  const late = at('15:15');
  snapshot = await capture(late, 'watch-2', { time: late, rows: [...heldCondor, ...heldSpread], instruments: false });
  assert.deepEqual((await cli(late, 'check', '--snapshot', snapshot)).trades.map(item => item.action), ['CLOSE', 'CLOSE', 'HOLD'], 'the put spread stays open past 3:15');
  assert.equal((await cli(late, 'close', first, '--snapshot', snapshot)).limits.room, 73.52, 'one copy is still open');
  const closed = await cli(late, 'close', second, '--snapshot', snapshot);
  assert.deepEqual([closed.reasons[0].code, closed.profit, closed.limits.room], ['TIME', -4.32, 329.52]);
  assert.equal((await cli(late, 'close', second, '--snapshot', snapshot)).alreadyClosed, true);
  assert.deepEqual((await cli(at('16:30'), 'check')).needsSettling, [], 'a put spread is not settled overnight');

  const profit = at('11:00', '2027-01-05');
  snapshot = await capture(profit, 'watch-3', { time: profit, rows: heldSpread, instruments: false, sold: ['2.2200', '2.2300'] });
  const won = await cli(profit, 'close', put.results[0].trade.id, '--snapshot', snapshot);
  assert.deepEqual([won.reasons[0].code, won.profit, won.limits.room], ['TAKE_PROFIT', 16.84, 600]);
  const results = (await cli(profit, 'results')).results;
  assert.deepEqual(results.map(item => [item.symbols.join(' '), item.strategy, item.variant, item.finished]), [['SPY QQQ', 1], ['IWM', 0]].flatMap(([names, count]) =>
    [['put_spread', 'main'], ['condor', 'd10-tp25'], ['condor', 'd10-tp50']].map(item => [names, ...item, count])));
  assert.equal((await readTrades(root)).every(trade => trade.exit), true);
});

test('a trade the weekly limit stops is saved to follow, and counts toward nothing', async () => {
  const { root, cli, capture, answers } = await day();
  await answers();
  const open = at('10:05');
  for (const id of ['2026-12-28-SPY-put_spread', '2026-12-29-SPY-put_spread']) {
    await saveEntry(root, { ...makeSpread(), id, group: id, date: id.slice(0, 10) });
  }
  const snapshot = await capture(open, 'open-1', { time: open, rows: [...todays, ...later] });
  const result = await cli(open, 'open', 'condor', 'SPY', '--snapshot', snapshot);
  assert.deepEqual(result.results.map(item => [item.decision, code(item)]), [['BLOCKED', 'WEEKLY_LIMIT'], ['BLOCKED', 'WEEKLY_LIMIT']]);
  assert.match(result.results[0].reasons[0].text, /\$532.32 at risk in open trades leave \$67.68/);
  assert.deepEqual([(await readTrades(root)).length, (await readBlocked(root)).length, result.limits.atRisk], [2, 2, 532.32]);
  assert.equal(code((await cli(open, 'open', 'condor', 'SPY', '--snapshot', snapshot)).results[0]), 'ALREADY_TRADED');
});

test('an exit the Tracker saw still closes after the price moves back', async () => {
  const { root, cli, capture, answers } = await day();
  await answers();
  const open = at('10:05');
  const opened = await cli(open, 'open', 'condor', 'SPY', '--snapshot', await capture(open, 'open-1', { time: open, rows: todays }));
  const id = opened.results[1].trade.id;
  const exits = join(root, 'state/condor', date, 'tracker/exits');
  await mkdir(exits, { recursive: true });
  await writeFile(join(exits, `${id}.json`), JSON.stringify({ tradeId: id, reason: 'TAKE_PROFIT', at: new Date(at('13:00')).toISOString() }));
  const later1 = at('13:02');
  const closed = await cli(later1, 'close', id, '--snapshot', await capture(later1, 'close-1', { time: later1, rows: heldCondor, instruments: false }));
  assert.deepEqual([closed.reasons[0].code, closed.debit, closed.profit], ['TAKE_PROFIT', 0.2, 19.68]);
});

test('a condor nobody closed is settled from the closing price, never from before the close', async () => {
  const { cli, capture, answers } = await day();
  await answers();
  const open = at('10:05');
  const opened = await cli(open, 'open', 'condor', 'SPY', '--snapshot', await capture(open, 'open-1', { time: open, rows: todays }));
  const id = opened.results[1].trade.id;
  const watch = (clock, name, close) => capture(at(clock), name, { time: at(clock), rows: heldCondor, instruments: false, close, closeDate: date });
  const early = await watch('15:00', 'early', '606.0000');
  await assert.rejects(cli(at('15:00'), 'settle', id, '--snapshot', early), /has not expired yet/);
  await assert.rejects(cli(at('16:30'), 'settle', id, '--snapshot', early), /before the market closed/);
  assert.equal((await cli(at('16:30'), 'check')).needsSettling.length, 2);
  const after = await watch('16:30', 'late', '607.5000');
  await assert.rejects(cli(at('16:30'), 'close', id, '--snapshot', after), /Use settle/);
  const settled = await cli(at('16:30'), 'settle', id, '--snapshot', after);
  assert.deepEqual([settled.debit, settled.profit, settled.reasons[0].code], [1.5, -110.16, 'NOT_CLOSED_IN_TIME']);
});

test('both trades open at any check from 9:50 to noon, on an answer at most 10 minutes old', async () => {
  const { root, cli, capture, answers } = await day();
  await answers({ clock: '09:49' });
  assert.equal((await cli(at('09:51'), 'ready')).condor.SPY.reasons[0].code, 'TA_TOO_EARLY');
  await answers({ clock: '11:55', condorCheck: { checks: 27 } });
  assert.equal((await cli(at('12:06'), 'ready')).condor.SPY.reasons[0].code, 'TA_TOO_OLD');
  assert.equal((await cli(at('12:04'), 'ready')).condor.SPY.decision, 'GO');
  const last = at('12:00');
  const snapshot = await capture(last, 'open-1', { time: last, rows: [...todays, ...later] });
  await cli(last, 'open', 'condor', 'SPY', '--snapshot', snapshot);
  await cli(last, 'open', 'put_spread', 'SPY', '--snapshot', snapshot);
  const saved = await readTrades(root);
  assert.deepEqual(saved.map(trade => [trade.strategy, trade.openedAt.slice(0, 16), trade.checksBefore]),
    [['condor', '2026-12-30T17:00', 26], ['condor', '2026-12-30T17:00', 26], ['put_spread', '2026-12-30T17:00', null]]);
  await answers({ clock: '11:55', condorCheck: { checkedAt: undefined } });
  assert.equal((await cli(last, 'ready')).condor.SPY.reasons[0].code, 'NO_CHECK_TIME');
});

test('what can still open: nothing Research skipped, nothing already tried, nothing outside the hours', async () => {
  const { root, cli, capture, answers } = await day();
  const open = at('10:05');
  const left = async (time = open) => (await stillToOpen({ root, now: time })).map(item => `${item.strategy} ${item.symbol}`);
  assert.deepEqual(await left(), [], 'no Research answer yet');
  await answers();
  const all = ['putSpread SPY', 'putSpread QQQ', 'condor SPY', 'condor QQQ'];
  assert.deepEqual([await left(at('09:49')), await left(at('09:50')), await left(at('12:00')), await left(at('12:01'))], [[], all, all, []]);
  assert.deepEqual(await left(at('10:05', '2027-01-01')), [], 'a holiday');
  const go = { decision: 'GO', reasons: [{ code: 'OK', text: 'fine' }] };
  const three = { SPY: go, QQQ: go, IWM: go };
  await writeDailyResult({ root, result: { schemaVersion: 1, check: 'research', date, createdAt: new Date(open).toISOString(), symbols: three, putSpread: three } });
  assert.deepEqual(await left(), ['putSpread SPY', 'putSpread QQQ', 'putSpread IWM', 'condor SPY', 'condor QQQ', 'condor IWM']);
  await writeFile(join(root, 'config/condor.json'), JSON.stringify({ ...config, real: { ...config.real, symbols: ['SPY', 'QQQ'] } }));
  assert.deepEqual(await left(), [...all, 'putSpread IWM', 'condor IWM'], 'a paper-only ticker comes last');
  await writeFile(join(root, 'config/condor.json'), JSON.stringify(config));
  await answers();
  const snapshot = await capture(open, 'open-1', { time: open, rows: [...todays, ...later] });
  await cli(open, 'open', 'put_spread', 'SPY', '--snapshot', snapshot);
  assert.deepEqual((await cli(open, 'ready')).stillToOpen.map(item => `${item.strategy} ${item.symbol}`), all.slice(1));
  const skip = { decision: 'SKIP', reasons: [{ code: 'FED_DAY', text: 'Fed day' }] };
  await writeDailyResult({ root, result: { schemaVersion: 1, check: 'research', date, createdAt: new Date(open).toISOString(), symbols: { SPY: skip, QQQ: skip }, putSpread: { SPY: skip, QQQ: skip } } });
  assert.deepEqual(await left(), []);
});

test('runs that overlap open a trade once and never spend the same room twice', async () => {
  const { root, cli, capture, answers } = await day();
  await answers();
  const open = at('10:05');
  await saveEntry(root, { ...makeSpread(), id: 'old', group: 'old', date: '2026-12-29' });
  const snapshot = await capture(open, 'open-1', { time: open, rows: [...todays, ...later] });
  // Room for one more trade, and four runs at once.
  const runs = await Promise.all(['condor', 'put_spread', 'condor', 'put_spread'].map(strategy => cli(open, 'open', strategy, 'SPY', '--snapshot', snapshot)));
  assert.equal(new Set((await readTrades(root)).map(trade => trade.group)).size, 2);
  assert.equal(new Set((await readBlocked(root)).map(trade => trade.group)).size, 1);
  assert.equal(runs.flatMap(item => item.results).filter(item => item.reasons?.[0].code === 'ALREADY_TRADED').length, 3);
  assert.deepEqual(await stillToOpen({ root, now: open }), [{ strategy: 'putSpread', symbol: 'QQQ' }, { strategy: 'condor', symbol: 'QQQ' }]);
});
