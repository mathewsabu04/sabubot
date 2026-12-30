import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { judgeCalm, calmReadings } from '../src/condor/ta-calm.mjs';
import { pricedInMove, turningPoints } from '../src/condor/ta-levels.mjs';
import { barsFor, finishedBars, twoHourBars } from '../src/condor/ta-bars.mjs';
import { dailyPath, readDailyResult } from '../src/condor/daily-result.mjs';
import { easternClock, isSession } from '../src/swing/robinhood-raw.mjs';

const settings = JSON.parse(await readFile(new URL('../config/condor-ta.json', import.meta.url), 'utf8'));
const run = promisify(execFile);
const DAY = '2027-03-02'; // a Tuesday, winter time, long enough into 2027 for a full history
const at = (time, date = DAY) => Date.parse(`${date}T${time}:00-05:00`);
const iso = ms => new Date(ms).toISOString();

const quiet = { emaGapPct: 0.02, emaSlopePct: -0.01, spreading: false, barsSinceCross: 12, rsi5m: 52, rsi1h: 55 };
const judge = (extra, rsiDecides = true) => judgeCalm({ ...quiet, ...extra }, { ...settings.calm, rsiDecides });
const codes = result => result.reasons.map(reason => reason.code);

test('calm readings are GO, and each limit skips on its own', () => {
  assert.equal(judge().decision, 'GO');
  for (const [extra, code] of [[{ emaGapPct: -0.11 }, 'EMA_APART'], [{ emaSlopePct: 0.2 }, 'EMA_NOT_FLAT'],
    [{ barsSinceCross: 2, spreading: true }, 'FRESH_CROSS'], [{ rsi5m: 61 }, 'RSI_5M'], [{ rsi1h: 39.9 }, 'RSI_1H']]) {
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
  assert.equal(judgeCalm(climb, settings.calm).decision, 'SKIP');
  const wobble = read(i => 600 + (i % 4 < 2 ? 0.2 : -0.2));
  assert.ok(Math.abs(wobble.rsi5m - 50) < 10 && Math.abs(wobble.emaGapPct) < 0.02);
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

/** A project folder with one capture of SPY and QQQ as TA Agent would save it. */
async function project() {
  const root = await mkdtemp(join(tmpdir(), 'condor-ta-'));
  await cp(resolve('config/condor-ta.json'), join(root, 'config/condor-ta.json'));
  const save = async (captureId, { time, price = 600, today = [], drop = [] }) => {
    const folder = join(root, 'outputs/robinhood-raw', captureId);
    await mkdir(folder, { recursive: true });
    const write = (name, results) => writeFile(join(folder, name), JSON.stringify({ data: { results } }));
    const row = (ms, close, size) => ({ begins_at: iso(ms), close_price: String(close), high_price: String(close + size), low_price: String(close - size) });
    const all = (interval, bars) => ['SPY', 'QQQ'].map(symbol => ({ symbol, interval, ...(interval === 'day' ? {} : { bounds: 'regular' }), bars }));
    const days = sessions(80);
    const wave = [0, 2, 4, 2, 0, -2, -4, -2];
    if (!drop.includes('day')) await write('get_equity_historicals-1.json', all('day', days.map((date, i) => ({ ...row(0, 600 + wave[(days.length - 1 - i) % 8], 3), begins_at: `${date}T00:00:00Z` }))));
    await write('get_equity_historicals-2.json', all('hour', days.slice(-21).flatMap((date, d) => Array.from({ length: 7 }, (_, h) =>
      row(at('09:30', date) + h * 3_600_000, 600 + wave[(d * 7 + h) % 8] / 2, 0.5)))));
    await write('get_equity_historicals-3.json', all('5minute', [
      ...days.slice(-3).flatMap(date => Array.from({ length: 78 }, (_, i) => row(at('09:30', date) + i * 300_000, 600 + (i % 4 < 2 ? 0.2 : -0.2), 0.1))),
      ...today.map((close, i) => row(at('09:30') + i * 300_000, close, 0.1))]));
    await write('get_equity_quotes.json', ['SPY', 'QQQ'].map(symbol => ({ quote: { symbol, last_trade_price: '600', venue_last_trade_time: iso(at('16:00', days.at(-1))),
      last_non_reg_trade_price: String(price), venue_last_non_reg_trade_time: iso(at(time)) } })));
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
  return { root, save, ta };
}
const CALM = [600.2, 600.2, 599.8, 600];

test('9:00 levels then 9:45 calm: both files are written and calm is GO', async () => {
  const { root, save, ta } = await project();
  await save('levels-1', { time: '08:59', price: 601 });
  const first = await ta('09:00', 'levels', 'levels-1');
  assert.equal(first.error, undefined);
  const levels = first.symbols.SPY;
  assert.equal(levels.decision, 'GO');
  assert.ok(levels.support < 601 && levels.resistance > 601);
  assert.deepEqual([levels.previousDay.high, levels.previousDay.low, levels.overnightMove.points], [603, 597, 1]);
  assert.equal(levels.pricedInMove, null);
  assert.equal(levels.support, Math.max(597, ...levels.daily.support, ...levels.twoHour.support));

  await save('calm-1', { time: '09:45', today: CALM });
  const calm = await ta('09:46', 'calm', 'calm-1');
  assert.deepEqual([calm.symbols.SPY.decision, calm.symbols.QQQ.decision], ['GO', 'GO'], calm.lines.join(' '));
  assert.equal((await readDailyResult({ root, check: 'calm', now: at('10:00') })).symbols.SPY.decision, 'GO');
  assert.match((await ta('09:50', 'calm', 'calm-1')).error, /stands for the day/);
  assert.match((await ta('09:50', 'levels', 'levels-1')).error, /stands for the day/);
});

test('missing levels, stale prices, and the wrong time of day never give GO', async () => {
  const { root, save, ta } = await project();
  await save('good', { time: '09:45', today: CALM });
  let calm = await ta('09:46', 'calm', 'good');
  assert.deepEqual(codes(calm.symbols.SPY), ['NO_LEVELS']);
  assert.match(calm.next, /could not be checked/);

  await save('no-daily', { time: '09:45', drop: ['day'] });
  assert.deepEqual(codes((await ta('09:46', 'levels', 'no-daily')).symbols.QQQ), ['DATA_MISSING']);
  assert.equal((await ta('09:47', 'levels', 'good')).symbols.QQQ.decision, 'GO', 'levels can be fixed before the calm check has its answer');

  assert.match((await ta('09:52', 'calm', 'good')).symbols.SPY.reasons[0].text, /not from the last 5 minutes/);
  await save('early', { time: '09:44', today: CALM });
  assert.match((await ta('09:46', 'calm', 'early')).symbols.SPY.reasons[0].text, /9:40 candle had not finished/);
  await save('gap', { time: '09:45', today: CALM.slice(0, 2) });
  assert.match((await ta('09:46', 'calm', 'gap')).symbols.SPY.reasons[0].text, /2 finished 5-minute candles from today, 3 expected/);
  calm = await ta('09:47', 'calm', 'good');
  assert.equal(calm.symbols.SPY.decision, 'GO', 'a data problem can be fixed inside the window');

  await rm(dailyPath(root, DAY, 'calm'));
  assert.match((await ta('09:44', 'calm', 'good')).error, /runs from 09:45 to 10:15/);
  assert.match((await ta('10:15', 'calm', 'good')).error, /runs from 09:45 to 10:15/);
});

test('a sharp open is SKIP with the reasons, and a price past every line has no level', async () => {
  const { save, ta } = await project();
  await save('morning', { time: '09:00' });
  await ta('09:01', 'levels', 'morning');
  await save('jump', { time: '09:45', price: 606, today: [603, 605, 606, 606] });
  const { SPY } = (await ta('09:46', 'calm', 'jump')).symbols;
  assert.equal(SPY.decision, 'SKIP');
  assert.ok(codes(SPY).includes('EMA_APART') && SPY.rsiNotes.length > 0);

  const other = await project();
  await other.save('high', { time: '09:00', price: 650 });
  const { symbols } = await other.ta('09:01', 'levels', 'high');
  assert.deepEqual([symbols.SPY.decision, symbols.SPY.resistance, codes(symbols.SPY)[0]], ['SKIP', null, 'NO_LINE']);
});

test('the test day is a winter market day', () => assert.equal(easternClock(at('09:45')).minutes, 585));
