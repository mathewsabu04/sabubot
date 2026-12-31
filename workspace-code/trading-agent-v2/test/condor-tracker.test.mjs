import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBlocked, readTrades, saveEntry, saveExit, trackerExit } from '../src/condor/action-trades.mjs';
import { watchGaps } from '../src/condor/check-log.mjs';
import { emaCrossovers } from '../src/condor/price-check.mjs';
import { buildScorecard } from '../src/condor/scorecard.mjs';
import { makeReport, recordUsage, runCheck, scorecard, startRun, validateSettings } from '../src/condor/tracker.mjs';
import { writeCapture } from './helpers/raw-replies.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const load = async name => JSON.parse(await readFile(join(project, 'config', name), 'utf8'));
const config = await load('condor.json');
const settings = await load('condor-tracker.json');
const date = '2026-12-30';
const at = (clock, day = date) => Date.parse(`${day}T${clock.length === 5 ? `${clock}:00` : clock}-05:00`);
const leg = (type, strike) => ({ strike, instrumentId: `SPY-${type}-${strike}`, contract: `SPY261230${type}${String(strike * 1000).padStart(8, '0')}` });

// The plan's example: collects $40, takes profit at $20, stops at $120.
const trade = (changes = {}) => ({ schemaVersion: 1, paper: true, id: `${date}-SPY-condor-d10-tp50`, date, expiration: date, symbol: 'SPY',
  strategy: 'condor', variant: 'd10-tp50', closeBy: new Date(at('15:15')).toISOString(), signals: {}, group: `${date}-SPY-condor`, blocked: false, blockedBy: null,
  openedAt: new Date(at('09:50')).toISOString(), support: 595, resistance: 605, quantity: 1, width: 3, credit: 0.4, takeProfit: 0.2, stop: 1.2,
  legs: { shortPut: leg('P', 594), longPut: leg('P', 591), shortCall: leg('C', 606), longCall: leg('C', 609) },
  fees: { open: 0.16, close: 0.16 }, ...changes });
// A put spread that expires January 8: collects $40 on the same put strikes, and must close by 3:15 PM on January 7.
const spread = (changes = {}) => trade({ id: `${date}-SPY-put_spread`, strategy: 'put_spread', variant: 'main', expiration: '2027-01-08',
  closeBy: new Date(at('15:15', '2027-01-07')).toISOString(), resistance: null, fees: { open: 0.08, close: 0.08 },
  legs: { shortPut: { ...leg('P', 594), instrumentId: 'SPY-P-594-JAN', contract: 'SPY270108P00594000' }, longPut: { ...leg('P', 591), instrumentId: 'SPY-P-591-JAN', contract: 'SPY270108P00591000' } }, ...changes });

async function day(trades = [trade()]) {
  const root = await mkdtemp(join(tmpdir(), 'condor-tracker-'));
  for (const item of trades) await saveEntry(root, item);
  /** Saves replies where each sold option costs `short` [bid, ask] and each bought one 0.05 x 0.06. */
  const capture = (step, clock, { short = ['0.20', '0.21'], price = '600.00', skip = [], quoteClock = clock, on = date } = {}) => {
    const asOf = new Date(at(quoteClock, on) - 10_000).toISOString();
    return writeCapture(root, step.captureId, {
      'get_equity_quotes.json': { data: { results: [{ quote: { symbol: 'SPY', last_trade_price: price, venue_last_trade_time: asOf } }] } },
      'get_option_quotes.json': { data: { results: step.get_option_quotes.instrument_ids.filter(id => !skip.includes(id)).map(id => {
        const [bid, ask] = /594|606/.test(id) ? short : ['0.05', '0.06'];
        return { quote: { instrument_id: id, bid_price: bid, ask_price: ask, updated_at: asOf } };
      }) } }
    });
  };
  const check = async (clock, step, options) => {
    await capture(step, clock, options);
    return runCheck({ root, captureId: step.captureId, config, settings, now: at(clock, options?.on) });
  };
  const start = (clock, on) => startRun({ root, settings, now: at(clock, on) });
  /** A whole run: start, fetch, and check once. */
  const run = async (clock, options) => check(clock, (await start(clock, options?.on)).capture, options);
  return { root, check, start, run };
}

test('a quiet check holds, asks for each option once, and stops until the next schedule', async () => {
  const { root, start, check } = await day();
  const run = await start('10:00');
  assert.equal(run.do, 'CAPTURE');
  assert.equal(run.capture.get_option_quotes.instrument_ids.length, 4);
  assert.equal(run.capture.chart.get_equity_historicals.start_time, '2026-12-29T14:30:00Z');
  const result = await check('10:00:40', run.capture);
  assert.deepEqual([result.trades[0].mark, result.trades[0].natural, result.closes, result.next], [0.3, 0.32, [], { do: 'STOP' }]);
  await assert.rejects(runCheck({ root, captureId: run.capture.captureId, config, settings, now: at('10:01') }), /already checked/);
  await assert.rejects(runCheck({ root, captureId: 'made-up-1', config, settings, now: at('10:01') }), /captureId that start/);
});

test('each exit is saved once, sent until the trade closes, and readable by Action', async () => {
  for (const [short, reason] of [[['0.12', '0.13'], 'TAKE_PROFIT'], [['0.66', '0.68'], 'STOP_LOSS']]) {
    const { root, run } = await day();
    const hit = await run('11:00', { short });
    assert.deepEqual(hit.closes, [{ tradeId: trade().id, message: `Close ${trade().id}: ${reason}` }]);
    assert.equal((await trackerExit(root, trade())).reason, reason);
    // The price moved back, but the exit stands and is sent again. A long wait is reported.
    assert.match((await run('11:05')).closes[0].message, new RegExp(reason));
    const late = await run('11:12');
    assert.match(late.tell[0], /should have closed 12 minutes ago/);
    assert.equal((await trackerExit(root, trade())).at, new Date(at('11:00')).toISOString());
  }
});

test('everything closes at 3:15 PM even with no price, and not a minute before', async () => {
  const { run } = await day();
  assert.deepEqual((await run('15:14')).closes, []);
  const { root, start } = await day();
  const step = (await start('15:15')).capture;
  const result = await runCheck({ root, captureId: step.captureId, config, settings, now: at('15:16') });
  assert.match(result.closes[0].message, /TIME$/);
  assert.match(result.trades[0].problem, /capture not found/);
});

test('a missing or old quote is never called safe, and a long gap is reported', async () => {
  const { run } = await day();
  const missing = await run('09:55', { skip: ['SPY-P-594'] });
  assert.deepEqual([missing.trades[0].mark, missing.closes, missing.next.do], [null, [], 'CHECK_AGAIN']);
  const old = await run('10:06', { quoteClock: '09:58' });
  assert.equal(old.trades[0].mark, null);
  assert.match(old.tell[0], /no price for 16 minutes/);
});

test('near the loss exit it checks each minute, but ends before the next scheduled run', async () => {
  const { start, check } = await day();
  const tight = { short: ['0.50', '0.51'] };
  let step = (await start('12:00')).capture;
  const counts = [];
  for (const clock of ['12:00:30', '12:01:40', '12:02:50', '12:04:10']) {
    const result = await check(clock, step, tight);
    counts.push(result.next.do);
    step = result.next.capture;
  }
  assert.deepEqual(counts, ['CHECK_AGAIN', 'CHECK_AGAIN', 'CHECK_AGAIN', 'STOP']);
  assert.equal((await start('12:04:30')).why, 'Another run checked a moment ago');
});

test('broken levels and a near strike are logged once as warnings and close nothing', async () => {
  const { run } = await day();
  const first = await run('13:00', { price: '605.50' });
  assert.deepEqual(first.trades[0].newWarnings.map(item => item.code), ['NEAR_SOLD_CALL', 'RESISTANCE_BROKEN']);
  assert.deepEqual(first.closes, []);
  assert.deepEqual((await run('13:05', { price: '605.60' })).trades[0].newWarnings, []);
  assert.deepEqual((await run('13:10', { price: '606.10' })).trades[0].newWarnings.map(item => item.code), ['PAST_SOLD_CALL']);
});

const bars = closes => closes.map((close, i) => ({ start: at('09:30') + i * 300_000, close }));
test('finds EMA crossovers on finished bars only', async () => {
  const closes = [...Array(30).fill(0).map((_, i) => 600 - i * 0.1), 600, 603, 606];
  const now = at('09:30') + closes.length * 300_000;
  const [cross, ...more] = emaCrossovers({ bars: bars(closes), since: 0, now });
  assert.deepEqual([cross.code, more.length], ['EMA_CROSS_UP', 0]);
  assert.deepEqual(emaCrossovers({ bars: bars(closes), since: Date.parse(cross.at), now }), []);
  assert.deepEqual(emaCrossovers({ bars: bars(closes), since: 0, now: Date.parse(cross.at) - 1 }), []);
});

test('the chart is looked at every 30 minutes and a bad reply never stops the price check', async () => {
  const { root, start, check } = await day();
  const step = (await start('12:15')).capture;
  const closes = [...Array(30).fill(0).map((_, i) => 600 - i * 0.1), 600, 603, 606];
  await writeCapture(root, step.chart.captureId, { 'get_equity_historicals.json': { data: { results: [{ symbol: 'SPY', interval: '5minute', bounds: 'regular',
    bars: bars(closes).map(bar => ({ begins_at: new Date(bar.start).toISOString(), close_price: String(bar.close) })) }] } } });
  assert.deepEqual((await check('12:15:30', step)).trades[0].newWarnings.map(item => item.code), ['EMA_CROSS_UP']);
  assert.equal((await start('12:20')).capture.chart, undefined);
  const next = (await start('12:46')).capture;
  await writeCapture(root, next.chart.captureId, { 'get_equity_historicals.json': { data: { results: [] } } });
  const result = await check('12:46:30', next);
  assert.match(result.chartProblem, /Too few/);
  assert.equal(result.trades[0].mark, 0.3);
});

test('the report shows real gaps, missed runs, late-stop cost and usage, then the day is done', async () => {
  const { root, run, start } = await day();
  await recordUsage({ root, percent: '30', now: at('09:45') });
  await run('09:55');
  await run('10:00');
  await run('10:22', { short: ['0.80', '0.82'] });
  await saveExit({ root, trade: (await readTrades(root))[0], debit: 1.54, reasons: [], now: at('10:23') });
  await recordUsage({ root, percent: '34.5', now: at('10:24') });
  assert.match((await start('10:25')).why, /new trades may still open/);
  const report = await makeReport({ root, settings, now: at('10:25') });
  assert.deepEqual([report.trades[0].typicalMinutes, report.trades[0].longestMinutes, report.trades[0].pastStopDollars], [5, 22, 31]);
  assert.deepEqual([report.runs.scheduledSlots, report.runs.slotsWithNoRun, report.usage.used], [7, 3, 4.5]);
  assert.match(report.lines.join('\n'), /longest wait 22 minutes[\s\S]*\$31\.00 past the loss exit/);
  assert.equal((await start('12:15')).why, 'Today is finished');
});

test('the scorecard splits results by when a trade opened, and compares only groups big enough', () => {
  const made = (clock, count) => Array.from({ length: count }, (_, i) => trade({ id: `${clock}-${i}`, openedAt: new Date(at(clock)).toISOString(), exit: { profit: 10, reasons: [] } }));
  const iwm = made('10:30', 3).map(item => ({ ...item, symbol: 'IWM' }));
  assert.deepEqual(Object.values(buildScorecard([...made('09:59', 2), ...iwm], ['IWM']).taken).map(item => item.finished).sort(), [2, 3], 'IWM is scored apart');
  const card = buildScorecard([...made('09:59', 20), ...made('10:00', 1), ...made('11:55', 2)]);
  const times = card.taken['condor d10-tp50'].entryTimes;
  assert.deepEqual(Object.entries(times).map(([name, item]) => [name, item.finished]), [['before 10:00', 20], ['10:00 to 11:00', 1], ['11:00 or later', 2]]);
  assert.deepEqual(card.lines.filter(line => /opened/.test(line)), ['condor d10-tp50 opened before 10:00 ET: 20 finished, 20 won, $10.00 each on average.']);
});

test('a trade that opens late in the morning is watched, and the day still ends with one report', async () => {
  for (const { entryWindow } of [config.condor, config.putSpread]) assert.ok(entryWindow.to < settings.earliestReport, 'the report waits until no more trades can open');
  const { root, run, start } = await day();
  await run('10:00');
  await saveExit({ root, trade: (await readTrades(root))[0], debit: 0.2, reasons: [], now: at('10:01') });
  assert.equal((await start('10:05')).do, 'STOP');
  const late = trade({ id: `${date}-QQQ-condor-d10-tp50`, openedAt: new Date(at('11:57')).toISOString() });
  await saveEntry(root, late);
  const first = await run('12:00');
  assert.deepEqual([first.trades.map(item => item.tradeId), first.tell], [[late.id], []]);
  await saveExit({ root, trade: late, debit: 0.2, reasons: [], now: at('12:01') });
  assert.equal((await start('12:10')).do, 'STOP');
  assert.equal((await start('12:15')).do, 'REPORT');
  const report = await makeReport({ root, settings, now: at('12:15') });
  assert.equal(report.trades.find(item => item.tradeId === late.id).longestMinutes, 3);
  assert.equal((await start('12:20')).why, 'Today is finished');
});

test('no trades, a closed market, and bad settings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'condor-none-'));
  assert.equal((await startRun({ root, settings, now: at('10:00') })).why, 'No trade is open');
  assert.equal((await startRun({ root, settings, now: at('10:00', '2027-01-01') })).why, 'The market is closed');
  assert.throws(() => validateSettings({ ...settings, scheduleMinutes: 1 }), /at most every 5 minutes/);
  assert.equal(watchGaps({ openedAt: trade().openedAt, endedAt: new Date(at('10:50')).toISOString(), checks: [] }).longestMinutes, 60);
});

test('a put spread stays open past 3:15 PM and overnight, and closes the day before it expires', async () => {
  const { run, start } = await day([spread()]);
  const first = (await start('12:00')).capture;
  assert.equal(first.get_option_quotes.instrument_ids.length, 2);
  assert.equal(first.chart, undefined);
  // The sold put costs 0.20 x 0.21 and the bought one 0.05 x 0.06, so it costs $16 to buy back; the test exit needs more.
  const hold = { short: ['0.40', '0.41'] };
  assert.deepEqual((await run('15:20', hold)).closes, []);
  assert.deepEqual((await run('15:14', { ...hold, on: '2027-01-07' })).closes, []);
  const last = await run('15:15', { ...hold, on: '2027-01-07' });
  assert.deepEqual(last.closes, [{ tradeId: spread().id, message: `Close ${spread().id}: TIME` }]);
});

test('a put spread takes profit days later, and its exit is saved where Action looks', async () => {
  const { root, run } = await day([spread()]);
  const hit = await run('09:50', { short: ['0.20', '0.21'], on: '2027-01-04' });
  assert.match(hit.closes[0].message, /TAKE_PROFIT$/);
  assert.equal((await trackerExit(root, spread())).at, new Date(at('09:50', '2027-01-04')).toISOString());
  // The first check of a new day is not a 5-day gap.
  assert.deepEqual(hit.tell, []);
});

test('the two profit copies of a condor close on their own', async () => {
  const early = trade({ id: `${date}-SPY-condor-d10-tp25`, variant: 'd10-tp25', takeProfit: 0.3 });
  const { run } = await day([early, trade()]);
  assert.deepEqual((await run('11:00', { short: ['0.18', '0.19'] })).closes.map(item => item.tradeId), [early.id]);
});

test('a blocked trade is finished here, never sent to Action, and scored apart', async () => {
  const blocked = spread({ id: `${date}-QQQ-blocked`, blocked: true, blockedBy: { code: 'WEEKLY_LIMIT', text: 'over $600' }, signals: { ema: true } });
  const { root, run } = await day([trade({ signals: { ema: true, rsi: 55 } }), blocked]);
  const result = await run('11:00', { short: ['0.12', '0.13'] });
  assert.deepEqual(result.closes.map(item => item.tradeId), [trade().id]);
  assert.equal((await readBlocked(root))[0].exit.reasons[0].code, 'TAKE_PROFIT');
  await saveExit({ root, trade: (await readTrades(root))[0], debit: 0.2, reasons: [{ code: 'TAKE_PROFIT', text: '' }], now: at('11:01') });
  const card = await scorecard({ root, config });
  assert.deepEqual([card.taken['condor d10-tp50'].wins, card.taken.put_spread, card.blocked.put_spread.finished], [1, undefined, 1]);
  assert.deepEqual(Object.keys(card.taken['condor d10-tp50'].signals), ['ema']);
  assert.match(card.lines.join('\n'), /too few to judge[\s\S]*put_spread, blocked by a limit: 1 finished/);
});

test('with a put spread still open, the day ends with one report near the close', async () => {
  const { root, run, start } = await day([spread()]);
  const hold = { short: ['0.40', '0.41'] };
  assert.equal((await start('09:40')).why, 'Checks start at 09:45 Eastern');
  assert.equal((await run('15:35', hold)).next.do, 'STOP');
  assert.equal((await run('15:40', hold)).next.do, 'REPORT');
  const report = await makeReport({ root, settings, now: at('15:41') });
  assert.deepEqual([report.finished, report.notClosed], [true, []]);
  assert.match(report.lines[0], /still open, \+\$3\./);
  assert.equal((await start('15:45')).why, 'Today is finished');
  assert.equal((await start('09:45', '2026-12-31')).do, 'CAPTURE');
  assert.match((await start('09:45', '2027-01-11')).tell[0], /expired without being closed/);
});
