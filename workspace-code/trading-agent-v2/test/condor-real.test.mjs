// Real orders, on a made-up Robinhood account. Nothing here reaches Robinhood.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readMarket } from '../src/condor/action-market.mjs';
import { validateConfig } from '../src/condor/action-rules.mjs';
import { readTrades } from '../src/condor/action-trades.mjs';
import { writeDailyResult } from '../src/condor/daily-result.mjs';
import { createOnce, withLock } from '../src/condor/lock.mjs';
import * as real from '../src/condor/real-orders.mjs';
import { stillToOpen } from '../src/condor/still-to-open.mjs';
import { buildSnapshot } from '../src/swing/robinhood-raw.mjs';
import { writeCapture } from './helpers/raw-replies.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const saved = JSON.parse(await readFile(join(project, 'config/condor.json'), 'utf8'));
// Mathew's settings with both switches off, whatever they are now.
const base = { ...saved, condor: { ...saved.condor, realMoney: false }, putSpread: { ...saved.putSpread, realMoney: false } };
// Both kinds on. `on` asks Mathew each time, `auto` (his choice, 2026-12-30) never does.
const auto = { ...base, condor: { ...base.condor, realMoney: true }, putSpread: { ...base.putSpread, realMoney: true } };
const on = { ...auto, real: { ...base.real, openApproval: 'ask', closeApproval: 'ask' } };
const date = '2026-12-30';
const twoWeeks = '2027-01-13';
const at = (clock, day = date) => Date.parse(`${day}T${clock}:00-05:00`);
const iso = ms => new Date(ms).toISOString();
const code = result => result.reasons[0].code;

const row = (symbol, type, expiration, strike, bid, ask, delta) => ({ id: `${symbol}-${expiration}-${type}-${strike}`, symbol, type, expiration, strike, bid, ask, delta });
// Each symbol at $600: a $582/$579 put spread at a $35 midpoint two weeks out, and a $594/$591/$606/$609 condor at $42 today.
const chain = symbol => [
  ...[[584, 2.80, 2.82, 0.21], [583, 2.60, 2.62, 0.195], [582, 2.42, 2.44, 0.18], [580, 2.20, 2.22, 0.165], [579, 2.07, 2.09, 0.15]].map(([strike, ...rest]) => row(symbol, 'put', twoWeeks, strike, ...rest)),
  ...[[3, 0.80, 0.81, 0.25], [6, 0.35, 0.36, 0.10], [9, 0.14, 0.15, 0.04]].flatMap(([away, ...rest]) => [row(symbol, 'put', date, 600 - away, ...rest), row(symbol, 'call', date, 600 + away, ...rest)])
];
const rows = [...chain('SPY'), ...chain('QQQ'), ...chain('IWM')];
const byId = new Map(rows.map(item => [item.id, item]));

/** A pretend Agentic account: it previews, takes, fills, and cancels orders the way the tool schemas describe. */
async function account({ config = on, power = '1050.00' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'condor-real-'));
  await mkdir(join(root, 'config'));
  await writeFile(join(root, 'config/condor.json'), JSON.stringify(base));
  const orders = [];
  const held = new Map();
  let count = 0;
  const bot = { root, orders, held, config };
  bot.feed = async (now, { sold, omit = [], closes, age = 0 } = {}) => {
    const asOf = iso(now - 30_000);
    const id = `cap-${count += 1}`;
    const quoted = sold ? rows.filter(item => [582, 579, 594, 591, 606, 609].includes(item.strike)) : rows;
    const files = {
      'get_equity_quotes.json': { results: ['SPY', 'QQQ', 'IWM'].map(symbol => ({ symbol, last_trade_price: '600.0', venue_last_trade_time: asOf })) },
      'get_option_instruments.json': { results: rows.map(item => ({ id: item.id, chain_symbol: item.symbol, expiration_date: item.expiration, type: item.type, strike_price: String(item.strike) })) },
      'get_option_quotes.json': { results: quoted.map(item => {
        const [bid, ask] = sold && [582, 594, 606].includes(item.strike) ? sold : sold ? [0.05, 0.06] : [item.bid, item.ask];
        return { instrument_id: item.id, bid_price: String(bid), ask_price: String(ask), delta: String(item.type === 'put' ? -item.delta : item.delta), updated_at: asOf };
      }) },
      'get_portfolio.json': { buying_power: power },
      'get_option_positions.json': { data: { positions: [...held].filter(([, quantity]) => quantity).map(([key, quantity]) => ({ option_id: key, quantity: String(Math.abs(quantity)), type: quantity < 0 ? 'short' : 'long' })) } },
      'get_option_orders.json': { data: { orders } },
      ...(closes ? { 'get_equity_historicals.json': { results: ['SPY', 'QQQ'].map(symbol => ({ symbol, interval: 'day', historicals: [{ begins_at: `${date}T00:00:00Z`, close_price: String(closes) }] })) } } : {})
    };
    for (const name of omit) delete files[name];
    await writeCapture(root, id, files);
    const { path } = await buildSnapshot({ root, captureId: id, capturedAt: iso(now - age) });
    return readMarket({ root, path, now });
  };
  bot.go = async (condor = {}, spread = {}, clock = '10:01') => {
    const go = { decision: 'GO', reasons: [{ code: 'OK', text: 'fine' }] };
    const both = item => ({ SPY: item, QQQ: item, ...(bot.iwm ? { IWM: item } : {}) });
    const write = (check, time, symbols, putSpread) => writeDailyResult({ root, result: { schemaVersion: 1, check, date, createdAt: iso(at(time)), symbols, putSpread } });
    await write('research', '08:45', both(go), both(go));
    const checkedAt = iso(at(clock));
    await write('calm', clock, both({ ...go, checkedAt, support: 595, resistance: 605, expectedMove: { low: 595.5, high: 604.5 }, ...condor }), both({ ...go, checkedAt, support: 583, ...spread }));
  };
  bot.open = async (strategy, symbol, now, extra = {}) => real.openTicket({ root, config, strategy, symbol, feed: await bot.feed(now, extra), watched: true, now });
  bot.close = async (id, now, { asked, ...extra } = {}) => real.closeTicket({ root, config, id, asked, feed: await bot.feed(now, extra), now });
  bot.preview = async (ticket, now, changes = {}) => {
    const { chain_symbol, underlying_type, ...order } = ticket.robinhoodPreview;
    const reply = { data: { account_number: 'x', ...order, order_checks: {}, collateral: { cash: { amount: '265', direction: 'debit', infinite: false } }, ...changes }, guide: 'x' };
    await writeCapture(root, ticket.ticketId, { 'review_option_order.json': reply });
    return real.recordPreview({ root, config, id: ticket.ticketId, now });
  };
  bot.approve = async (words, now, options = {}) => real.approve({ root, config, words: words.split(' '), watched: true, feed: await bot.feed(now + 1000), now: now + 1000, ...options });
  bot.auto = async (ticket, now, extra) => real.autoApprove({ root, config, id: ticket.ticketId, watched: true, feed: await bot.feed(now + 1000, extra), now: now + 1000 });
  /** Robinhood takes the approved order. */
  bot.place = (approved, now) => {
    const { ref_id, legs, ...rest } = approved.robinhoodPlace;
    const order = { id: `order-${ref_id}`, ...rest, state: 'confirmed', processed_quantity: '0', created_at: iso(now),
      legs: legs.map(leg => { const option = byId.get(leg.option_id); return { ...leg, chain_symbol: option.symbol, expiration_date: option.expiration, strike_price: String(option.strike), option_type: option.type, executions: [] }; }) };
    orders.unshift(order);
    return order;
  };
  bot.fill = (order, price) => {
    Object.assign(order, { state: 'filled', processed_quantity: '1', processed_premium: String(Math.round(price * 100)) });
    for (const leg of order.legs) held.set(leg.option_id, (held.get(leg.option_id) ?? 0) + (leg.side === 'buy' ? 1 : -1));
  };
  bot.sync = async (now, extra) => real.sync({ root, config, feed: await bot.feed(now, extra), now });
  /** Asked, previewed, approved, placed, and recorded, but not filled. */
  bot.order = async (ticket, now, words = ticket.mathewTypes) => {
    assert.equal((await bot.preview(ticket, now)).accepted, true);
    const order = bot.place(await (ticket.automatic ? bot.auto(ticket, now + 60_000) : bot.approve(words, now + 60_000)), now + 65_000);
    await real.recordPlaced({ root, id: ticket.ticketId, orderId: order.id, now: now + 70_000 });
    return order;
  };
  bot.openFilled = async (strategy, symbol, now, price) => {
    const { ticket } = await bot.open(strategy, symbol, now);
    bot.fill(await bot.order(ticket, now), price ?? ticket.price);
    await bot.sync(now + 120_000);
    return ticket.tradeId;
  };
  return bot;
}

test('off means no real trade of that kind, and real trades need the Tracker', async () => {
  assert.deepEqual([validateConfig(saved).real, saved.contracts, saved.putSpread.maxOpen], [{ symbols: ['SPY', 'QQQ', 'IWM'], weeklyLossLimit: 600, openApproval: 'auto', closeApproval: 'auto' }, 1, 3], "Mathew's limits");
  const now = at('10:05');
  const off = await account({ config: base });
  await off.go();
  assert.equal(code(await off.open('put_spread', 'SPY', now)), 'REAL_OFF');
  assert.equal(code(await off.open('condor', 'SPY', now)), 'REAL_OFF');
  const half = await account({ config: { ...on, condor: base.condor } });
  await half.go();
  assert.equal(code(await half.open('condor', 'SPY', now)), 'REAL_OFF', 'one switch does not turn on the other');
  assert.equal((await half.open('put_spread', 'SPY', now)).decision, 'PREVIEW');
  const unwatched = await real.openTicket({ root: half.root, config: on, strategy: 'put_spread', symbol: 'QQQ', feed: await half.feed(now), watched: false, now });
  assert.equal(code(unwatched), 'NOT_WATCHED');
});

test('a whole put spread: preview, Mathew\'s words, real fill prices, and a take profit close', async () => {
  const bot = await account();
  const now = at('10:05');
  assert.equal(code(await bot.open('put_spread', 'SPY', now)), 'NO_RESULT');
  await bot.go();
  const { decision, ticket } = await bot.open('put_spread', 'SPY', now);
  assert.deepEqual([decision, ticket.price, ticket.mathewTypes, ticket.state], ['PREVIEW', 0.35, 'place real SPY', 'WAITING_FOR_APPROVAL']);
  assert.deepEqual(ticket.robinhoodPreview, { legs: [
    { option_id: `SPY-${twoWeeks}-put-582`, side: 'sell', position_effect: 'open', ratio_quantity: 1 },
    { option_id: `SPY-${twoWeeks}-put-579`, side: 'buy', position_effect: 'open', ratio_quantity: 1 }
  ], direction: 'credit', type: 'limit', quantity: '1', price: '0.35', time_in_force: 'gfd', market_hours: 'regular_hours', chain_symbol: 'SPY', underlying_type: 'equity' });
  assert.equal((await bot.open('put_spread', 'SPY', now)).decision, 'ALREADY_ASKED');

  await assert.rejects(bot.approve('place real SPY', now), /hasn't accepted a preview/);
  await assert.rejects(real.recordPreview({ root: bot.root, config: on, id: ticket.ticketId, now }), /Save Robinhood's whole/);
  await bot.preview(ticket, now);
  for (const words of ['place SPY', 'yes', 'place real QQQ', 'close real SPY', 'please place real SPY']) await assert.rejects(bot.approve(words, now));
  await assert.rejects(bot.approve('place real SPY', now + 15 * 60_000), /No SPY ticket is waiting/, 'a ticket lasts 15 minutes');
  await assert.rejects(bot.approve('place real SPY', now, { config: base }), /Real money is off/);
  await assert.rejects(real.recordPlaced({ root: bot.root, id: ticket.ticketId, orderId: 'order-1234', now }), /never approved/);
  const approved = await bot.approve('place real SPY', now + 60_000);
  assert.match(approved.robinhoodPlace.ref_id, /^[0-9a-f]{8}-[0-9a-f]{4}-/, 'Robinhood wants a UUID');
  assert.equal(approved.robinhoodPlace.price, '0.35');
  await assert.rejects(bot.approve('place real SPY', now + 60_000), /No SPY ticket is waiting/, 'one approval, one order');

  const order = bot.place(approved, now + 65_000);
  await real.recordPlaced({ root: bot.root, id: ticket.ticketId, orderId: order.id, now: now + 70_000 });
  assert.deepEqual(await real.readReal(bot.root), [], 'an unfilled entry is not a trade');
  assert.equal((await real.status({ root: bot.root, config: on, now: now + 70_000 })).limits.atRisk, 265.16, 'but its risk counts already');
  await assert.rejects(async () => real.sync({ root: bot.root, config: on, feed: await bot.feed(now + 80_000, { age: 60_000 }), now: now + 80_000 }), /before the last approved order/);
  bot.fill(order, 0.36);
  const synced = await bot.sync(now + 120_000);
  assert.deepEqual([synced.problems, synced.changes[0].status, synced.limits.atRisk], [[], 'filled', 264.16]);
  const [trade] = await real.readReal(bot.root);
  assert.deepEqual([trade.id, trade.real, trade.paper, trade.credit, trade.takeProfit, trade.stop, trade.exit], [`${date}-SPY-put_spread-real`, true, false, 0.36, 0.18, 1.08, null]);
  assert.equal(trade.orders[0].status, 'filled');
  assert.deepEqual(await readTrades(bot.root), [], 'paper records stay apart');

  const later = at('11:00');
  assert.equal(code(await bot.close(trade.id, later)), 'NO_EXIT');
  const win = await bot.close(trade.id, later, { sold: [0.15, 0.2] });
  assert.deepEqual([win.ticket.reason.code, win.ticket.price, win.ticket.mathewTypes], ['TAKE_PROFIT', 0.18, 'close real SPY']);
  assert.deepEqual(win.ticket.robinhoodPreview.legs.map(leg => [leg.side, leg.position_effect]), [['buy', 'close'], ['sell', 'close']]);
  assert.equal((await bot.close(trade.id, later, { sold: [0.15, 0.2] })).decision, 'WAITING_FOR_APPROVAL', 'the Tracker may ask again');
  assert.equal(code(await bot.close(trade.id, later + 16 * 60_000)), 'NO_EXIT', 'a profit that is gone is not chased');
  const again = await bot.close(trade.id, later + 20 * 60_000, { sold: [0.15, 0.2] });
  bot.fill(await bot.order(again.ticket, later + 20 * 60_000), 0.17);
  const done = await bot.sync(later + 25 * 60_000);
  assert.deepEqual([done.closed[0], done.limits.lost, done.limits.room], [{ id: trade.id, reason: 'TAKE_PROFIT', profit: 18.84 }, 0, 600]);
  assert.equal((await bot.close(trade.id, later + 26 * 60_000)).decision, 'ALREADY_CLOSED');
});

test('a preview Robinhood does not accept ends the ticket, but an alert never blocks a close', async () => {
  const now = at('10:05');
  for (const [changes, problem] of [
    [{ order_checks: { alertType: 'MARGIN_MINIMUM', details: { needed: '2000' } } }, /MARGIN_MINIMUM/],
    [{ order_checks: undefined }, /no order_checks/],
    [{ price: '0.30' }, /different order/],
    [{ collateral: { cash: { infinite: true } } }, /unlimited/]
  ]) {
    const bot = await account();
    await bot.go();
    const { ticket } = await bot.open('put_spread', 'SPY', now);
    const answer = await bot.preview(ticket, now, changes);
    assert.equal(answer.accepted, false);
    assert.match(answer.problem, problem);
    await assert.rejects(bot.approve('place real SPY', now), /No SPY ticket is waiting/);
    assert.equal(code(await bot.open('put_spread', 'SPY', now)), 'ALREADY_TRIED', 'the next check does not ask Robinhood again');
  }
  const bot = await account();
  await bot.go();
  const { ticket } = await bot.open('put_spread', 'QQQ', now);
  await writeCapture(bot.root, ticket.ticketId, { 'review_option_order.json': { isError: true, content: 'needs margin' } });
  assert.match((await real.recordPreview({ root: bot.root, config: on, id: ticket.ticketId, now })).problem, /needs margin/);
  const other = (await bot.open('condor', 'SPY', now)).ticket;
  await writeCapture(bot.root, other.ticketId, { 'review_option_order.json': { content: [{ type: 'text', text: 'Multi-leg is not available on this account' }] } });
  assert.match((await real.recordPreview({ root: bot.root, config: on, id: other.ticketId, now })).problem, /refused it.*not available/, 'an error that comes back as plain text');

  const id = await bot.openFilled('put_spread', 'SPY', now);
  const close = await bot.close(id, at('11:00'), { asked: true });
  const answer = await bot.preview(close.ticket, at('11:00'), { order_checks: { alertType: 'WIDE' } });
  assert.deepEqual([answer.accepted, answer.robinhoodAlert.alertType], [true, 'WIDE']);
});

test('a test preview works with real money off and can never be placed', async () => {
  const bot = await account({ config: base });
  const now = at('13:00');
  for (const strategy of ['put_spread', 'condor']) {
    const { decision, ticket } = await real.testTicket({ root: bot.root, config: base, strategy, symbol: 'SPY', feed: await bot.feed(now), now });
    assert.deepEqual([decision, ticket.state, ticket.mathewTypes], ['PREVIEW_ONLY', 'TEST', undefined]);
    assert.match((await bot.preview(ticket, now)).next, /never be placed/);
  }
  await assert.rejects(bot.approve('place real SPY', now), /No SPY ticket is waiting/);
  assert.equal((await real.status({ root: bot.root, config: base, now })).pending.length, 0);
  // The test asks what the account accepts, so a trade that pays too little today must not hide the answer.
  const strict = { ...base, putSpread: { ...base.putSpread, minCreditToRisk: 0.9 }, condor: { ...base.condor, minCredit: 2 }, maxBidAskCost: 0.001 };
  for (const strategy of ['put_spread', 'condor']) {
    assert.equal((await real.testTicket({ root: bot.root, config: strict, strategy, symbol: 'QQQ', feed: await bot.feed(now), now })).decision, 'PREVIEW_ONLY');
  }
});

test('$600 a week fits two trades, buying power covers the second, and his words name the right one', async () => {
  const bot = await account();
  await bot.go();
  const now = at('10:05');
  const spread = await bot.open('put_spread', 'SPY', now);
  const second = await bot.open('condor', 'SPY', now);
  assert.equal(second.ticket.mathewTypes, 'place real SPY condor');
  assert.equal(code(await bot.open('put_spread', 'QQQ', now)), 'WEEKLY_LIMIT', 'waiting tickets hold their room');
  await bot.preview(spread.ticket, now);
  await bot.preview(second.ticket, now);
  await assert.rejects(bot.approve('place real SPY', now), /place real SPY (put spread, or place real SPY condor|condor, or place real SPY put spread)$/);
  await bot.approve('place real SPY condor', now);

  const poor = await account({ power: '500.00' });
  await poor.go();
  await poor.open('put_spread', 'SPY', now);
  const refused = await poor.open('put_spread', 'QQQ', now);
  assert.equal(code(refused), 'BUYING_POWER');
  assert.match(refused.reasons[0].text, /It needs \$265 .* shows \$500, and \$265 of that/);

  const lost = await account();
  await lost.go();
  const id = await lost.openFilled('put_spread', 'SPY', now);
  const stop = await lost.close(id, at('11:00'), { sold: [1.2, 1.25] });
  assert.deepEqual([stop.ticket.reason.code, stop.ticket.price], ['STOP_LOSS', 1.25]);
  lost.fill(await lost.order(stop.ticket, at('11:00')), 1.22);
  const { limits } = await lost.sync(at('11:05'));
  assert.deepEqual([limits.lost, limits.room], [87.16, 512.84], 'the real price paid counts, not the stop');
});

test('a condor: 50% profit only, asks to close at 3:00 PM, and a time exit stays in force', async () => {
  const bot = await account();
  await bot.go();
  const now = at('10:10');
  const id = await bot.openFilled('condor', 'SPY', now);
  const [trade] = await real.readReal(bot.root);
  assert.deepEqual([trade.variant, trade.credit, trade.takeProfit, Object.keys(trade.legs).length, trade.closeBy], ['d10-tp50', 0.42, 0.21, 4, iso(at('15:00'))]);
  assert.equal(code(await bot.close(id, at('14:59'))), 'NO_EXIT');
  const time = await bot.close(id, at('15:00'));
  assert.deepEqual([time.ticket.reason.code, time.ticket.price], ['TIME', 0.49]);
  // Not approved: after 10 minutes the next ask gets a new ticket. Placed but unfilled: cancel after 5.
  assert.equal((await bot.close(id, at('15:09'))).decision, 'WAITING_FOR_APPROVAL');
  const next = await bot.close(id, at('15:10'));
  assert.notEqual(next.ticket.ticketId, time.ticket.ticketId);
  const order = await bot.order(next.ticket, at('15:10'));
  assert.equal((await bot.close(id, at('15:13'))).decision, 'WORKING');
  assert.equal((await bot.close(id, at('15:17'))).decision, 'CANCEL_FIRST');
  order.state = 'pending_cancelled';
  assert.equal((await bot.sync(at('15:18'))).pending.length, 1, 'a cancel on its way may still fill');
  order.state = 'cancelled';
  assert.equal((await bot.sync(at('15:19'))).changes[0].status, 'canceled');
  assert.equal((await bot.close(id, at('15:20'))).decision, 'PREVIEW');
});

test('a stop the Tracker saw stands after the price moves back, and closing works with real money off', async () => {
  const bot = await account();
  await bot.go();
  const id = await bot.openFilled('put_spread', 'SPY', at('10:05'));
  const exits = join(bot.root, 'state/condor', date, 'tracker/exits');
  await mkdir(exits, { recursive: true });
  await writeFile(join(exits, `${id}.json`), JSON.stringify({ tradeId: id, reason: 'STOP_LOSS', at: 'x' }));
  const now = at('11:00');
  const { ticket } = await real.closeTicket({ root: bot.root, config: base, id, feed: await bot.feed(now), now });
  assert.equal(ticket.reason.code, 'STOP_LOSS');
  await bot.preview(ticket, now);
  assert.ok(await bot.approve('close real SPY', now, { config: base, watched: false }));
});

test('it refuses when the account and the records differ', async () => {
  const bot = await account();
  await bot.go();
  const now = at('10:05');
  await assert.rejects(bot.open('put_spread', 'SPY', now, { omit: ['get_option_positions.json'] }), /no get_option_positions/);
  bot.held.set(`SPY-${date}-call-603`, 1);
  assert.equal(code(await bot.open('put_spread', 'SPY', now)), 'ACCOUNT_BUSY');
  bot.held.clear();
  const id = await bot.openFilled('put_spread', 'SPY', now);
  assert.equal(code(await bot.open('put_spread', 'SPY', at('10:10'))), 'ALREADY_TRADED');
  bot.held.delete(`SPY-${twoWeeks}-put-579`);
  assert.equal(code(await bot.close(id, at('11:00'), { asked: true })), 'LEG_MISSING');
  assert.match((await bot.sync(at('11:00'))).problems[0], /doesn't show every option/);
});

test('sync finds an order whose ID was never recorded, and one that was never placed', async () => {
  const bot = await account();
  await bot.go();
  const now = at('10:05');
  const { ticket } = await bot.open('put_spread', 'SPY', now);
  await bot.preview(ticket, now);
  const approved = await bot.approve('place real SPY', now);
  const early = await bot.sync(now + 60_000);
  assert.match(early.problems[0], /isn't at Robinhood yet/);
  assert.equal(early.stopped, null, 'one look is too soon to stop');
  const gone = await bot.sync(now + 6 * 60_000);
  assert.equal(gone.changes[0].status, 'not_placed');
  assert.match(gone.stopped.reason, /never showed up/);
  assert.match(gone.tellMathew.at(-1), /stopped opening new real trades/);
  assert.equal(gone.limits.atRisk, 265.16, 'it could still turn up, so it keeps its room');
  // Mathew approves it late in the Robinhood app.
  bot.fill(bot.place(approved, now + 20 * 60_000), 0.35);
  const late = await bot.sync(now + 21 * 60_000);
  assert.deepEqual(late.changes.map(change => change.status), ['order_found', 'filled']);
  assert.equal((await real.readReal(bot.root)).length, 1);
});

test('a trade closed in the app, leg by leg, or left to expire is finished at its real price', async () => {
  const outside = (bot, option, side, price, effect = 'close') => {
    const { symbol, expiration, strike, type } = byId.get(option);
    const order = { id: `app-${option}`, direction: side === 'buy' ? 'debit' : 'credit', state: 'confirmed', processed_quantity: '0', created_at: iso(at('15:31')),
      legs: [{ option_id: option, side, position_effect: effect, ratio_quantity: 1, chain_symbol: symbol, expiration_date: expiration, strike_price: String(strike), option_type: type, executions: [] }] };
    bot.orders.unshift(order);
    bot.fill(order, price);
  };
  const app = await account();
  await app.go();
  const id = await app.openFilled('condor', 'SPY', at('10:10'));
  outside(app, `SPY-${date}-put-594`, 'buy', 0.5);
  outside(app, `SPY-${date}-put-591`, 'sell', 0.1);
  assert.match((await app.sync(at('15:32'))).problems[0], /doesn't show every option/, 'half closed is not closed');
  outside(app, `SPY-${date}-call-606`, 'buy', 0.2);
  outside(app, `SPY-${date}-call-609`, 'sell', 0.05);
  const done = await app.sync(at('15:33'));
  assert.deepEqual([done.problems, done.closed], [[], [{ id, reason: 'CLOSED_OUTSIDE', profit: -13.32 }]]);

  const expired = await account();
  await expired.go();
  const kept = await expired.openFilled('condor', 'SPY', at('10:10'));
  expired.held.clear();
  const next = at('09:45', '2026-12-31');
  const waiting = await expired.sync(next);
  assert.match(waiting.problems[0], /Add daily get_equity_historicals/);
  assert.equal(waiting.stopped, null);
  assert.deepEqual((await expired.sync(next, { closes: 593 })).closed, [{ id: kept, reason: 'EXPIRED', profit: -58.16 }]);
});

test('the command line says real money is off', async () => {
  const bot = await account();
  await bot.go();
  const now = at('10:05');
  const { path } = await bot.feed(now);
  const { stdout } = await promisify(execFile)('node', ['--import', join(project, 'test/helpers/fixed-clock.mjs'), join(project, 'src/real-cli.mjs'), 'open', 'put_spread', 'SPY', '--snapshot', path],
    { cwd: bot.root, env: { ...process.env, TEST_NOW: String(now) } });
  assert.equal(code(JSON.parse(stdout)), 'REAL_OFF');
});

test('automatic: a condor opens and closes with nobody there, and every step has a line for Mathew', async () => {
  const bot = await account({ config: auto });
  await bot.go();
  const now = at('10:10');
  const { ticket } = await bot.open('condor', 'SPY', now);
  assert.equal(ticket.automatic, true);
  await assert.rejects(bot.auto(ticket, now), /hasn't accepted a preview/);
  assert.match((await bot.preview(ticket, now)).next, /^Automatic/);
  const early = await bot.feed(now);
  await assert.rejects(real.autoApprove({ root: bot.root, config: auto, id: ticket.ticketId, watched: true, feed: early, now: now + 1000 }), /Capture get_portfolio/, 'the account is read again after the preview');
  const order = bot.place(await bot.auto(ticket, now + 5000), now + 10_000);
  await real.recordPlaced({ root: bot.root, id: ticket.ticketId, orderId: order.id, now: now + 12_000 });
  bot.fill(order, 0.42);
  const opened = await bot.sync(now + 60_000);
  assert.deepEqual(opened.tellMathew, ['REAL MONEY: opened a SPY condor expiring Dec 30. Collected $42.00, can lose $258.32. Closes at $21.00 for a profit or $126.00 for a loss.']);

  const later = at('15:00');
  const close = await bot.close(ticket.tradeId, later);
  const first = await bot.order(close.ticket, later);
  assert.equal((await bot.close(ticket.tradeId, later + 3.5 * 60_000)).decision, 'CANCEL_FIRST', 'an automatic close is priced again after 2 minutes');
  first.state = 'cancelled';
  assert.match((await bot.sync(later + 4 * 60_000)).tellMathew[0], /close the SPY condor was cancelled before it filled. The trade is still open/);
  const again = await bot.close(ticket.tradeId, later + 5 * 60_000);
  bot.fill(await bot.order(again.ticket, later + 5 * 60_000), 0.44);
  assert.deepEqual((await bot.sync(later + 8 * 60_000)).tellMathew, ['REAL MONEY: the SPY condor is closed because it was time to close. Result after fees: a loss of $2.32.']);
});

test('automatic is only for rule exits without an alert, and only where Mathew set it', async () => {
  const bot = await account({ config: auto });
  await bot.go();
  const id = await bot.openFilled('put_spread', 'SPY', at('10:05'));
  const now = at('11:00');
  const asked = await bot.close(id, now, { asked: true });
  assert.equal(asked.ticket.automatic, false);
  await bot.preview(asked.ticket, now);
  await assert.rejects(bot.auto(asked.ticket, now), /Mathew approves it/);
  const later = at('11:30');
  const loss = { sold: [1.2, 1.25] };
  const alerted = await bot.close(id, later, loss);
  assert.match((await bot.preview(alerted.ticket, later, { order_checks: { alertType: 'X' } })).next, /wait for him to type/);
  await assert.rejects(bot.auto(alerted.ticket, later), /raised an alert/);
  // A run that died leaves a ticket; the next one starts over after 5 minutes.
  const dead = await bot.close(id, at('12:00'), loss);
  assert.equal((await bot.close(id, at('12:04'), loss)).ticket.ticketId, dead.ticket.ticketId);
  assert.notEqual((await bot.close(id, at('12:05'), loss)).ticket.ticketId, dead.ticket.ticketId);
  await assert.rejects(bot.auto(dead.ticket, at('12:05')), /no longer waiting/);
  const manual = await account();
  await manual.go();
  const { ticket } = await manual.open('put_spread', 'SPY', at('10:05'));
  await manual.preview(ticket, at('10:05'));
  await assert.rejects(manual.auto(ticket, at('10:05')), /Mathew approves every real open/);
});

test('runs that overlap: one ticket, one approval, and never more than the cap', async () => {
  const bot = await account({ config: auto });
  await bot.go();
  const now = at('10:05');
  const same = await Promise.all([1, 2, 3].map(() => bot.open('put_spread', 'SPY', now)));
  assert.deepEqual([new Set(same.map(item => item.ticket.ticketId)).size, same.filter(item => item.decision === 'PREVIEW').length], [1, 1]);
  const { ticket } = same.find(item => item.decision === 'PREVIEW');
  await bot.preview(ticket, now);
  const approvals = await Promise.allSettled([1, 2, 3].map(() => bot.auto(ticket, now)));
  assert.equal(approvals.filter(item => item.status === 'fulfilled').length, 1);

  const wide = await account({ config: auto });
  await wide.go();
  const all = await Promise.all([['put_spread', 'SPY'], ['put_spread', 'QQQ'], ['condor', 'SPY'], ['condor', 'QQQ']].map(([kind, symbol]) => wide.open(kind, symbol, now)));
  assert.deepEqual(all.map(item => item.decision).sort(), ['PREVIEW', 'PREVIEW', 'SKIP', 'SKIP']);

  const id = await account({ config: auto });
  await id.go();
  const trade = await id.openFilled('put_spread', 'SPY', now);
  const closes = await Promise.all([1, 2].map(() => id.close(trade, at('11:00'), { sold: [1.2, 1.25] })));
  assert.equal(new Set(closes.map(item => item.ticket.ticketId)).size, 1);
});

test('an entry is tried once a day, and a second approval waits until the first order is known', async () => {
  const bot = await account({ config: auto });
  await bot.go();
  const now = at('10:05');
  const first = await bot.open('put_spread', 'SPY', now);
  const second = await bot.open('put_spread', 'QQQ', now);
  await bot.preview(first.ticket, now);
  await bot.preview(second.ticket, now);
  const order = bot.place(await bot.auto(first.ticket, now), now + 5000);
  await assert.rejects(bot.auto(second.ticket, now + 10_000), /isn't known yet whether/);
  await real.recordPlaced({ root: bot.root, id: first.ticket.ticketId, orderId: order.id, now: now + 12_000 });
  assert.ok(await bot.auto(second.ticket, now + 15_000));
  order.state = 'rejected';
  assert.match((await bot.sync(now + 60_000)).tellMathew[0], /open the SPY put spread was rejected by Robinhood/);
  assert.equal(code(await bot.open('put_spread', 'SPY', now + 120_000)), 'ALREADY_TRIED');
});

test('the stop: by hand, or by itself when Robinhood and the records differ; closing still works', async () => {
  const bot = await account({ config: auto });
  await bot.go();
  const now = at('10:05');
  const id = await bot.openFilled('put_spread', 'SPY', now);
  const waiting = await bot.open('put_spread', 'QQQ', now + 150_000);
  await bot.preview(waiting.ticket, now + 150_000);
  await real.stop({ root: bot.root, why: 'Mathew typed stop', now: now + 160_000 });
  await assert.rejects(bot.auto(waiting.ticket, now + 165_000), /All new real trades are stopped/);
  assert.equal(code(await bot.open('condor', 'QQQ', now + 180_000)), 'STOPPED');
  assert.equal((await bot.close(id, at('11:00'), { sold: [1.2, 1.25] })).decision, 'PREVIEW');
  await assert.rejects(real.resume({ root: bot.root, words: ['resume'], now: at('11:01') }), /Only Mathew's/);
  await real.resume({ root: bot.root, words: ['resume', 'real', 'trades'], now: at('11:01') });
  assert.equal((await bot.sync(at('11:02'))).stopped, null);

  bot.held.set(`QQQ-${date}-call-603`, 1);
  const odd = await bot.sync(at('11:10'));
  assert.match(odd.stopped.reason, /options these records don't have/);
  assert.equal(odd.tellMathew.length, 1);
  await real.resume({ root: bot.root, words: ['resume', 'real', 'trades'], now: at('11:11') });
  assert.equal((await bot.sync(at('11:12'))).stopped, null, 'what he already looked at does not stop it twice');
});

test('a wrong or unknown order stops new trades, and a real fill is still recorded and watched', async () => {
  const bot = await account({ config: auto });
  await bot.go();
  const now = at('10:05');
  const { ticket } = await bot.open('put_spread', 'SPY', now);
  const order = await bot.order(ticket, now);
  order.price = '0.30';
  bot.fill(order, 0.3);
  const synced = await bot.sync(now + 120_000);
  assert.match(synced.stopped.reason, /doesn't have the approved price.*worse than its \$0.35 limit/);
  assert.equal((await real.readReal(bot.root))[0].credit, 0.3);

  const other = await account({ config: auto });
  await other.go();
  await other.order((await other.open('put_spread', 'SPY', now)).ticket, now);
  other.orders.unshift({ ...other.orders[0], id: 'order-twice' });
  assert.match((await other.sync(now + 120_000)).stopped.reason, /without a ticket/);
});

test('garbled replies refuse, and a documented empty list is empty', async () => {
  const bot = await account({ config: auto });
  await bot.go();
  const now = at('10:05');
  const id = await bot.openFilled('put_spread', 'SPY', now);
  for (const reply of [{}, { error: 'timeout' }, { data: {} }, { data: { orders: 'x' } }]) {
    await writeCapture(bot.root, 'bad', { 'get_option_orders.json': reply, 'get_option_positions.json': { data: { positions: null } } });
    await assert.rejects(buildSnapshot({ root: bot.root, captureId: 'bad' }));
  }
  await writeCapture(bot.root, 'bad', { 'get_option_orders.json': { data: { orders: null } } });
  assert.deepEqual((await buildSnapshot({ root: bot.root, captureId: 'bad' })).snapshot.orders, []);
  // One wild ask can't set the price: at most $30 over the midpoint.
  const wild = await bot.close(id, at('11:00'), { sold: [1.2, 2.4], asked: true });
  assert.equal(wild.ticket.price, 2.05);
});

test('a lock left by a run that died is taken over once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lock-'));
  await writeFile(join(root, 'lock.json'), JSON.stringify({ token: 'old', pid: 2 ** 30, at: Date.now() }));
  let inside = 0;
  let most = 0;
  await Promise.all([1, 2, 3, 4].map(() => withLock(root, async () => {
    inside += 1;
    most = Math.max(most, inside);
    await new Promise(done => { setTimeout(done, 20); });
    inside -= 1;
  })));
  assert.equal(most, 1);

  const tries = await Promise.all([1, 2, 3].map(number => createOnce(join(root, 'once.json'), `{"number":${number}}`)));
  assert.equal(tries.filter(Boolean).length, 1);
  assert.ok(JSON.parse(await readFile(join(root, 'once.json'), 'utf8')).number);
  assert.deepEqual((await readdir(root)).filter(name => name.endsWith('.tmp')), []);
});

test('repeated checks: each real trade is asked for until its one try is used or a limit ends its day', async () => {
  const bot = await account({ config: auto });
  await writeFile(join(bot.root, 'config/condor.json'), JSON.stringify(auto));
  await bot.go({ checks: 4 });
  const now = at('10:05');
  // Paper is done, so only real trades are left.
  for (const strategy of ['put_spread', 'condor']) for (const symbol of ['SPY', 'QQQ']) for (const { id: variant } of (strategy === 'condor' ? base.condor : base.putSpread).variants) {
    await mkdir(join(bot.root, 'state/condor', date, 'blocked'), { recursive: true });
    await writeFile(join(bot.root, 'state/condor', date, 'blocked', `${strategy}-${symbol}-${variant}.entry.json`), JSON.stringify({ date, strategy, symbol, variant, legs: {} }));
  }
  const left = async (time = now) => (await stillToOpen({ root: bot.root, now: time })).map(item => `${item.strategy} ${item.symbol}`);
  assert.deepEqual(await left(), ['putSpread SPY', 'putSpread QQQ', 'condor SPY', 'condor QQQ']);
  const { ticket } = await bot.open('condor', 'SPY', now);
  assert.deepEqual(await left(), ['putSpread SPY', 'putSpread QQQ', 'condor QQQ'], 'another run is on it');
  assert.ok((await left(now + 6 * 60_000)).includes('condor SPY'), 'a run that died frees it for the next check');
  bot.fill(await bot.order(ticket, now), ticket.price);
  await bot.sync(now + 120_000);
  assert.equal((await real.readReal(bot.root))[0].checksBefore, 3);
  await bot.openFilled('put_spread', 'SPY', now + 180_000);
  assert.deepEqual(await left(now + 360_000), ['putSpread QQQ', 'condor QQQ']);
  assert.equal(code(await bot.open('condor', 'QQQ', now + 360_000)), 'WEEKLY_LIMIT');
  assert.deepEqual(await left(now + 360_000), ['putSpread QQQ']);
  await real.stop({ root: bot.root, config: auto, why: 'test', now: now + 360_000 });
  assert.deepEqual(await left(now + 360_000), []);
});

test('IWM trades with real money under the same limits as SPY and QQQ', async () => {
  const now = at('10:05');
  const bot = await account({ config: auto });
  bot.iwm = true;
  await bot.go();
  const id = await bot.openFilled('put_spread', 'IWM', now);
  const [trade] = await real.readReal(bot.root);
  assert.deepEqual([trade.id, trade.symbol, trade.exit], [id, 'IWM', null]);
  const condor = await bot.open('condor', 'IWM', now + 180_000);
  assert.equal(condor.decision, 'PREVIEW');
  bot.fill(await bot.order(condor.ticket, now + 180_000), condor.ticket.price);
  await bot.sync(now + 300_000);
  assert.equal(code(await bot.open('put_spread', 'SPY', now + 360_000)), 'WEEKLY_LIMIT', 'all three tickers share the $600');

  const closing = await bot.close(id, now + 420_000, { sold: [1.20, 1.22] });
  assert.equal(closing.decision, 'PREVIEW');
  bot.fill(await bot.order(closing.ticket, now + 420_000), closing.ticket.price);
  await bot.sync(now + 540_000);
  assert.equal((await real.readReal(bot.root)).find(item => item.id === id).exit.real, true);
});

test('a ticker that is not on the real list never uses real money, whatever the switches say', async () => {
  const now = at('10:05');
  const paper = { ...auto, real: { ...auto.real, symbols: ['SPY', 'QQQ'] } };
  // A settings file without the list still keeps a new ticker on paper.
  const { symbols, ...older } = auto.real;
  for (const config of [paper, { ...auto, real: older }]) {
    const bot = await account({ config });
    bot.iwm = true;
    await bot.go();
    for (const strategy of ['put_spread', 'condor']) {
      assert.equal(code(await bot.open(strategy, 'IWM', now)), 'PAPER_ONLY');
      assert.equal(real.realCanStillOpen({ state: await real.readRealState(bot.root, now), config, strategy, symbol: 'IWM', now }), false);
    }
    assert.equal((await real.readTickets(bot.root)).length, 0);
    assert.equal((await bot.open('put_spread', 'SPY', now)).decision, 'PREVIEW');
  }
  assert.throws(() => validateConfig({ ...auto, real: { ...auto.real, symbols: ['TLT'] } }), /real.symbols/);

  // Approval checks the list again.
  const bot = await account({ config: auto });
  bot.iwm = true;
  await bot.go();
  const { ticket } = await bot.open('put_spread', 'IWM', now);
  await bot.preview(ticket, now);
  await assert.rejects(real.autoApprove({ root: bot.root, config: paper, id: ticket.ticketId, watched: true, feed: await bot.feed(now + 1000), now: now + 1000 }), /IWM trades on paper only/);
});

test('no real order opens after noon, and one still unfilled then is cancelled', async () => {
  const bot = await account({ config: auto });
  await bot.go({}, {}, '11:55');
  const late = await bot.open('condor', 'QQQ', at('11:59'));
  await bot.preview(late.ticket, at('11:59'));
  await assert.rejects(bot.auto(late.ticket, at('12:01')), /opens only from 09:50 to 12:00/);
  const now = at('11:56');
  const { ticket } = await bot.open('put_spread', 'SPY', now);
  await bot.order(ticket, now);
  const state = async time => (await real.status({ root: bot.root, config: auto, now: time })).pending.find(item => item.ticketId === ticket.ticketId).state;
  assert.deepEqual([await state(at('11:59')), await state(at('12:00'))], ['WORKING', 'CANCEL_FIRST']);
  assert.equal(code(await bot.open('put_spread', 'QQQ', at('12:01'))), 'OUTSIDE_ENTRY_TIME');
});
