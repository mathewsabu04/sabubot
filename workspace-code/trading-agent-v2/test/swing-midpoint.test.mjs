import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ENTRY_MAX_SPREAD, CLOSE_MAX_SPREAD, midLimit, planOption, screenOptions } from '../src/swing/plans.mjs';
import { previewPaper, recordRobinhoodOrder } from '../src/swing/paper.mjs';
import { createSnapshotBroker, occSymbol } from '../src/swing/snapshot.mjs';
import { writeJsonAtomic } from '../src/storage/json-files.mjs';

const now = Date.parse('2026-12-01T16:00:00Z');
const asOf = new Date(now - 60_000).toISOString();
const contract = occSymbol('XYZ', '2027-02-19', 'call', 100);
const report = { run_id: 'analysis-1', source: { run_id: 'research-1' } };
const summary = { ticker: 'XYZ', keyEvidence: [] };

const brokerAt = ({ bid, ask, orders = [], positions = [] }) => createSnapshotBroker({
  source: 'robinhood-mcp', capturedAt: asOf, marketOpen: true, buyingPower: 1000,
  quotes: [{ symbol: 'XYZ', last: 100, asOf }],
  options: [{ underlying: 'XYZ', expiration: '2027-02-19', type: 'call', strike: 100, bid, ask, asOf,
    openInterest: 400, volume: 20, instrumentId: 'inst-1' }],
  history: { XYZ: [] }, positions, orders
}, now);

async function proposal(dir) {
  const screen = await screenOptions({ broker: brokerAt({ bid: 1.95, ask: 2.15 }), report, summary, type: 'call', now });
  const plan = planOption(screen, { contract, exitDate: '2026-12-10', invalidation: 96,
    earningsDate: 'none', earningsUrl: 'https://example.com/ir' }, now);
  await writeJsonAtomic(join(dir, `proposal-${plan.id}.json`), plan);
  return plan;
}

test('the entry limit is the midpoint rounded up to the cent, never above the ask', () => {
  assert.equal(ENTRY_MAX_SPREAD, 0.10);
  assert.equal(CLOSE_MAX_SPREAD, 0.20);
  assert.equal(midLimit(12.5, 12.8), 12.65);
  assert.equal(midLimit(1.95, 2.04), 2);
  assert.equal(midLimit(2.94, 3), 2.97);
  assert.equal(midLimit(2.45, 2.45), 2.45);
});

test('entries need a bid-ask gap of 10% or less, but closes still go through at a wider gap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-mid-spread-'));
  try {
    // 13% gap: no entry candidate.
    const wide = await screenOptions({ broker: brokerAt({ bid: 1.8, ask: 2.05 }), report, summary, type: 'call', now });
    assert.equal(wide.status, 'PASS');

    const plan = await proposal(dir);
    const ticket = await previewPaper({ dir, broker: brokerAt({ bid: 1.95, ask: 2.15 }), plan, side: 'buy_to_open', maxDebit: 300, now });
    await recordRobinhoodOrder({ dir, ticket, orderId: 'o1' });
    await assert.rejects(previewPaper({ dir, broker: brokerAt({ bid: 1.7, ask: 1.98 }), plan, side: 'buy_to_open', maxDebit: 300, now }),
      /spread or freshness/, 'a 15% gap blocks a new entry');
    const held = brokerAt({ bid: 1.7, ask: 1.98, positions: [{ contract, quantity: 1 }],
      orders: [{ id: 'o1', contract, status: 'filled', filledPrice: 2.05, filledQuantity: 1 }] });
    const close = await previewPaper({ dir, broker: held, plan, side: 'sell_to_close', now });
    assert.equal(close.limit, 1.7, 'a 15% gap still lets the trade close at the bid');
    assert.deepEqual(close.robinhoodOrder.legs, [{ option_id: 'inst-1', side: 'sell', position_effect: 'close', ratio_quantity: 1 }]);
    assert.equal(close.robinhoodOrder.price, '1.70');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an unfilled entry gets one step-up, halfway to the ask, only after it is cancelled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-mid-retry-'));
  try {
    const plan = await proposal(dir);
    assert.deepEqual([plan.plannedLimit, plan.maxLimit, plan.maxLossBeforeFees], [2.05, 2.15, 205]);

    const first = await previewPaper({ dir, broker: brokerAt({ bid: 1.95, ask: 2.15 }), plan, side: 'buy_to_open', maxDebit: 300, now });
    assert.equal(first.robinhoodOrder.price, '2.05');
    assert.equal(first.retryOf, undefined);
    await assert.rejects(previewPaper({ dir, broker: brokerAt({ bid: 1.95, ask: 2.15 }), plan, side: 'buy_to_open',
      maxDebit: 300, retry: true, now }), /No recorded entry order/);
    await recordRobinhoodOrder({ dir, ticket: first, orderId: 'o1' });

    const working = brokerAt({ bid: 1.95, ask: 2.15, orders: [{ id: 'o1', contract, status: 'confirmed' }] });
    await assert.rejects(previewPaper({ dir, broker: working, plan, side: 'buy_to_open', maxDebit: 300, retry: true, now }),
      /o1 is open; cancel it first/);

    const cancelled = brokerAt({ bid: 1.95, ask: 2.15, orders: [{ id: 'o1', contract, status: 'cancelled' }] });
    const second = await previewPaper({ dir, broker: cancelled, plan, side: 'buy_to_open', maxDebit: 300, retry: true, now });
    assert.deepEqual([second.limit, second.retryOf, second.robinhoodOrder.price], [2.1, first.id, '2.10']);
    assert.equal(second.robinhoodPlace.ref_id, second.id, 'the step-up is a new order with its own ref_id');
    assert.deepEqual(await recordRobinhoodOrder({ dir, ticket: second, orderId: 'o2' }),
      { ticketId: second.id, orderId: 'o2', recorded: true, replaced: 'o1' });
    const attempt = JSON.parse(await readFile(join(dir, `attempt-${plan.id}-buy_to_open.json`), 'utf8'));
    assert.deepEqual(attempt, { ticketId: second.id, orderId: 'o2', venue: 'robinhood', previous: { ticketId: first.id, orderId: 'o1' } });

    const cancelledAgain = brokerAt({ bid: 1.95, ask: 2.15, orders: [{ id: 'o2', contract, status: 'cancelled' }] });
    await assert.rejects(previewPaper({ dir, broker: cancelledAgain, plan, side: 'buy_to_open', maxDebit: 300, retry: true, now }),
      /already had its one step-up/);
    await assert.rejects(recordRobinhoodOrder({ dir, ticket: first, orderId: 'o3' }), /already have a recorded order/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a Robinhood ticket needs the proposal\'s option id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-mid-id-'));
  try {
    const { instrumentId, ...plan } = await proposal(dir);
    assert.equal(instrumentId, 'inst-1');
    await assert.rejects(previewPaper({ dir, broker: brokerAt({ bid: 1.95, ask: 2.15 }), plan, side: 'buy_to_open', maxDebit: 300, now }),
      /no Robinhood option id/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an entry is refused when the midpoint has moved above the proposal\'s ask', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-mid-ran-'));
  try {
    const plan = await proposal(dir);
    await assert.rejects(previewPaper({ dir, broker: brokerAt({ bid: 2.2, ask: 2.3 }), plan, side: 'buy_to_open', maxDebit: 300, now }),
      /\$2\.25 is above the proposal's ask of \$2\.15; the price moved up/);
    // A lower price is fine: the limit follows today's midpoint.
    const cheaper = await previewPaper({ dir, broker: brokerAt({ bid: 1.9, ask: 2 }), plan, side: 'buy_to_open', maxDebit: 300, now });
    assert.equal(cheaper.limit, 1.95);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
