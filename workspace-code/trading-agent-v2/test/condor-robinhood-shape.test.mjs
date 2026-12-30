// One put spread and one condor from TA's go to a filled close, through the same commands the agents
// run. Every tool call and every made-up reply is checked against Robinhood's published tool list, so
// a wrong field name, type, or missing field fails here. Nothing reaches Robinhood.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { writeDailyResult } from '../src/condor/daily-result.mjs';
import { readReal } from '../src/condor/real-orders.mjs';
import { isSession } from '../src/swing/robinhood-raw.mjs';

const run = promisify(execFile);
const { tools } = JSON.parse(await readFile(new URL('./fixtures/robinhood-tools.json', import.meta.url), 'utf8'));
const DAY = '2027-03-02';
const LATER = '2027-03-16';
const ACCOUNT = 'TEST00001';
const at = (clock, day = DAY) => Date.parse(`${day}T${clock}:00-05:00`);
const iso = ms => new Date(ms).toISOString();

const typeOf = value => (value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value);
/** Throws unless `value` fits this part of a tool's published schema. */
function fits(value, schema, where) {
  assert.ok([schema.type].flat().includes(typeOf(value)), `${where} is ${typeOf(value)}, not ${schema.type}`);
  if (typeOf(value) === 'array') value.forEach((item, i) => fits(item, schema.items, `${where}[${i}]`));
  if (typeOf(value) !== 'object') return;
  for (const name of schema.required ?? []) assert.ok(Object.hasOwn(value, name), `${where}.${name} is missing`);
  for (const [name, item] of Object.entries(value)) {
    if (schema.properties?.[name]) fits(item, schema.properties[name], `${where}.${name}`);
    else assert.notEqual(schema.additionalProperties, false, `${where}.${name} is not a field Robinhood has`);
  }
}

const option = (type, expiration, strike, bid, ask, delta) => ({ id: randomUUID(), type, expiration, strike, bid, ask, delta });
/** A pretend Robinhood with one Agentic account. SPY stays at $600. */
function robinhood(clock) {
  const options = [
    ...[[584, 2.80, 2.82, 0.21], [583, 2.60, 2.62, 0.195], [582, 2.42, 2.44, 0.18], [580, 2.20, 2.22, 0.165], [579, 2.07, 2.09, 0.15]].map(([strike, ...rest]) => option('put', LATER, strike, ...rest)),
    ...[[0, 1.90, 2.10, 0.5], [3, 0.80, 0.81, 0.25], [6, 0.35, 0.36, 0.10], [9, 0.14, 0.15, 0.04]].flatMap(([away, ...rest]) => [option('put', DAY, 600 - away, ...rest), option('call', DAY, 600 + away, ...rest)])
  ];
  const byId = new Map(options.map(item => [item.id, item]));
  const orders = [];
  const held = new Map();
  const quoteOf = item => ({ instrument_id: item.id, ask_price: item.ask.toFixed(4), ask_size: 50, bid_price: item.bid.toFixed(4), bid_size: 50, break_even_price: '1', adjusted_mark_price: '1', mark_price: '1',
    high_fill_rate_buy_price: '1', low_fill_rate_buy_price: '1', high_fill_rate_sell_price: '1', low_fill_rate_sell_price: '1', previous_close_price: '1', previous_close_date: '2027-03-01', implied_volatility: '0.2',
    delta: String(item.type === 'put' ? -item.delta : item.delta), gamma: '0', rho: '0', theta: '0', vega: '0', open_interest: 500, volume: 100, chance_of_profit_long: '0.5', chance_of_profit_short: '0.5', updated_at: iso(clock.now - 5000) });
  const ticks = { above_tick: '0.01', below_tick: '0.01', cutoff_price: '0.00' };
  const days = [];
  for (let time = Date.parse(`${DAY}T00:00:00Z`) - 86_400_000; days.length < 80; time -= 86_400_000) if (isSession(iso(time).slice(0, 10))) days.unshift(iso(time).slice(0, 10));
  const bar = (begins_at, close, size) => ({ begins_at, open_price: String(close), close_price: String(close), high_price: String(close + size), low_price: String(close - size), volume: 1000, session: 'reg' });
  const wave = [0, 2, 4, 2, 0, -2, -4, -2];
  const bars = {
    day: () => days.map((date, i) => bar(`${date}T00:00:00Z`, 600 - (days.length - 1 - i) * 0.25 + wave[(days.length - 1 - i) % 8] / 2, 3)),
    hour: () => days.slice(-21).flatMap((date, d) => Array.from({ length: 7 }, (_, h) => bar(iso(at('09:30', date) + h * 3_600_000), 600 + wave[(d * 7 + h) % 8] / 2, 0.5))),
    '5minute': () => [...days.slice(-3).flatMap(date => Array.from({ length: 78 }, (_, i) => bar(iso(at('09:30', date) + i * 300_000), 600 + (i % 4 < 2 ? 0.2 : -0.2), 0.1))),
      ...Array.from({ length: Math.max(0, Math.floor((clock.now - at('09:30')) / 300_000)) }, (_, i) => bar(iso(at('09:30') + i * 300_000), 599.8 + (i > 2 ? 0.1 : 0), 0.1))]
  };
  const answers = {
    get_equity_quotes: ({ symbols }) => ({ results: symbols.map(symbol => ({ quote: { symbol, last_trade_price: '600.0000', venue_last_trade_time: iso(clock.now - 5000), last_non_reg_trade_price: null, venue_last_non_reg_trade_time: null,
      adjusted_previous_close: '600', previous_close: '600', previous_close_date: '2027-03-01', bid_price: '599.99', venue_bid_time: iso(clock.now), ask_price: '600.01', venue_ask_time: iso(clock.now), has_traded: true, state: 'active' } })) }),
    get_equity_historicals: ({ symbols, interval }) => ({ results: symbols.map(symbol => ({ symbol, interval, bounds: 'regular', bars: bars[interval]() })) }),
    get_option_instruments: ({ expiration_dates }) => ({ next: '', instruments: options.filter(item => item.expiration === expiration_dates).map(item => ({ id: item.id, chain_id: 'chain', chain_symbol: 'SPY', underlying_type: 'equity', expiration_date: item.expiration,
      sellout_datetime: `${item.expiration}T20:30:00Z`, strike_price: item.strike.toFixed(4), type: item.type, state: 'active', tradability: 'tradable', trade_value_multiplier: '100.0000', min_ticks: ticks })) }),
    get_option_quotes: ({ instrument_ids }) => ({ results: instrument_ids.map(id => ({ quote: quoteOf(byId.get(id)) })) }),
    get_portfolio: () => ({ total_value: '1050', equity_value: '0', options_value: '0', futures_value: '0', event_contracts_value: '0', crypto_value: '0', cash: '1050', pending_deposits: '0', mutual_funds_value: '0', fixed_income_value: '0', currency: 'USD',
      buying_power: { buying_power: '1050.0000', unleveraged_buying_power: '1050.0000', intraday_buying_power: null, off_intraday_buying_power: null, display_currency: 'USD' } }),
    // Robinhood's schema allows null for an empty list.
    get_option_positions: () => ({ positions: [...held].some(([, count]) => count) ? [...held].filter(([, count]) => count).map(([id, count]) => ({ option_id: id, chain_id: 'chain', chain_symbol: 'SPY', type: count < 0 ? 'short' : 'long', quantity: `${Math.abs(count)}.0000`,
      average_price: '1', expiration_date: byId.get(id).expiration, trade_value_multiplier: '100.0000', intraday_average_open_price: '1', intraday_quantity: '1', pending_buy_quantity: '0', pending_sell_quantity: '0', pending_exercise_quantity: '0', pending_assignment_quantity: '0', pending_expiration_quantity: '0' })) : null }),
    get_option_orders: () => ({ orders: orders.length ? orders : null, next: '' }),
    review_option_order: ({ chain_symbol, underlying_type, ...order }) => ({ ...order, order_checks: {}, option_quotes: order.legs.map(leg => quoteOf(byId.get(leg.option_id))),
      collateral: { account_number: ACCOUNT, cash: { amount: '265.00', direction: order.direction === 'credit' ? 'debit' : 'credit', infinite: false }, equities: null } }),
    place_option_order: ({ ref_id, account_number, legs, ...order }) => {
      const placed = { id: randomUUID(), chain_id: 'chain', chain_symbol: 'SPY', state: 'confirmed', trigger: 'immediate', processed_quantity: '0.0000', pending_quantity: '1.0000', canceled_quantity: '0.0000', stop_price: null, premium: '35', processed_premium: '0', trade_value_multiplier: '100.0000',
        opening_strategy: null, closing_strategy: null, placed_agent: 'agentic', agent_initiated: true, created_at: iso(clock.now), last_transaction_at: null, is_replaceable: true, ...order, price: Number(order.price).toFixed(4), quantity: '1.0000',
        legs: legs.map(leg => { const item = byId.get(leg.option_id); return { ...leg, id: randomUUID(), expiration_date: item.expiration, strike_price: item.strike.toFixed(4), option_type: item.type, executions: null }; }) };
      orders.unshift(placed);
      return { order: placed };
    }
  };
  return {
    byId,
    call: (tool, args) => {
      fits(args, tools[tool].input, tool);
      const reply = { data: answers[tool](args), guide: 'x' };
      fits(reply, tools[tool].output, `${tool} reply`);
      return reply;
    },
    /** Fills the newest order leg by leg, at prices that add up to its limit. */
    fill: () => {
      const [order] = orders;
      const pays = order.direction === 'credit' ? 'sell' : 'buy';
      const first = order.legs.find(leg => leg.side === pays);
      const others = order.legs.filter(leg => leg !== first);
      const net = Number(order.price) - others.reduce((sum, leg) => sum + (leg.side === pays ? 1 : -1) * 0.1, 0);
      for (const leg of order.legs) {
        leg.executions = [{ id: randomUUID(), price: (leg === first ? net : 0.1).toFixed(4), quantity: '1.0000', settlement_date: '2027-03-03', trade_date: DAY, timestamp: iso(clock.now) }];
        held.set(leg.option_id, (held.get(leg.option_id) ?? 0) + (leg.side === 'buy' ? 1 : -1));
      }
      Object.assign(order, { state: 'filled', processed_quantity: '1.0000', pending_quantity: '0.0000', processed_premium: String(Number(order.price) * 100), last_transaction_at: iso(clock.now) });
    }
  };
}

/** A project folder with real money on, and the agents' commands on a made-up clock. */
async function setup() {
  const clock = { now: at('08:59') };
  const root = await mkdtemp(join(tmpdir(), 'condor-shape-'));
  for (const name of ['condor-ta.json', 'condor.json', 'condor-tracker.json']) await cp(resolve('config', name), join(root, 'config', name));
  const config = JSON.parse(await readFile(join(root, 'config/condor.json'), 'utf8'));
  config.condor.realMoney = true;
  config.putSpread.realMoney = true;
  await writeFile(join(root, 'config/condor.json'), JSON.stringify(config));
  const rh = robinhood(clock);
  const cli = async (script, ...args) => {
    clock.now += 10_000;
    const { stdout } = await run(process.execPath, ['--import', resolve('test/helpers/fixed-clock.mjs'), resolve('src', `${script}-cli.mjs`), ...args], { cwd: root, env: { ...process.env, TEST_NOW: String(clock.now) } });
    return JSON.parse(stdout);
  };
  const saveAs = async (path, reply) => {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), JSON.stringify(reply));
    await utimes(join(root, path), clock.now / 1000, clock.now / 1000);
  };
  /** Calls each [tool, args] and saves every whole reply, as the agents do. */
  const save = async (id, calls) => {
    const seen = {};
    for (const [tool, args] of calls) await saveAs(`outputs/robinhood-raw/${id}/${tool}-${seen[tool] = (seen[tool] ?? 0) + 1}.json`, rh.call(tool, args));
    return id;
  };
  let count = 0;
  const account_number = ACCOUNT;
  const account = [['get_portfolio', { account_number }], ['get_option_positions', { account_number }], ['get_option_orders', { account_number }]];
  const snapshot = async calls => (await cli('condor', 'snapshot', await save(`cap-${count += 1}`, calls))).snapshot;
  const quotes = expiration => [['get_equity_quotes', { symbols: ['SPY'] }], ['get_option_instruments', { chain_symbol: 'SPY', expiration_dates: expiration }],
    ['get_option_quotes', { instrument_ids: [...rh.byId.values()].filter(item => item.expiration === expiration).map(item => item.id) }]];
  /** Steps 2 to 6 of "Every real order" in action.md. Returns the exact order sent. */
  const order = async (ticket, wrap = reply => reply) => {
    const preview = rh.call('review_option_order', { ...ticket.robinhoodPreview, account_number });
    await saveAs(ticket.savePreviewAs, wrap(preview));
    assert.match((await cli('real', 'previewed', ticket.ticketId)).next, /^Automatic/);
    clock.now += 10_000;
    const { robinhoodPlace } = await cli('real', 'auto', ticket.ticketId, '--snapshot', await snapshot(account));
    const { data } = rh.call('place_option_order', { ...robinhoodPlace, account_number });
    await cli('real', 'placed', ticket.ticketId, data.order.id);
    clock.now += 10_000;
    const waiting = await cli('real', 'sync', '--snapshot', await snapshot(account));
    assert.deepEqual([waiting.problems, waiting.pending.map(item => item.state)], [[], ['WORKING']]);
    rh.fill();
    clock.now += 60_000;
    return { sent: robinhoodPlace, done: await cli('real', 'sync', '--snapshot', await snapshot(account)) };
  };
  return { root, clock, rh, cli, save, snapshot, quotes, account, order };
}

test('a put spread and a condor, from TA\'s go to a filled close, in the shapes Robinhood publishes', async () => {
  const { root, clock, rh, cli, save, snapshot, quotes, account, order } = await setup();
  const say = decision => ({ decision, reasons: [{ code: 'TEST', text: 'made up' }] });
  const both = { SPY: say('GO'), QQQ: say('SKIP') };
  await writeDailyResult({ root, result: { schemaVersion: 1, check: 'research', date: DAY, createdAt: iso(at('08:45')), symbols: both, putSpread: both } });
  const symbols = ['SPY'];
  const chart = (interval, start_time) => ['get_equity_historicals', { symbols, interval, start_time, ...(interval === 'day' ? {} : { bounds: 'regular' }) }];
  const charts = [['get_equity_quotes', { symbols }], chart('5minute', '2027-02-23T00:00:00Z'), chart('hour', '2027-01-26T00:00:00Z'), chart('day', '2026-11-02T00:00:00Z'), ...quotes(DAY).slice(1)];
  await cli('ta', 'levels', await save('levels', charts));
  clock.now = at('09:50') + 30_000;
  const go = await cli('ta', 'calm', await save('calm', charts));
  assert.deepEqual(go.tellAction, ['Open: put_spread SPY', 'Open: condor SPY'], JSON.stringify(go.tell));

  const effects = sent => sent.legs.map(leg => { const { type, strike } = rh.byId.get(leg.option_id); return `${leg.side} ${strike} ${type} ${leg.position_effect}`; });
  const terms = ({ direction, type, quantity, price, time_in_force, market_hours }) => [direction, type, quantity, price, time_in_force, market_hours].join(' ');
  const text = reply => ({ content: [{ type: 'text', text: JSON.stringify(reply) }] });
  const open = async (strategy, expiration, wrap) => {
    const file = await snapshot([...quotes(expiration), ...account]);
    await cli('condor', 'open', strategy, 'SPY', '--snapshot', file);
    const { ticket } = await cli('real', 'open', strategy, 'SPY', '--snapshot', file);
    return order(ticket, wrap);
  };
  const put = await open('put_spread', LATER);
  assert.deepEqual(effects(put.sent), ['sell 583 put open', 'buy 580 put open']);
  assert.equal(terms(put.sent), 'credit limit 1 0.40 gfd regular_hours');
  assert.match(put.done.tellMathew[0], /opened a SPY put spread .* Collected \$40.00/);
  const condor = await open('condor', DAY, text);
  assert.deepEqual(effects(condor.sent), ['sell 594 put open', 'buy 591 put open', 'sell 606 call open', 'buy 609 call open']);
  assert.equal(terms(condor.sent), 'credit limit 1 0.42 gfd regular_hours');

  // Both sold sides get cheap. The Tracker sees it and tells Action, which closes them.
  clock.now = at('13:00');
  for (const item of rh.byId.values()) Object.assign(item, [583, 594, 606].includes(item.strike) ? { bid: 0.13, ask: 0.14 } : { bid: 0.05, ask: 0.06 });
  const { capture } = await cli('condor-tracker', 'start');
  await save(capture.captureId, ['get_equity_quotes', 'get_option_quotes'].map(tool => [tool, capture[tool]]));
  await save(capture.positions.captureId, [['get_option_positions', { account_number: ACCOUNT, ...capture.positions.get_option_positions }]]);
  const { closes } = await cli('condor-tracker', 'check', capture.captureId);
  const ids = closes.map(item => item.tradeId).filter(id => id.endsWith('-real'));
  assert.deepEqual(ids.sort(), [`${DAY}-SPY-condor-d10-tp50-real`, `${DAY}-SPY-put_spread-real`]);
  const legIds = [...new Set((await readReal(root)).flatMap(trade => Object.values(trade.legs).map(leg => leg.instrumentId)))];
  const closed = [];
  for (const id of ids) {
    const file = await snapshot([['get_equity_quotes', { symbols }], ['get_option_quotes', { instrument_ids: legIds }], ...account]);
    closed.push(await order((await cli('real', 'close', id, '--snapshot', file)).ticket));
  }
  assert.deepEqual(closed.map(item => effects(item.sent)), [['buy 594 put close', 'sell 591 put close', 'buy 606 call close', 'sell 609 call close'], ['buy 583 put close', 'sell 580 put close']]);
  assert.deepEqual(closed.map(item => terms(item.sent)), ['debit limit 1 0.21 gfd regular_hours', 'debit limit 1 0.20 gfd regular_hours']);
  assert.match(closed[1].done.tellMathew[0], /SPY put spread is closed because it reached its profit/);
  assert.deepEqual([closed[1].done.problems, closed[1].done.stopped, closed[1].done.open], [[], null, []]);
  assert.deepEqual((await readReal(root)).map(trade => trade.exit.profit > 0), [true, true]);

  // Robinhood now sends null for the empty list of positions. The Tracker must read it as "nothing held".
  const last = await cli('condor-tracker', 'start');
  await save(last.capture.positions.captureId, [['get_option_positions', { account_number: ACCOUNT, nonzero: true }]]);
  if (last.capture.get_equity_quotes) await save(last.capture.captureId, ['get_equity_quotes', 'get_option_quotes'].map(tool => [tool, last.capture[tool]]));
  const end = await cli('condor-tracker', 'check', last.capture.captureId);
  assert.deepEqual([end.real.unread, end.real.problems], [undefined, []], JSON.stringify(end.real));
});
