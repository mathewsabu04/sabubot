import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { approveSale, approveTickets } from '../src/swing/approvals.mjs';
import { exitCheck, stopReviewDir } from '../src/swing/review.mjs';
import { buildTicket, recordRobinhoodOrder } from '../src/swing/tickets.mjs';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { enter, marketBroker, setMark, spreadMarket } from './helpers/spread-market.mjs';

// Every selling rule sells without Mathew's message (his decision, 2026-12-28).
const MINUTE = 60_000;
const DAY = 86_400_000;
const OPEN_CHECK = Date.parse('2026-12-02T14:45:00Z'); // Wednesday, 9:45 AM Eastern
const CLOSE_CHECK = Date.parse('2026-12-02T20:00:00Z'); // 3:00 PM Eastern

async function inTemp(work) {
  const dir = await mkdtemp(join(tmpdir(), 'swing-auto-sell-'));
  try {
    await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const checkAll = (dir, market) => exitCheck({ dir, broker: marketBroker(market), now: market.now });
const closeTicket = (dir, market, plan, retry = false) =>
  buildTicket({ dir, broker: marketBroker(market), plan, side: 'sell_to_close', retry, now: market.now });
const approve = async (dir, market, ticket) => approveSale({ dir, ticket, now: market.now,
  check: { ...await checkAll(dir, market), snapshotAt: marketBroker(market).capturedAt } });
/** Records the sale's order and has Robinhood show it cancelled with nothing filled. */
async function cancelUnfilled(dir, market, ticket, orderId) {
  await recordRobinhoodOrder({ dir, ticket, orderId });
  market.orders.push({ id: orderId, legs: [{ contract: market.long }, { contract: market.short }], direction: 'credit', status: 'cancelled' });
}
const redHealth = (dir, plan) => writeJsonAtomic(join(dir, 'health', plan.id, '2026-12-02.json'),
  { color: 'RED', date: '2026-12-02', red: ['THESIS_BROKEN'] });

/** Each rule, and what makes the $2.00 spread hit it at the close check. */
const RULES = {
  HARD_FLOOR: ({ market }) => setMark(market, 0.75),
  STOP_LOSS: async ({ dir, market, plan }) => {
    setMark(market, 1.1);
    await writeJsonAtomic(join(stopReviewDir(dir, plan.id), 'decision.json'), { decision: 'SELL', decidedAt: '2026-12-02T19:55:00Z' });
  },
  // The review said sell, then the price came back above the stop.
  STOP_REVIEW_SELL: async ({ dir, market, plan }) => {
    setMark(market, 1.5);
    await writeJsonAtomic(join(stopReviewDir(dir, plan.id), 'decision.json'), { decision: 'SELL', decidedAt: '2026-12-02T19:55:00Z' });
  },
  THESIS_INVALIDATED: ({ market }) => {
    setMark(market, 1.6); market.spot = 89;
    market.history = { XYZ: [{ date: '2026-11-30', close: 89.5 }, { date: '2026-12-01', close: 88 }] };
  },
  EXIT_DATE_REACHED: ({ market }) => { market.now = Date.parse('2026-12-28T20:00:00Z'); },
  NEAR_EXPIRATION: ({ market }) => { market.now = Date.parse('2026-12-30T20:00:00Z'); },
  HEALTH_RED: async ({ dir, market, plan }) => { setMark(market, 1.7); await redHealth(dir, plan); }
};

test('every selling rule sells at the close check without a message, for calls and puts', () => inTemp(async root => {
  for (const type of ['call', 'put']) {
    for (const [rule, trip] of Object.entries(RULES)) {
      const dir = join(root, type, rule);
      const market = spreadMarket({ type });
      const { plan } = await enter(dir, market);
      market.now = CLOSE_CHECK;
      await trip({ dir, market, plan });
      if (type === 'put' && rule === 'THESIS_INVALIDATED') {
        market.spot = 111;
        market.history = { XYZ: [{ date: '2026-11-30', close: 110.5 }, { date: '2026-12-01', close: 112 }] };
      }
      const ticket = await closeTicket(dir, market, plan);
      const result = await approve(dir, market, ticket);
      assert.ok(result.reasons.includes(rule), `${type} ${rule}: ${result.reasons}`);
      assert.deepEqual(result.approved.map(item => item.robinhoodPlace), [{ ...ticket.robinhoodOrder, ref_id: ticket.id }]);
      const saved = await readJson(join(dir, `approval-${ticket.id}.json`));
      assert.deepEqual([saved.standing, saved.request], ['SELL_RULE', undefined], `${type} ${rule}`);
      await assert.rejects(approve(dir, market, ticket), /already approved/, `${type} ${rule}: works once`);
    }
  }
}));

test('a stop waits for its review, and a trade no rule flags is never sold on its own', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  market.now = CLOSE_CHECK; setMark(market, 1.1);
  let ticket = await closeTicket(dir, market, plan);
  await assert.rejects(approve(dir, market, ticket), /No selling rule asks for this sale: the exit check says STOP_REVIEW \(STOP_LOSS\).*type close XYZ/);

  // The review held it: the stop no longer sells.
  await writeJsonAtomic(join(stopReviewDir(dir, plan.id), 'decision.json'), { decision: 'HOLD', decidedAt: '2026-12-02T19:55:00Z' });
  await assert.rejects(approve(dir, market, ticket), /the exit check says HOLD/);

  // Two closes past the invalidation price are not three.
  setMark(market, 1.6); market.spot = 89; market.now += MINUTE;
  market.history = { XYZ: [{ date: '2026-11-30', close: 95 }, { date: '2026-12-01', close: 88 }] };
  ticket = await closeTicket(dir, market, plan);
  await assert.rejects(approve(dir, market, ticket), /the exit check says HOLD/);
  assert.equal((await approveTickets({ dir, action: 'close', names: ['XYZ'], now: market.now })).approved.length, 1, 'his message still sells it');
}));

test('in the morning only take profit sells on its own; his message still sells anything', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  market.now = OPEN_CHECK; setMark(market, 0.75);
  let ticket = await closeTicket(dir, market, plan);
  await assert.rejects(approve(dir, market, ticket), /Too early in the day for HARD_FLOOR: before 11:00 AM ET only take profit sells on its own.*type close XYZ/);
  assert.equal((await approveTickets({ dir, action: 'close', names: ['XYZ'], now: market.now })).approved.length, 1);
}));

test('a winner that also has a red health check sells in the morning only while it is in profit', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  await redHealth(dir, plan);
  market.now = OPEN_CHECK + DAY; setMark(market, 3.1);
  const result = await approve(dir, market, await closeTicket(dir, market, plan));
  assert.deepEqual([result.reasons, result.gainPct], [['TAKE_PROFIT', 'HEALTH_RED'], 55]);
}));

test('the step-down of a rule sale is the same sale that day, and needs a rule again the next day', () => inTemp(async root => {
  for (const [name, wait, ok] of [['same day', 12 * MINUTE, true], ['next day', DAY, false]]) {
    const dir = join(root, name.replace(' ', '-'));
    const market = spreadMarket();
    const { plan } = await enter(dir, market);
    market.now = CLOSE_CHECK; setMark(market, 0.75);
    const first = await closeTicket(dir, market, plan);
    await approve(dir, market, first);
    await cancelUnfilled(dir, market, first, 'c1');
    // The price is back over the -60% line, and the stop review has already held this trade once.
    await writeJsonAtomic(join(stopReviewDir(dir, plan.id), 'decision.json'), { decision: 'HOLD', decidedAt: '2026-12-01T19:55:00Z' });
    market.now += wait; setMark(market, 0.9);
    assert.equal((await checkAll(dir, market)).positions[0].action, 'HOLD', name);
    const stepDown = await closeTicket(dir, market, plan, true);
    assert.equal(stepDown.limit, 0.7, 'the natural bid');
    if (ok) assert.deepEqual((await approve(dir, market, stepDown)).approved.map(item => item.limit), [0.7]);
    else await assert.rejects(approve(dir, market, stepDown), /No selling rule asks for this sale/);
  }
}));

test('a sale Mathew approved himself does not let its step-down go in on its own', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  market.now = CLOSE_CHECK; setMark(market, 2.4);
  const first = await closeTicket(dir, market, plan);
  await approveTickets({ dir, action: 'close', names: ['XYZ'], now: market.now });
  await cancelUnfilled(dir, market, first, 'c1');
  market.now += 12 * MINUTE;
  await assert.rejects(approve(dir, market, await closeTicket(dir, market, plan, true)), /No selling rule asks for this sale/);
}));
