import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { calmReadings, judgeCalm, linesNow, vwapReading } from '../src/condor/ta-calm.mjs';
import { emaOutOfReach, judgePutSpread, putSpreadReadings, supportState } from '../src/condor/ta-put-spread.mjs';
import { pricedInMove, turningPoints } from '../src/condor/ta-levels.mjs';
import { barsFor, finishedBars, twoHourBars } from '../src/condor/ta-bars.mjs';
import { answerFor, dailyPath, readDailyResult, writeDailyResult } from '../src/condor/daily-result.mjs';
import { closeMinute, easternClock, isSession } from '../src/swing/robinhood-raw.mjs';

const settings = JSON.parse(await readFile(new URL('../config/condor-ta.json', import.meta.url), 'utf8'));
const run = promisify(execFile);
const DAY = '2027-03-02'; // a Tuesday, winter time, long enough into 2027 for a full history
const at = (time, date = DAY) => Date.parse(`${date}T${time}:00-05:00`);
const iso = ms => new Date(ms).toISOString();

const quiet = { emaGapPct: 0.02, emaSlopePct: -0.01, spreading: false, barsSinceCross: 12, rsi5m: 52, rsi1h: 55, vwapFurthestPct: 0.1 };
const judge = (extra, rsiDecides = true) => judgeCalm({ ...quiet, ...extra }, { ...settings.calm, rsiDecides });
const codes = result => result.reasons.map(reason => reason.code);

test('calm readings are GO, and each limit skips on its own', () => {
  assert.equal(judge().decision, 'GO');
  for (const [extra, code] of [[{ emaGapPct: -0.11 }, 'EMA_APART'], [{ emaSlopePct: 0.2 }, 'EMA_NOT_FLAT'],
    [{ barsSinceCross: 2, spreading: true }, 'FRESH_CROSS'], [{ rsi5m: 61 }, 'RSI_5M'], [{ rsi1h: 39.9 }, 'RSI_1H'], [{ vwapFurthestPct: 0.21 }, 'AWAY_FROM_VWAP']]) {
    assert.deepEqual([judge(extra).decision, codes(judge(extra))], ['SKIP', [code]]);
  }
  assert.equal(judge({ rsi5m: 40, rsi1h: 60, emaGapPct: 0.1 }).decision, 'GO', 'a reading on the limit still counts as calm');
  assert.equal(judge({ barsSinceCross: 2, spreading: false }).decision, 'GO', 'a fresh cross that is closing again is not a trend');
});

test('while RSI is only recorded, it is noted but never skips', () => {
  assert.equal(settings.calm.rsiDecides, false);
  const result = judge({ rsi5m: 75, rsi1h: 30 }, false);
  assert.equal(result.decision, 'GO');
  assert.equal(result.rsiNotes.length, 2);
  assert.deepEqual(codes(judge({ emaGapPct: 0.3, rsi5m: 75 }, false)), ['EMA_APART']);
});

test('a steady climb reads as a trend and a flat wobble reads as calm', () => {
  const read = move => calmReadings({ fiveMinute: Array.from({ length: 100 }, (_, i) => move(i)), hourly: Array.from({ length: 80 }, (_, i) => move(i)), price: move(100), settings: settings.calm });
  const climb = read(i => 600 + i * 0.5);
  assert.ok(climb.emaGapPct > 0.1 && climb.emaSlopePct > 0.1 && climb.rsi5m > 90);
  assert.equal(judgeCalm({ ...climb, vwapFurthestPct: 0 }, settings.calm).decision, 'SKIP');
  const wobble = read(i => 600 + (i % 4 < 2 ? 0.2 : -0.2));
  assert.ok(Math.abs(wobble.rsi5m - 50) < 10 && Math.abs(wobble.emaGapPct) < 0.02);
});

test('VWAP weighs price by volume and reports the furthest close from it', () => {
  const bar = (price, volume) => ({ high: price, low: price, close: price, volume });
  const reading = vwapReading([bar(600, 300), bar(606, 100)]);
  assert.equal(reading.vwap, 601.5);
  assert.equal(reading.vwapFurthestPct, 0.748);
  assert.throws(() => vwapReading([bar(600, 0)]), /no volume/);
});

test('at 10:00 the condor uses the nearest 9:00 lines the price has not passed', () => {
  const level = { previousDay: { low: 595, high: 602 }, daily: { support: [590], resistance: [606, 610] }, twoHour: { support: [598, 594], resistance: [603] } };
  assert.deepEqual(linesNow(level, 600), { support: 598, resistance: 602 });
  assert.deepEqual(linesNow(level, 604), { support: 598, resistance: 606 });
  assert.deepEqual(linesNow(level, 620), { support: 598, resistance: null });
});

// 60 days: a low at 590 well before the end, then a price path the test chooses.
const dailyPath60 = tail => [...Array.from({ length: 60 - tail.length }, (_, i) => (i === 40 ? 590 : 600 + (i % 2))), ...tail]
  .map((close, i) => ({ date: `d${i}`, close, high: close + 1, low: close - 1 }));

test('support holds until a close or the price now is clearly below it', () => {
  const state = (tail, price) => supportState({ daily: dailyPath60(tail), price, settings: settings.putSpread });
  assert.deepEqual([state([599, 597, 595, 594, 595], 596).tested, state([599, 597, 595, 594, 595], 596).holds], [589, true]);
  assert.equal(state([599, 597, 595, 594, 595], 587).holds, true, 'within the 0.5% allowance');
  assert.equal(state([599, 597, 595, 594, 595], 585).holds, false);
  assert.equal(state([599, 597, 580, 594, 595], 596).holds, false, 'a recent close below still counts after a bounce');
});

test('the put spread needs support and the daily 9 EMA above the 20; RSI and the dip are only recorded', () => {
  const holds = { tested: 589, next: 589, holds: true, lowestClose: 594 };
  const judged = (signals, support = holds, extra = {}) => judgePutSpread({ aboveAveragePct: 0.5, rsi: { hourly: 46, hourlyLow: 38 }, support,
    signals: { ema: false, emaHourlyCross: false, rsi: false, dipStrict: false, dipLoose: false, ...signals } }, { ...settings.putSpread, ...extra });
  assert.equal(judged({ ema: true }).decision, 'GO');
  assert.deepEqual(codes(judged({ emaHourlyCross: true, rsi: true, dipStrict: true, dipLoose: true })), ['NO_REQUIRED_SIGNAL']);
  assert.deepEqual(codes(judged({ ema: true }, { ...holds, holds: false })), ['SUPPORT_BROKE']);
  assert.deepEqual(codes(judged({ ema: true }, { ...holds, next: null })), ['NO_LINE']);

  const twoOfThree = { requiredSignals: [], signalsNeeded: 2 };
  assert.equal(judged({ rsi: true, dipLoose: true }, holds, twoOfThree).decision, 'GO', 'the 2 of 3 rule still works from the settings');
  assert.deepEqual(codes(judged({ ema: true }, holds, twoOfThree)), ['FEW_SIGNALS']);
  assert.deepEqual(codes(judged({ ema: true, dipLoose: true }, holds, { ...twoOfThree, dipRule: 'strict' })), ['FEW_SIGNALS']);
});

test('the RSI signal needs a low reading first and then a turn up', () => {
  const read = tail => putSpreadReadings({ daily: dailyPath60([]), price: tail.at(-1), settings: settings.putSpread,
    hourly: [...Array.from({ length: 60 }, (_, i) => 600 + (i % 2)), ...tail.slice(0, -1)].map(close => ({ close })) });
  const turned = read([598, 596, 594, 592, 590, 593, 597]);
  assert.ok(turned.rsi.hourlyLow <= 40);
  assert.equal(turned.signals.rsi, true);
  assert.equal(read([598, 596, 594, 592, 590, 588]).signals.rsi, false, 'still falling');
  assert.equal(read([600, 601, 600, 601]).signals.rsi, false, 'never low');
});

test('turning points, two-hour bars, and finished candles', () => {
  const bar = (low, high = low + 1) => ({ low, high });
  assert.deepEqual(turningPoints([bar(5), bar(4), bar(1), bar(4), bar(5), bar(9), bar(5), bar(4)], 2), { lows: [1], highs: [10] });
  const hourly = ['a', 'a', 'a', 'b', 'b'].map((date, i) => ({ date, close: i, high: 10 + i, low: 5 - i }));
  assert.deepEqual(twoHourBars(hourly).map(({ date, close, high, low }) => [date, close, high, low]), [['a', 1, 11, 4], ['a', 2, 12, 3], ['b', 4, 14, 1]]);
  const five = [{ start: at('09:35') }, { start: at('09:40') }];
  assert.equal(finishedBars(five, '5minute', at('09:44')).length, 1);
  assert.equal(finishedBars(five, '5minute', at('09:45')).length, 2);
});

test('the priced-in move needs a call and a put at one strike near the price', () => {
  const option = (type, strike, bid, extra = {}) => ({ underlying: 'SPY', expiration: DAY, type, strike, bid, ask: bid + 0.1, asOf: iso(at('09:00')), ...extra });
  const move = options => pricedInMove({ options, symbol: 'SPY', date: DAY, price: 600.2 });
  assert.equal(move([option('call', 600, 1.95), option('put', 600, 1.75), option('call', 601, 1), option('put', 601, 2)]).points, 3.8);
  assert.equal(move([option('call', 600, 1.95), option('put', 601, 1.75)]), null);
  assert.equal(move([option('call', 600, 0), option('put', 600, 0)]), null);
  assert.equal(move([option('call', 600, 2, { expiration: '2027-03-03' }), option('put', 600, 2)]), null);
});

test('bars with an unknown interval, extended hours, or a missing price are refused', () => {
  const file = item => [{ name: 'f.json', tool: 'get_equity_historicals', data: { data: { results: [{ symbol: 'SPY', ...item }] } } }];
  assert.throws(() => barsFor(file({ interval: '10minute', bars: [] }), 'SPY', '5minute'), /interval 10minute/);
  assert.throws(() => barsFor(file({ interval: '5minute', bounds: 'extended', bars: [] }), 'SPY', '5minute'), /bounds extended/);
  assert.throws(() => barsFor(file({ interval: '5minute', bars: [{ begins_at: iso(at('09:30')), close_price: null, high_price: 1, low_price: 1 }] }), 'SPY', '5minute'), /close_price is missing/);
  assert.deepEqual(barsFor(file({ interval: '5minute', bars: [{ begins_at: iso(at('09:30')), interpolated: true, close_price: 1, high_price: 1, low_price: 1 }] }), 'SPY', '5minute'), []);
});

// ---- The whole flow through the command line, from saved Robinhood replies. ----

/** Trading days (YYYY-MM-DD) before DAY, oldest first. */
function sessions(count) {
  const out = [];
  for (let time = Date.parse(`${DAY}T00:00:00Z`) - 86_400_000; out.length < count; time -= 86_400_000) {
    const date = iso(time).slice(0, 10);
    if (isSession(date)) out.unshift(date);
  }
  return out;
}

/** A project folder with one capture of SPY, QQQ, and IWM as TA Agent would save it. */
async function project() {
  const root = await mkdtemp(join(tmpdir(), 'condor-ta-'));
  for (const name of ['condor-ta.json', 'condor.json']) await cp(resolve('config', name), join(root, 'config', name));
  const go = () => ({ decision: 'GO', reasons: [{ code: 'QUIET', text: 'Nothing big today' }] });
  const both = () => ({ SPY: go(), QQQ: go(), IWM: go() });
  const research = change => {
    const result = { schemaVersion: 1, check: 'research', date: DAY, createdAt: iso(at('08:45')), symbols: both(), putSpread: both() };
    change?.(result);
    return writeDailyResult({ root, result });
  };
  await research();
  const save = async (captureId, { time, price = 600, today = [], drop = [], optionTime = time }) => {
    const folder = join(root, 'outputs/robinhood-raw', captureId);
    await mkdir(folder, { recursive: true });
    const write = (name, results) => writeFile(join(folder, name), JSON.stringify({ data: { results } }));
    const row = (ms, close, size) => ({ begins_at: iso(ms), close_price: String(close), high_price: String(close + size), low_price: String(close - size), volume: 1000 });
    const all = (interval, bars) => ['SPY', 'QQQ', 'IWM'].map(symbol => ({ symbol, interval, ...(interval === 'day' ? {} : { bounds: 'regular' }), bars }));
    const days = sessions(80);
    const wave = [0, 2, 4, 2, 0, -2, -4, -2];
    if (!drop.includes('day')) await write('get_equity_historicals-1.json', all('day', days.map((date, i) => ({ ...row(0, 600 + wave[(days.length - 1 - i) % 8], 3), begins_at: `${date}T00:00:00Z` }))));
    await write('get_equity_historicals-2.json', all('hour', days.slice(-21).flatMap((date, d) => Array.from({ length: 7 }, (_, h) =>
      row(at('09:30', date) + h * 3_600_000, 600 + wave[(d * 7 + h) % 8] / 2, 0.5)))));
    await write('get_equity_historicals-3.json', all('5minute', [
      ...days.slice(-3).flatMap(date => Array.from({ length: 78 }, (_, i) => row(at('09:30', date) + i * 300_000, 600 + (i % 4 < 2 ? 0.2 : -0.2), 0.1))),
      ...today.map((close, i) => row(at('09:30') + i * 300_000, close, 0.1))]));
    await write('get_equity_quotes.json', ['SPY', 'QQQ', 'IWM'].map(symbol => ({ quote: { symbol, last_trade_price: '600', venue_last_trade_time: iso(at('16:00', days.at(-1))),
      last_non_reg_trade_price: String(price), venue_last_non_reg_trade_time: iso(at(time)) } })));
    if (!drop.includes('options')) {
      const strike = Math.round(price);
      const legs = ['SPY', 'QQQ', 'IWM'].flatMap(symbol => ['call', 'put'].map(type => ({ id: `${symbol}-${type}`, chain_symbol: symbol, expiration_date: DAY, type, strike_price: String(strike) })));
      await write('get_option_instruments.json', legs);
      await write('get_option_quotes.json', legs.map(({ id }) => ({ quote: { instrument_id: id, bid_price: '1.90', ask_price: '2.10', updated_at: iso(at(optionTime)) } })));
    }
    return captureId;
  };
  const ta = async (time, ...args) => {
    // A refusal comes back as { error } so a test can read its message.
    try {
      const { stdout } = await run(process.execPath, ['--import', resolve('test/helpers/fixed-clock.mjs'), resolve('src/ta-cli.mjs'), ...args],
        { cwd: root, env: { ...process.env, TEST_NOW: String(at(time)) } });
      return JSON.parse(stdout);
    } catch (error) {
      return { error: error.stderr };
    }
  };
  return { root, save, ta, research };
}
const CALM = [600.2, 600.2, 599.8, 599.8, 600, 600, 600];

const CLIMB = [601, 603, 604, 606, 607, 608, 609];

test('9:00 levels then a check: both answers are written with what Action needs, and the goes to send', async () => {
  const { root, save, ta } = await project();
  await save('levels-1', { time: '08:59', price: 601, optionTime: '08:59' });
  const first = await ta('09:00', 'levels', 'levels-1');
  assert.equal(first.error, undefined);
  const levels = first.symbols.SPY;
  assert.equal(levels.decision, 'GO');
  assert.deepEqual([levels.previousDay.high, levels.previousDay.low, levels.overnightMove.points, levels.pricedInMove.points], [603, 597, 1, 4]);
  assert.equal(levels.support, Math.max(597, ...levels.daily.support, ...levels.twoHour.support));

  const due = await ta('09:50', 'due');
  assert.equal(due.check.length, 6);
  assert.equal(due.levelsMissing, false);
  assert.deepEqual(due.replies.fiveMinute, ['SPY', 'QQQ', 'IWM']);
  await save('one', { time: '09:50', today: [599.8, 599.8, 599.8, 599.9] });
  const one = await ta('09:51', 'calm', 'one');
  assert.equal(one.error, undefined);
  assert.equal(one.condor.QQQ.decision, 'GO', one.tell.join(' '));
  assert.ok(one.tellAction.includes('Open: condor SPY') && one.tellAction.includes('Open: condor QQQ'));
  assert.equal(one.tellAction.at(-1), 'Open: condor IWM');
  assert.equal(one.tellAction.includes('Open: put_spread SPY'), one.putSpread.SPY.decision === 'GO');
  assert.equal(one.tell.length, 6, 'Mathew gets the first check in full');
  const saved = await readDailyResult({ root, check: 'calm', now: at('09:52') });
  const condor = answerFor(saved, 'condor', 'SPY');
  assert.deepEqual([condor.expectedMove.low, condor.expectedMove.high, condor.expectedMove.points], [596, 604, 4]);
  assert.ok(condor.support < 600 && condor.resistance > 600);
  assert.equal(condor.signals.ema && condor.signals.vwap, true);
  assert.equal(condor.checkedAt.slice(0, 16), iso(at('09:51')).slice(0, 16));
  const put = answerFor(saved, 'putSpread', 'SPY');
  assert.equal(put.checked, true);
  assert.ok(put.support < 600);
  assert.deepEqual(Object.keys(put.signals).sort(), ['dipLoose', 'dipStrict', 'ema', 'emaHourlyCross', 'rsi']);
  assert.match((await ta('09:52', 'levels', 'levels-1')).error, /already used the levels/);

  await save('two', { time: '09:55', today: [599.8, 599.8, 599.8, 599.9, 600] });
  const two = await ta('09:56', 'calm', 'two');
  assert.deepEqual([one.condor.SPY.checks, two.condor.SPY.checks], [1, 2]);
  assert.deepEqual(two.tell, []);
  assert.match((await ta('09:54', 'calm', 'one')).error, /newer check is already saved/);
  const log = (await readFile(join(root, 'state/condor', DAY, 'calm-checks.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(log.map(line => line.rawCapture), ['one', 'two']);
});

test('missing data never leaves an older GO in place, and one answer never blocks the other', async () => {
  const { root, save, ta } = await project();
  await save('good', { time: '10:00', today: CALM });
  assert.equal((await ta('10:00', 'due')).levelsMissing, true);
  let check = await ta('10:01', 'calm', 'good');
  assert.deepEqual(codes(check.condor.SPY), ['NO_LEVELS']);
  assert.equal(check.condor.SPY.dayFinal, false);
  assert.equal(check.putSpread.SPY.checked, true, 'the put spread does not need the 9:00 levels');

  await save('no-daily', { time: '10:00', drop: ['day'] });
  assert.deepEqual(codes((await ta('10:02', 'levels', 'no-daily')).symbols.QQQ), ['DATA_MISSING']);
  assert.equal((await ta('10:03', 'levels', 'good')).symbols.QQQ.decision, 'GO', 'levels can be fixed before a condor has used them');
  assert.equal((await ta('10:03', 'calm', 'good')).condor.SPY.decision, 'GO');

  const fail = async (time, id, options) => {
    await save(id, options);
    const result = await ta(time, 'calm', id);
    assert.equal(result.condor.SPY.decision, 'SKIP');
    assert.deepEqual(result.tellAction.filter(line => line.includes('condor')), []);
    return { text: result.condor.SPY.reasons[0].text, tell: result.tell.join(' ') };
  };
  assert.match((await fail('10:06', 'gap', { time: '10:05', today: CALM.slice(0, 4) })).text, /4 finished 5-minute candles from today, 7 expected/);
  const second = await fail('10:11', 'no-options', { time: '10:10', today: [...CALM, 600], drop: ['options'] });
  assert.match(second.text, /expected move is unknown/);
  assert.equal(second.tell, '');
  const third = await fail('10:16', 'old-options', { time: '10:15', today: [...CALM, 600, 600], optionTime: '09:40' });
  assert.match(third.text, /too old for the expected move/);
  assert.match(third.tell, /SPY condor could not be checked 3 times in a row/);
  await save('stale', { time: '10:16', today: [...CALM, 600, 600] });
  assert.match((await ta('10:23', 'calm', 'stale')).condor.SPY.reasons[0].text, /not from the last 5 minutes/);

  await rm(dailyPath(root, DAY, 'calm'));
  await save('early', { time: '09:49', today: CALM.slice(0, 3) });
  assert.match((await ta('09:51', 'calm', 'early')).condor.SPY.reasons[0].text, /last candle before 09:50 had not finished/);
  await ta('10:01', 'calm', 'no-daily');
  assert.deepEqual(codes(answerFor(await readDailyResult({ root, check: 'calm', now: at('10:02') }), 'putSpread', 'QQQ')), ['DATA_MISSING']);
});

test('a run stops when nothing can open, and only checks what still can', async () => {
  const { save, ta, research } = await project();
  await save('levels', { time: '09:00' });
  await ta('09:01', 'levels', 'levels');
  for (const time of ['09:49', '12:01']) assert.deepEqual((await ta(time, 'due')).check, [], time);
  await research(result => { result.symbols.QQQ.decision = 'SKIP'; result.putSpread.SPY.decision = 'SKIP'; result.putSpread.QQQ.decision = 'SKIP'; result.symbols.IWM.decision = 'SKIP'; result.putSpread.IWM.decision = 'SKIP'; });
  const due = await ta('10:00', 'due');
  assert.deepEqual(due.check, [{ strategy: 'condor', symbol: 'SPY' }]);
  assert.deepEqual(due.replies, { quotes: ['SPY'], hour: ['SPY'], fiveMinute: ['SPY'], expectedMoveOptions: ['SPY'] });
  // The price ran away from VWAP, which no later check can undo.
  await save('jump', { time: '10:00', price: 609, today: CLIMB });
  const jump = await ta('10:01', 'calm', 'jump');
  assert.equal(jump.condor.SPY.dayFinal, true);
  assert.deepEqual([codes(jump.condor.QQQ), codes(jump.putSpread.SPY)], [['NOT_CHECKED'], ['NOT_CHECKED']]);
  assert.match((await ta('10:05', 'due')).next, /Nothing left/);
  await save('calm-again', { time: '10:05', today: CALM });
  assert.match((await ta('10:06', 'calm', 'calm-again')).error, /nothing to check/);
});

test('a put spread skip is final for the day only when a 2% rise would not lift the daily 9 EMA', () => {
  const reach = closes => emaOutOfReach({ daily: closes.map(close => ({ close })), price: closes.at(-1), settings: settings.putSpread });
  assert.equal(reach(Array.from({ length: 60 }, (_, i) => 700 - i * 3)), true);
  assert.equal(reach(Array.from({ length: 60 }, (_, i) => 600 - i * 0.01)), false);
  assert.equal(reach(Array.from({ length: 60 }, (_, i) => 500 + i)), false);
});

test('a sharp open skips the condor with the reasons, and a price past every line has no level', async () => {
  const { save, ta } = await project();
  await save('morning', { time: '09:00' });
  await ta('09:01', 'levels', 'morning');
  await save('jump', { time: '10:00', price: 609, today: CLIMB });
  const { SPY } = (await ta('10:01', 'calm', 'jump')).condor;
  assert.equal(SPY.decision, 'SKIP');
  for (const code of ['PAST_LEVELS', 'EMA_APART', 'AWAY_FROM_VWAP']) assert.ok(codes(SPY).includes(code), code);
  assert.ok(SPY.rsiNotes.length > 0);

  const other = await project();
  await other.save('high', { time: '09:00', price: 650 });
  const { symbols } = await other.ta('09:01', 'levels', 'high');
  assert.deepEqual([symbols.SPY.decision, symbols.SPY.resistance, codes(symbols.SPY)[0]], ['SKIP', null, 'NO_LINE']);
});

test('the days technicals.md asks for are enough on every market day, holidays included', async () => {
  const rules = await readFile(resolve('grok-bot/technicals.md'), 'utf8');
  const daysBack = interval => [...rules.matchAll(new RegExp(`\`interval\` \`${interval}\`.*?\`start_time\` (\\d+) days ago`, 'g'))].map(match => Number(match[1]));
  const [levelsHours, checkHours] = daysBack('hour');
  const dayBefore = (date, back) => iso(Date.parse(`${date}T00:00:00Z`) - back * 86_400_000).slice(0, 10);
  // On 2026-12-30, 35 days of real hourly bars made 67 two-hour bars: 3 on a full day, 2 on a half day.
  const fullDays = (date, back) => Array.from({ length: back - 1 }, (_, i) => dayBefore(date, i + 1)).filter(day => isSession(day));
  const twoHour = (date, back) => fullDays(date, back).reduce((sum, day) => sum + (closeMinute(day) < 960 ? 2 : 3), 0);
  assert.equal(twoHour('2026-12-30', 36), 67);
  let checked = 0;
  for (let date = '2026-12-30'; date <= '2027-12-31'; date = dayBefore(date, -1)) {
    if (!isSession(date)) continue;
    checked += 1;
    assert.ok(twoHour(date, levelsHours) >= settings.levels.twoHourBars + 10, `two-hour bars on ${date}`);
    assert.ok(fullDays(date, checkHours).length * 5 >= 50, `hourly bars on ${date}`);
    for (const back of daysBack('day')) assert.ok(fullDays(date, back).length >= Math.max(settings.levels.dailySessions, settings.putSpread.dailySessions) + 10, `daily bars on ${date}`);
    for (const back of daysBack('5minute')) assert.ok(fullDays(date, back).length >= 2, `5-minute bars on ${date}`);
  }
  assert.ok(checked > 250);
});

test('a damaged setting stops the check instead of loosening it', async () => {
  const { root, save, ta } = await project();
  await save('good', { time: '10:00', today: CALM });
  const broken = structuredClone(settings);
  broken.putSpread.signalsNeeded = '2';
  await writeFile(join(root, 'config/condor-ta.json'), JSON.stringify(broken));
  assert.match((await ta('10:01', 'calm', 'good')).error, /does not understand/);
});

test('the test day is a winter market day', () => assert.equal(easternClock(at('09:45')).minutes, 585));
