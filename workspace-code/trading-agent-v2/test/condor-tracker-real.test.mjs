import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { trackerExit } from '../src/condor/action-trades.mjs';
import { comparePositions, readPositions } from '../src/condor/real-check.mjs';
import { makeReport, runCheck, scorecard, startRun } from '../src/condor/tracker.mjs';
import { writeCapture } from './helpers/raw-replies.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const load = async name => JSON.parse(await readFile(join(project, 'config', name), 'utf8'));
const config = await load('condor.json');
const settings = await load('condor-tracker.json');
const date = '2026-12-30';
const at = (clock, day = date) => Date.parse(`${day}T${clock.length === 5 ? `${clock}:00` : clock}-05:00`);
const iso = ms => new Date(ms).toISOString();
const leg = (type, strike, expiry) => ({ strike, instrumentId: `${type}-${strike}-${expiry}`, contract: `SPY${expiry}${type}${String(strike * 1000).padStart(8, '0')}` });

// Real trades collect $40, take profit at $20, and stop at $120.
const base = { schemaVersion: 2, real: true, paper: false, date, symbol: 'SPY', variant: 'main', signals: {}, blocked: false, blockedBy: null,
  openedAt: iso(at('10:05')), support: 595, resistance: null, quantity: 1, width: 3, credit: 0.4, takeProfit: 0.2, stop: 1.2, takeProfitFraction: 0.5, stopMultiple: 3, fees: { open: 0.08, close: 0.08 }, orders: [], exit: null };
const spread = (changes = {}) => ({ ...base, id: `${date}-SPY-put_spread-real`, group: `${date}-SPY-put_spread-real`, strategy: 'put_spread', expiration: '2027-01-08',
  closeBy: iso(at('15:15', '2027-01-07')), legs: { shortPut: leg('P', 594, '270108'), longPut: leg('P', 591, '270108') }, ...changes });
const condor = (changes = {}) => ({ ...base, id: `${date}-SPY-condor-real`, group: `${date}-SPY-condor-real`, strategy: 'condor', expiration: date, resistance: 605,
  closeBy: iso(at('15:00')), legs: { shortPut: leg('P', 594, '261230'), longPut: leg('P', 591, '261230'), shortCall: leg('C', 606, '261230'), longCall: leg('C', 609, '261230') }, ...changes });
const heldFor = (trade, changes = {}) => Object.entries(trade.legs).map(([role, item]) => ({ option_id: item.instrumentId, chain_symbol: 'SPY', expiration_date: trade.expiration,
  type: role.startsWith('short') ? 'short' : 'long', quantity: '1.0000', ...changes }));
const reply = positions => ({ 'get_option_positions.json': { data: { positions, next: null } } });

async function day(trades, pending = []) {
  const root = await mkdtemp(join(tmpdir(), 'tracker-real-'));
  const save = async (list, waiting = []) => {
    // Records are Trading Action's own ticket files, so its code decides what counts as a real trade.
    const folder = join(root, 'state/condor-real');
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    const ticket = async (trade, side, price, steps, extra = {}) => {
      const id = randomUUID();
      const createdAt = trade.openedAt;
      const files = { ticket: { schemaVersion: 1, real: true, id, side, tradeId: trade.id, strategy: trade.strategy, symbol: trade.symbol, expiration: trade.expiration, price, ...extra,
        createdAt, expiresAt: createdAt, cancelAfterMinutes: 10 }, approval: { at: createdAt }, ...steps };
      for (const [step, value] of Object.entries(files)) await writeFile(join(folder, `${step}-${id}.json`), JSON.stringify(value));
    };
    for (const { orders, exit, ...trade } of list) {
      await ticket(trade, 'open', trade.credit, { placed: { orderId: `open-${trade.id}`, placedAt: trade.openedAt }, outcome: { status: 'filled', price: trade.credit, at: trade.openedAt } }, { trade });
      for (const order of orders) await ticket(trade, 'close', Number(order.price), { placed: { orderId: order.orderId, placedAt: order.placedAt } }, { reason: { code: 'STOP_LOSS', text: '' } });
      if (exit) await ticket(trade, 'close', 0.2, { placed: { orderId: 'done', placedAt: exit.closedAt }, outcome: { status: 'filled', price: 0.2, at: exit.closedAt } }, { reason: exit.reasons[0] });
    }
    for (const { orders, exit, ...trade } of waiting) await ticket(trade, 'open', trade.credit, {}, { trade });
  };
  await save(trades, pending);
  const start = (clock, on) => startRun({ root, settings, now: at(clock, on) });
  /** A whole run. `positions: null` saves no positions reply. */
  const run = async (clock, { short = ['0.40', '0.41'], positions = trades.flatMap(trade => heldFor(trade)), on = date } = {}) => {
    const { capture } = await start(clock, on);
    const asOf = iso(at(clock, on) - 10_000);
    if (capture.get_option_quotes) {
      await writeCapture(root, capture.captureId, {
        'get_equity_quotes.json': { data: { results: [{ quote: { symbol: 'SPY', last_trade_price: '600.00', venue_last_trade_time: asOf } }] } },
        'get_option_quotes.json': { data: { results: capture.get_option_quotes.instrument_ids.map(id => {
          const [bid, ask] = /594|606/.test(id) ? short : ['0.05', '0.06'];
          return { quote: { instrument_id: id, bid_price: bid, ask_price: ask, updated_at: asOf } };
        }) } }
      });
    }
    if (positions && capture.positions) await writeCapture(root, capture.positions.captureId, reply(positions));
    return runCheck({ root, captureId: capture.captureId, config, settings, now: at(clock, on) });
  };
  return { root, start, run, save };
}
const LOSS = { short: ['1.40', '1.42'] };

test('a real trade that matches Robinhood is watched quietly, and positions are asked for apart from prices', async () => {
  const { start, run } = await day([spread()]);
  const step = (await start('10:10')).capture;
  assert.deepEqual(step.positions, { captureId: `${step.captureId}-positions`, get_option_positions: { nonzero: true } });
  const result = await run('10:15');
  assert.deepEqual([result.real.problems, result.closes, result.tell, result.tellAction], [[], [], [], []]);
});

test('a real loss exit is closed without asking, Mathew is told once, and again if it stays open', async () => {
  const { root, run, save } = await day([spread()]);
  const hit = await run('11:00', LOSS);
  assert.equal(hit.closes[0].message, `Close ${spread().id}: STOP_LOSS`);
  assert.match(hit.tell[0], /^REAL MONEY: .* hit its loss exit\. It costs \$137 per contract to buy back, and you collected \$40\. I told Trading Action to close it now/);
  assert.equal((await trackerExit(root, spread())).reason, 'STOP_LOSS');
  const quiet = await run('11:05');
  assert.deepEqual([quiet.closes.length, quiet.tell], [1, []]);
  assert.match((await run('11:10')).tell[0], /10 minutes ago and is STILL OPEN.*No close order is in/);
  await save([spread({ orders: [{ ticketId: 't', orderId: 'o', side: 'close', price: '1.40', placedAt: iso(at('11:12')), status: 'WORKING' }] })]);
  assert.match((await run('11:20')).tell[0], /20 minutes ago and is STILL OPEN.*A close order is in at \$140/);
});

test('when Action has to ask before a close, the alert says it needs his answer', async () => {
  const { root, run } = await day([spread()]);
  const id = randomUUID();
  const save = (step, value) => writeFile(join(root, 'state/condor-real', `${step}-${id}.json`), JSON.stringify(value));
  await save('ticket', { schemaVersion: 1, real: true, id, side: 'close', tradeId: spread().id, strategy: 'put_spread', symbol: 'SPY', expiration: '2027-01-08', price: 1.4,
    reason: { code: 'STOP_LOSS', text: '' }, createdAt: iso(at('10:59')), expiresAt: iso(at('11:14')), cancelAfterMinutes: 2 });
  await save('preview', { ok: true, alert: true, at: iso(at('10:59')) });
  assert.match((await run('11:00', LOSS)).tell[0], /needs your answer/);
});

test('a real profit exit is asked for only while the price is there', async () => {
  const { root, run } = await day([spread()]);
  const hit = await run('11:00', { short: ['0.12', '0.13'] });
  assert.match(hit.closes[0].message, /TAKE_PROFIT$/);
  assert.deepEqual(hit.tell, []);
  assert.equal(await trackerExit(root, spread()), null);
  assert.deepEqual((await run('11:05')).closes, []);
});

test('a real condor closes at 3:00 PM, then alerts every 5 minutes while it stays open, even at the end of the day', async () => {
  const { run, start } = await day([condor()]);
  assert.deepEqual((await run('14:55')).closes, []);
  for (const clock of ['15:00', '15:05', '15:15', '15:20', '15:45', '15:50']) {
    const result = await run(clock);
    assert.match(result.closes[0].message, /TIME$/);
    assert.match(result.tell[0], clock === '15:00' ? /to close it now/ : /STILL OPEN.*expires today/, clock);
    assert.equal(/Open the Robinhood app/.test(result.tell[0]), clock >= '15:20', clock);
  }
  assert.equal((await start('15:55')).do, 'CAPTURE');
});

test('when Robinhood does not match the record, Mathew is told and no close is asked for', async () => {
  const both = heldFor(spread());
  for (const [positions, code] of [[both.slice(0, 1), 'LEG_MISSING'], [heldFor(spread(), { quantity: '2' }), 'WRONG_QUANTITY'],
    [heldFor(spread(), { pending_assignment_quantity: '1' }), 'ASSIGNMENT']]) {
    const { run } = await day([spread()]);
    const result = await run('11:00', { ...LOSS, positions });
    assert.deepEqual([result.real.problems[0].code, result.closes], [code, []]);
    assert.match(result.tell[0], /STOP_LOSS exit was hit, but I did not ask for a close/);
    assert.deepEqual((await run('11:05', { ...LOSS, positions })).tell, []);
  }
});

test('a trade closed in the app goes to Action first, and two real trades are judged one by one', async () => {
  const { run } = await day([spread(), condor()]);
  const result = await run('11:00', { ...LOSS, positions: heldFor(condor()) });
  assert.match(result.tellAction[0], /put_spread-real.*closed in the app/);
  assert.deepEqual(result.closes.map(item => item.tradeId), [condor().id]);
  assert.equal(result.tell.length, 1);
  assert.match(result.tell[0], /condor-real hit its loss exit/);
});

test('an option nobody recorded is reported, and other tickers are left alone', () => {
  const stray = { symbol: 'QQQ', expiration: '2027-01-08', moving: [], quantity: -1 };
  const found = comparePositions({ trades: [], held: new Map([['x', stray], ['y', { ...stray, symbol: 'AAPL' }]]), symbols: ['SPY', 'QQQ'] });
  assert.deepEqual(found.map(item => [item.code, item.id]), [['NO_RECORD', 'x']]);
});

test('an unreadable list of positions is never taken as nothing held, and the close is still asked for', async () => {
  const file = data => [{ tool: 'get_option_positions', name: 'p.json', data }];
  assert.match(readPositions(file({ error: 'no' })).problem, /not a list/);
  assert.match(readPositions(file({ data: { positions: [], next: 'more' } })).problem, /more pages/);
  assert.match(readPositions(file({ data: { positions: [{ option_id: 'a' }] } })).problem, /without/);
  assert.equal(readPositions(file({ data: { positions: [], next: null } })).held.size, 0);
  const { run } = await day([spread()]);
  assert.deepEqual((await run('10:10', { positions: null })).tell, []);
  const later = await run('10:25', { ...LOSS, positions: null });
  assert.match(later.tell[0], /could not read your Robinhood positions for 15 minutes/);
  assert.equal(later.closes.length, 1);
});

test('fills Action has not recorded go to Action at once, and to Mathew only if they last', async () => {
  const { run, save } = await day([], [spread()]);
  const filled = heldFor(spread());
  const first = await run('10:10', { positions: filled });
  assert.match(first.tellAction[0], /shows it as filled/);
  assert.deepEqual(first.tell, []);
  await run('10:15', { positions: filled });
  assert.match((await run('10:20', { positions: filled })).tell[0], /has no record yet/);
  // The same when a close filled: no second close is asked for.
  await save([spread({ orders: [{ ticketId: 't', orderId: 'o', side: 'close', price: '0.20', placedAt: iso(at('10:21')), status: 'WORKING' }] })]);
  const gone = await run('10:25', { ...LOSS, positions: [] });
  assert.match(gone.tellAction[0], /no longer shows it/);
  assert.deepEqual([gone.closes, gone.tell], [[], []]);
});

test('after a real close, one look confirms nothing is left, then the day can end', async () => {
  const closed = spread({ exit: { closedAt: iso(at('12:01')), profit: 19.84, reasons: [{ code: 'TAKE_PROFIT', text: '' }] } });
  const { root, start, run } = await day([closed]);
  const step = (await start('12:05')).capture;
  assert.deepEqual(Object.keys(step), ['captureId', 'positions']);
  const left = await run('12:06', { positions: heldFor(closed).slice(0, 1) });
  assert.match(left.tell[0], /SPY option that expires 2027-01-08 that no record explains/);
  assert.equal((await start('12:15')).do, 'REPORT');
  const report = await makeReport({ root, settings, now: at('12:15') });
  assert.equal(report.trades[0].real, true);
  assert.match(report.lines.join('\n'), /REAL MONEY 2026-12-30-SPY-put_spread-real/);
  const card = await scorecard({ root, config });
  assert.deepEqual([card.real.put_spread.total, card.taken], [19.84, {}]);
});
