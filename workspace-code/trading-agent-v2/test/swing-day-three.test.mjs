import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { chartVerdict, dayThreeDir, dayThreeOutcome, dayThreeRecord, dayThreeTally } from '../src/swing/day-three.mjs';
import { buildJournal, exitCheck } from '../src/swing/review.mjs';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { weekdaysBefore } from './helpers/chart-capture.mjs';
import { writeCapture } from './helpers/raw-replies.mjs';
import { enter, marketBroker, setMark, spreadMarket } from './helpers/spread-market.mjs';

const DAY = 86_400_000;
const run = promisify(execFile);
const cli = resolve('src/swing-cli.mjs');
const clock = resolve('test/helpers/fixed-clock.mjs');

async function inTemp(work) {
  const root = await mkdtemp(join(tmpdir(), 'swing-day-three-'));
  try {
    await work(root, join(root, 'state/swing-paper'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const bearish = (changes = {}) => ({ daily: { trend: 'with' }, weekly: { trend: 'with' }, rsi: { daily: { value: 46.57, direction: 'flat' } },
  key: { kind: 'resistance', level: 156.67, broken: false, near: false }, ...changes });

test('chart verdict: every sign must back the trade to agree, a flipped daily EMA means it turned', () => {
  const put = changes => chartVerdict({ type: 'put', chart: bearish(changes) });
  assert.deepEqual(put(), { verdict: 'AGREES', line: 'Chart still says down: 9 EMA under the 20, RSI 47, resistance 156.67 holding.' });
  assert.deepEqual(put({ daily: { trend: 'against' } }),
    { verdict: 'TURNED', line: 'Chart has turned up: 9 EMA over the 20, RSI 47, resistance 156.67 holding.' });
  assert.deepEqual(put({ rsi: { daily: { value: 58 } } }),
    { verdict: 'MIXED', line: 'Chart is mixed: 9 EMA under the 20, RSI 58, resistance 156.67 holding.' });
  assert.equal(put({ rsi: { daily: { value: 50 } } }).verdict, 'MIXED', 'RSI at 50 backs neither side');
  assert.match(put({ weekly: { trend: 'against' } }).line, /^Chart is mixed: .*weekly 9 EMA over the 20/);
  assert.match(put({ key: { kind: 'resistance', level: 141.44, broken: true } }).line, /^Chart is mixed: .*resistance 141.44 broken\.$/);
  assert.match(put({ lean: 'neutral' }).line, /^Chart is mixed: .*TA Agent leans neutral\.$/);
  assert.equal(put({ lean: 'bearish' }).verdict, 'AGREES');
  // A sign that can't be read is left out, but the daily EMA and RSI are needed.
  assert.deepEqual(put({ weekly: { trend: null }, key: { level: null, broken: null } }),
    { verdict: 'AGREES', line: 'Chart still says down: 9 EMA under the 20, RSI 47.' });
  for (const missing of [{ daily: { trend: null } }, { rsi: { daily: null } }]) assert.equal(put(missing).verdict, 'UNKNOWN');

  const call = changes => chartVerdict({ type: 'call', chart: bearish({ rsi: { daily: { value: 56 } }, key: { kind: 'support', level: 95, broken: false }, ...changes }) });
  assert.equal(call().line, 'Chart still says up: 9 EMA over the 20, RSI 56, support 95 holding.');
  assert.equal(call({ daily: { trend: 'against' } }).line, 'Chart has turned down: 9 EMA under the 20, RSI 56, support 95 holding.');
});

test('the score compares selling on day three with keeping the trade under its own stop, target, and exit date', () => {
  const plan = { type: 'put', exitDate: '2027-01-08' };
  const record = { date: '2026-12-28', verdict: 'AGREES', pnlPct: -15, entry: 2, spot: 140, counts: true, stopPct: -40 };
  const mark = (date, close) => ({ date, close });
  const outcome = ({ marks = [], today = '2027-01-11', stockClose = null, ...changes } = {}) =>
    dayThreeOutcome({ record: { ...record, ...changes }, plan, marks, stockClose, today });
  const pick = ({ status, basis, keptReturnPct, keptUntil, better }) => [status, basis, keptReturnPct, keptUntil, better];

  assert.deepEqual(pick(outcome({ marks: [mark('2026-12-29', 1.6), mark('2027-01-08', 2.4)] })), ['SCORED', 'spread prices', 20, '2027-01-08', 'keep']);
  assert.deepEqual(pick(outcome({ marks: [mark('2026-12-29', 1.2), mark('2027-01-08', 2.4)] })), ['SCORED', 'spread prices', -40, '2026-12-29', 'sell'],
    'the stop ends it, even if the price came back later');
  assert.deepEqual(pick(outcome({ marks: [mark('2026-12-30', 3)], today: '2026-12-31' })), ['SCORED', 'spread prices', 50, '2026-12-30', 'keep'],
    'a target or stop hit is scored before the exit date');
  assert.equal(outcome({ stopPct: -60, marks: [mark('2026-12-29', 1.2), mark('2027-01-08', 2.4)] }).better, 'keep', 'after a stop hold only the floor is left');
  assert.equal(outcome({ marks: [mark('2026-12-28', 0.5), mark('2027-01-08', 1.7)] }).better, 'same', "the flagged day's own close doesn't count");
  assert.equal(outcome({ marks: [mark('2026-12-29', 1.6)], today: '2026-12-31' }).status, 'WAITING');

  // No option prices up to the exit date: the stock's move decides, and says so.
  const stock = close => outcome({ marks: [mark('2026-12-29', 1.6)], stockClose: { date: '2027-01-08', close } });
  assert.deepEqual(pick(stock(130)), ['SCORED', 'stock move only', null, '2027-01-08', 'keep']);
  assert.equal(stock(150).better, 'sell');
  assert.equal(outcome().status, 'WAITING', 'nothing to score with');
  assert.equal(outcome({ counts: false, marks: [mark('2027-01-08', 2.4)] }).status, 'NOT_COUNTED');

  assert.equal(dayThreeTally([null, null]).line, null);
  const tally = dayThreeTally([null, stock(150), outcome({ marks: [mark('2027-01-08', 2.4)] }), outcome({ verdict: 'TURNED', marks: [mark('2027-01-08', 1.2)] }),
    outcome({ today: '2026-12-31' }), outcome({ counts: false })]);
  assert.equal(tally.line, "Day-3 flags: 3 scored, 1 waiting. Chart still agreed: selling was better 1 of 2, keeping 1 of 2. " +
    "Chart mixed or turned: selling was better 1 of 1, keeping 0 of 1. 1 judged on the stock's move only. Too few to judge yet.");
});

// A stock that fell for months, then jumped past the $103 line the day the put spread was bought.
const falling = Array.from({ length: 120 }, (_, i) => 160 - i * 0.5);
async function flagged(dir) {
  const market = spreadMarket({ type: 'put' });
  const { plan } = await enter(dir, market, { invalidation: 103 });
  const closes = [...weekdaysBefore('2026-11-30', falling.length).map((date, i) => ({ date, close: falling[i] })),
    { date: '2026-11-30', close: 104 }, { date: '2026-12-01', close: 104.5 }];
  market.now = Date.parse('2026-12-02T20:00:00Z');
  market.spot = 104;
  setMark(market, 1.7);
  return { market, plan, closes };
}

test('the day-three command adds the chart to an EXIT, changes no action, and the journal keeps score', () => inTemp(async (root, dir) => {
  await mkdir(dir, { recursive: true });
  const { market, plan, closes } = await flagged(dir);
  const asOf = new Date(market.now - 60_000).toISOString();
  const quote = (strike, at = asOf) => ({ instrument_id: `inst-${strike}`, bid_price: String(market.quotes[strike].bid),
    ask_price: String(market.quotes[strike].ask), updated_at: at, open_interest: '400', volume: '20' });
  const command = (...args) => run(process.execPath, ['--import', clock, cli, ...args], { cwd: root, env: { ...process.env, TEST_NOW: String(market.now) } })
    .then(({ stdout }) => JSON.parse(stdout));
  const capture = async (id, bars) => {
    await writeCapture(root, id, {
      'get_equity_quotes.json': { results: [{ symbol: 'XYZ', last_trade_price: String(market.spot), venue_last_trade_time: asOf }] },
      'get_option_quotes.json': { results: [quote(100), quote(95)] },
      'get_option_positions.json': { results: [{ chain_symbol: 'XYZ', quantity: '1.0000', type: 'long', option_id: 'inst-100' },
        { chain_symbol: 'XYZ', quantity: '1.0000', type: 'short', option_id: 'inst-95' }] },
      'get_option_orders.json': { results: [{ id: 'order-1', state: 'filled', chain_symbol: 'XYZ', direction: 'debit', type: 'limit', processed_quantity: '1.00000',
        legs: [{ option_id: 'inst-100', side: 'buy', position_effect: 'open', ratio_quantity: 1, executions: [{ price: '5.0000', quantity: '1.00000' }] },
          { option_id: 'inst-95', side: 'sell', position_effect: 'open', ratio_quantity: 1, executions: [{ price: '3.0000', quantity: '1.00000' }] }] }] },
      'get_equity_historicals.json': { results: [{ symbol: 'XYZ', interval: 'day',
        historicals: bars.map(bar => ({ begins_at: `${bar.date}T00:00:00Z`, close_price: String(bar.close) })) }] }
    });
    return (await command('snapshot', id)).written;
  };

  // Two closes past the line: no flag, so no chart read and nothing saved.
  const early = await capture('early', closes.map(bar => (bar.date === '2026-11-30' ? { ...bar, close: 101 } : bar)));
  await assert.rejects(command('day-three', plan.id, '--snapshot', early), /doesn't show three closes past the invalidation line for XYZ/);
  assert.ok(!await readJson(join(dayThreeDir(dir, plan.id), '2026-12-02.json')));

  const third = await capture('third', closes);
  const result = await command('day-three', plan.id, '--snapshot', third);
  assert.deepEqual([result.verdict, result.pnlPct, result.counts, result.stopPct, result.chart.source], ['AGREES', -15, true, -40, 'code']);
  assert.match(result.line, /^Chart still says down: 9 EMA under the 20, RSI \d+, resistance [\d.]+ holding\.$/);
  assert.match(result.next, /^Still EXIT, and the sale does not wait/);
  const { next, ...saved } = result;
  assert.deepEqual(await readJson(join(dayThreeDir(dir, plan.id), '2026-12-02.json')), saved);

  // An agreeing chart never turns the EXIT into a hold.
  market.history = { XYZ: closes };
  const [position] = (await exitCheck({ dir, broker: marketBroker(market), now: market.now })).positions;
  assert.deepEqual([position.action, position.reasons], ['CLOSE', ['THESIS_INVALIDATED']]);

  // A later day's record doesn't move the starting point: day three stays the first flagged day.
  await writeJsonAtomic(join(dayThreeDir(dir, plan.id), '2026-12-03.json'), { ...saved, date: '2026-12-03', pnlPct: 10 });
  market.history = { XYZ: closes, [market.long]: [{ date: '2026-12-03', close: 4 }, { date: '2026-12-28', close: 5.5 }],
    [market.short]: [{ date: '2026-12-03', close: 2.5 }, { date: '2026-12-28', close: 3 }] };
  const journal = await buildJournal({ dir, broker: marketBroker(market), now: Date.parse('2027-01-04T21:30:00Z') });
  const entry = journal.entries.find(item => item.kind === 'proposal');
  assert.deepEqual([entry.dayThree.date, entry.dayThree.soldReturnPct, entry.dayThree.keptReturnPct, entry.dayThree.better], ['2026-12-02', -15, 25, 'keep']);
  assert.equal(journal.summary.dayThree.line,
    'Day-3 flags: 1 scored, 0 waiting. Chart still agreed: selling was better 0 of 1, keeping 1 of 1. Too few to judge yet.');

  // The sale goes in on its own, and the chart read still works when it comes back after the order.
  const sale = await command('ticket', plan.id, 'close', '--snapshot', third);
  const approved = await command('approve-sale', sale.id, '--snapshot', third);
  assert.deepEqual([approved.reasons, approved.approved[0].robinhoodPlace.ref_id], [['THESIS_INVALIDATED'], sale.id]);
  await command('record-order', sale.id, 'order-2');
  assert.equal((await command('day-three', plan.id, '--snapshot', third)).line, result.line);
}));

test('a record needs fresh prices, and is not scored when another rule also said sell', () => {
  const plan = { id: 'p1', ticker: 'XYZ', type: 'put' };
  const position = { reasons: ['THESIS_INVALIDATED'], pnlPct: -15, entry: 2, mark: 1.7, spot: 104, stopReview: null };
  const record = changes => dayThreeRecord({ plan, position: { ...position, ...changes }, chart: bearish(), now: Date.parse('2026-12-02T20:00:00Z') });
  assert.equal(record().counts, true);
  assert.equal(record({ reasons: ['THESIS_INVALIDATED', 'STOP_LOSS'], pnlPct: -42 }).counts, false);
  assert.equal(record({ stopReview: { decision: 'HOLD' } }).stopPct, -60);
  assert.throws(() => record({ pnlPct: null }), /prices are missing; capture again/);
  assert.throws(() => record({ spot: null }), /prices are missing; capture again/);
  assert.throws(() => dayThreeRecord({ plan, position: undefined, chart: bearish(), now: Date.now() }), /doesn't show three closes/);
});
