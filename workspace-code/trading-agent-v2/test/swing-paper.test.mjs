import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { planOption, screenOptions, tradeDirection } from '../src/swing/plans.mjs';
import { approvePaper, paperStatus, previewPaper, submitPaper } from '../src/swing/paper.mjs';
import { createTradierSandbox } from '../src/swing/tradier.mjs';

const now = Date.parse('2026-11-30T17:30:00Z');
const expiration = '2027-01-15';
const bullish = { strength: 4, confirmed: true };
const bearish = { strength: 4, confirmed: true };
const report = { run_id: 'analysis-1', source: { run_id: 'research-1' } };

function fixture(type) {
  const symbol = `XYZ270115${type === 'call' ? 'C' : 'P'}00100000`;
  const option = {
    symbol, underlying: 'XYZ', root_symbol: 'XYZ', expiration_date: expiration,
    contract_size: 100, option_type: type, strike: 100, open_interest: 385, volume: 3,
    bid: 1.95, ask: 2.05, bid_date: now - 900_000, ask_date: (now - 900_000) / 1000
  };
  const summary = {
    ticker: 'XYZ', evidenceForDecision: [{ postId: 'p1', sourceUrl: 'https://example.com/story' }],
    decision: type === 'call' ? 'BUY' : 'SELL',
    signals: type === 'call' ? { bullish: [bullish] } : { bearish: [bearish] }
  };
  const orders = [];
  const positions = [];
  const broker = {
    quotes: async input => [option, { symbol: 'XYZ', last: 100, trade_date: now - 900_000 }]
      .filter(item => input.split(',').includes(item.symbol)),
    history: async () => [], expirations: async () => [expiration], chain: async () => [option],
    clock: async () => ({ state: 'open' }), positions: async () => positions, orders: async () => orders,
    optionBuyingPower: async () => 500, order: async id => orders.find(item => item.id === id),
    place: async (ticket, preview) => {
      if (preview) return { result: true, fees: 0, commission: 0 };
      if (ticket.side === 'buy_to_open') positions.push({ symbol, quantity: 1 });
      else positions.length = 0;
      const order = { id: orders.length + 1, tag: ticket.id, status: 'filled', exec_quantity: 1 };
      orders.push(order);
      return order;
    }
  };
  return { option, summary, broker, orders };
}

test('a validated bullish or bearish thesis selects only the corresponding listed option', async () => {
  for (const type of ['call', 'put']) {
    const { broker, summary, option } = fixture(type);
    const screen = await screenOptions({ broker, report, summary, now });
    assert.equal(screen.type, type);
    assert.equal(screen.candidates[0].contract, option.symbol);
    assert.equal(screen.researchRunId, 'research-1');
    assert.equal((await screenOptions({ broker, report, summary, now: now + 60 * 60_000 })).status, 'PASS');
  }
  assert.equal(tradeDirection({ decision: 'BUY', signals: { bullish: [bullish], bearish: [bearish] } }), null);
  assert.equal(tradeDirection({ decision: 'SELL', signals: { bearish: [{ ...bearish, confirmed: false }] } }), null);
  // A label that disagrees with its signals (old or hand-edited report) is not tradeable.
  assert.equal(tradeDirection({ decision: 'NO_ACTION', signals: { bullish: [bullish] } }), null);
  assert.equal(tradeDirection({ decision: 'BUY', signals: { bullish: [{ evidenceConclusion: 'supports-buy', requiresConfirmation: false }] } }), null);
});

test('paper entry and exit require matching approval and preserve the outcome across retries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-paper-'));
  try {
    const { broker, summary, option, orders } = fixture('put');
    const screen = await screenOptions({ broker, report, summary, now });
    const plan = planOption(screen, { contract: option.symbol, exitDate: '2026-12-04',
      invalidation: 104, earningsDate: 'none', earningsUrl: 'https://example.com/investors' }, now);
    const ticket = await previewPaper({ dir, broker, plan, side: 'buy_to_open', maxDebit: 210, now });
    const submit = overrides => submitPaper({ dir, broker, ticket, plan, maxDebit: 210, clock: () => now, ...overrides });
    await assert.rejects(submit({}), /current approval/);
    await approvePaper({ dir, ticket, now });
    await assert.rejects(submit({ ticket: { ...ticket, limit: 2.1 } }), /current approval/);
    assert.equal((await submit({})).status, 'filled');
    await assert.rejects(submit({}), /already attempted/);
    assert.equal(orders.length, 1);

    const exit = await previewPaper({ dir, broker, plan, side: 'sell_to_close', now });
    await approvePaper({ dir, ticket: exit, now });
    assert.equal((await submit({ ticket: exit })).status, 'filled');
    assert.equal((await paperStatus({ dir, broker, ticket: exit })).filledQuantity, 1);
    assert.equal(orders.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ambiguous submission is reconciled by its tag without a second submit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-timeout-'));
  try {
    const { broker, summary, option, orders } = fixture('call');
    const screen = await screenOptions({ broker, report, summary, now });
    const plan = planOption(screen, { contract: option.symbol, exitDate: '2026-12-04',
      invalidation: 95, earningsDate: 'none', earningsUrl: 'https://example.com/investors' }, now);
    const ticket = await previewPaper({ dir, broker, plan, side: 'buy_to_open', maxDebit: 210, now });
    await approvePaper({ dir, ticket, now });
    const place = broker.place;
    broker.place = async (...args) => { await place(...args); throw new Error('timeout'); };
    const submit = () => submitPaper({ dir, broker, ticket, plan, maxDebit: 210, clock: () => now });
    assert.equal((await submit()).status, 'UNKNOWN');
    await assert.rejects(submit(), /reconciliation/);
    assert.equal((await paperStatus({ dir, broker, ticket })).status, 'filled');
    await assert.rejects(submit(), /already attempted/);
    assert.equal(orders.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Tradier adapter produces the sandbox single-leg limit order form', async () => {
  let call;
  const broker = createTradierSandbox({ token: 'fixture', accountId: 'paper1', fetchImpl: async (url, init) => {
    call = { url, init };
    if (url.pathname.endsWith('/balances')) return Response.json({ balances: { margin: { option_buying_power: 500 } } });
    return Response.json({ order: { result: true } });
  } });
  assert.equal(await broker.optionBuyingPower(), 500);
  await broker.place({ id: 'paper-tag', ticker: 'XYZ', contract: 'XYZ270115P00100000',
    side: 'buy_to_open', quantity: 1, limit: 2.05 }, true);
  assert.equal(call.url.href, 'https://sandbox.tradier.com/v1/accounts/paper1/orders');
  assert.deepEqual(Object.fromEntries(call.init.body), { class: 'option', symbol: 'XYZ',
    option_symbol: 'XYZ270115P00100000', side: 'buy_to_open', type: 'limit', quantity: '1',
    duration: 'day', price: '2.05', tag: 'paper-tag', preview: 'true' });
});
