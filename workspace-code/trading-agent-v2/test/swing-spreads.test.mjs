import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CLOSE_MAX_GAP, ENTRY_MAX_GAP, MAX_DEBIT_PER_TRADE, NO_CONTRACTS, NO_SPREAD_UNDER_CAP, midLimit, planSpread, repriceSpread,
  screenSpreads, spreadCost, spreadQuote
} from '../src/swing/plans.mjs';
import { buildTicket, orderStatus, recordRobinhoodOrder } from '../src/swing/tickets.mjs';
import { exitCheck } from '../src/swing/review.mjs';
import { createSnapshotBroker } from '../src/swing/snapshot.mjs';
import { writeJsonAtomic } from '../src/storage/json-files.mjs';
import {
  CLEAR, EXP, contractFor, enter, fill, marketBroker, propose, report, setMark, snapshotOf, spreadMarket, summary
} from './helpers/spread-market.mjs';

const tmp = async name => mkdtemp(join(tmpdir(), name));
const screen = market => screenSpreads({ broker: marketBroker(market), report, summary, type: market.type, now: market.now });
const ticket = (dir, market, plan, side, extra = {}) =>
  buildTicket({ dir, broker: marketBroker(market), plan, side, maxDebit: 300, now: market.now,
    ...(side === 'buy_to_open' ? { earnings: CLEAR } : {}), ...extra });
const planArgs = market => ({ long: market.long, short: market.short, exitDate: '2026-12-28',
  invalidation: market.type === 'call' ? 90 : 110, earnings: CLEAR });

test('spread math: the $300 cap, net prices from both legs, and the midpoint limit', () => {
  assert.equal(MAX_DEBIT_PER_TRADE, 300);
  assert.deepEqual([spreadCost(3), spreadCost(3.01), spreadCost(2.2)], [300, 301, 220]);
  assert.deepEqual(spreadQuote({ bid: 4.9, ask: 5.1 }, { bid: 2.9, ask: 3.1 }), { bid: 1.8, ask: 2.2, mid: 2 });
  assert.deepEqual([ENTRY_MAX_GAP, CLOSE_MAX_GAP], [0.10, 0.20]);
  assert.equal(midLimit(12.5, 12.8), 12.65);
  assert.equal(midLimit(1.95, 2.04), 2);
  assert.equal(midLimit(1.8, 2.21), 2.01, 'rounds up to the cent');
  assert.equal(midLimit(2.45, 2.45), 2.45);
});

test('a BUY screens bull call spreads and a SELL screens bear put spreads, long leg nearest the money', async () => {
  for (const type of ['call', 'put']) {
    const market = spreadMarket({ type });
    const result = await screen(market);
    assert.equal(result.status, 'CANDIDATES');
    assert.equal(result.strategy, type === 'call' ? 'bull_call_spread' : 'bear_put_spread');
    const [best] = result.candidates;
    assert.deepEqual([best.long.contract, best.short.contract], [market.long, market.short]);
    assert.deepEqual([best.bid, best.ask, best.mid, best.plannedLimit, best.maxLimit], [1.8, 2.2, 2, 2, 2.2]);
    assert.deepEqual([best.width, best.cost, best.maxCost, best.maxValue, best.maxGain], [5, 200, 220, 500, 300]);
    assert.equal(best.breakeven, type === 'call' ? 102 : 98);
    assert.equal(best.long.instrumentId, 'inst-100');
    // The long 100 with the far strike costs up to $350, over the cap.
    const far = contractFor(type, type === 'call' ? 110 : 90);
    assert.ok(!result.candidates.some(item => item.long.contract === market.long && item.short.contract === far));
    assert.equal(result.feed, `Robinhood, quote as of ${new Date(market.now - 60_000).toISOString()}`);
  }
});

test('the screen keeps only spreads whose top value is at least double the most they could cost', async () => {
  const market = spreadMarket();
  // 100/105 now costs up to $2.70 for a $5.00 top value: under the cap, but the reward is too small.
  market.quotes[105] = { bid: 2.4, ask: 2.6 };
  const result = await screen(market);
  assert.ok(!result.candidates.some(item => item.long.contract === market.long && item.short.contract === market.short));

  const pricey = spreadMarket();
  pricey.quotes = { 100: { bid: 9.9, ask: 10.1 }, 105: { bid: 6.9, ask: 7.1 }, 110: { bid: 4.5, ask: 4.7 } };
  const pass = await screen(pricey);
  assert.deepEqual([pass.status, pass.reason], ['PASS', NO_SPREAD_UNDER_CAP]);
  assert.equal(pass.candidates, undefined);
});

test('each leg needs a fresh quote, a bid-ask gap of 10% or less, and open interest or volume', async () => {
  const stale = spreadMarket();
  for (const quote of Object.values(stale.quotes)) quote.asOf = new Date(stale.now - 2 * 3_600_000).toISOString();
  await assert.rejects(screen(stale), /BLOCKED: Robinhood option quotes for XYZ are missing or stale/);

  const noChain = spreadMarket();
  noChain.quotes = {};
  await assert.rejects(screen(noChain), /BLOCKED: Robinhood option chain for XYZ is missing/);

  const wide = spreadMarket();
  wide.quotes[105] = { bid: 2.7, ask: 3.3 };
  assert.ok(!((await screen(wide)).candidates ?? []).some(item => item.short.contract === wide.short), 'a 20% gap drops the leg');

  const thin = spreadMarket();
  thin.quotes[105] = { bid: 2.9, ask: 3.1, openInterest: 5, volume: 1 };
  assert.ok(!((await screen(thin)).candidates ?? []).some(item => item.short.contract === thin.short), 'a thin leg is dropped');
});

test('the screen keeps only expirations 21 to 38 days out', async () => {
  const market = spreadMarket();
  const screenWith = expirations => {
    const snapshot = snapshotOf(market);
    snapshot.options = expirations.flatMap(expiration => snapshot.options.map(option => ({ ...option, expiration })));
    return screenSpreads({ broker: createSnapshotBroker(snapshot, market.now), report, summary, type: 'call', now: market.now });
  };
  // From 2026-11-30: 20, 21, 38, and 39 days out.
  const kept = await screenWith(['2026-12-20', '2026-12-21', '2027-01-07', '2027-01-08']);
  assert.equal(kept.status, 'CANDIDATES');
  assert.deepEqual([...new Set(kept.candidates.map(item => item.expiration))].sort(), ['2026-12-21', '2027-01-07']);
  const none = await screenWith(['2026-12-20', '2027-01-08']);
  assert.deepEqual([none.status, none.reason], ['PASS', NO_CONTRACTS]);
});

test('the exit date must leave at least 7 days before expiration, even under the 28-day limit', async () => {
  const market = spreadMarket();
  const snapshot = snapshotOf(market);
  // 24 days out from 2026-11-30, so the exit check would sell it at 7 days left, on 2026-12-17.
  snapshot.options = snapshot.options.map(option => ({ ...option, expiration: '2026-12-24' }));
  const saved = await screenSpreads({ broker: createSnapshotBroker(snapshot, market.now), report, summary, type: 'call', now: market.now });
  const [{ long, short }] = saved.candidates;
  const args = { ...planArgs(market), long: long.contract, short: short.contract };
  assert.equal(planSpread(saved, { ...args, exitDate: '2026-12-17' }, market.now).exitDate, '2026-12-17');
  assert.throws(() => planSpread(saved, { ...args, exitDate: '2026-12-18' }, market.now),
    /by 2026-12-17: .*at least 7 days before the 2026-12-24 expiration/);
});

test('propose re-prices both legs from a fresh snapshot and saves the spread with its loss, gain, and breakeven', async () => {
  const market = spreadMarket();
  const saved = await screen(market);
  market.quotes[100] = { bid: 4.8, ask: 5 };
  const priced = await repriceSpread({ broker: marketBroker(market), screen: saved, long: market.long, short: market.short, now: market.now });
  const plan = planSpread(priced, planArgs(market), market.now);
  assert.deepEqual([plan.strategy, plan.type, plan.expiration, plan.width], ['bull_call_spread', 'call', EXP, 5]);
  assert.deepEqual([plan.legs.long.contract, plan.legs.long.bid, plan.legs.short.contract, plan.legs.short.ask],
    [market.long, 4.8, market.short, 3.1]);
  assert.deepEqual([plan.bid, plan.ask, plan.plannedLimit, plan.maxLimit], [1.7, 2.1, 1.9, 2.1]);
  assert.deepEqual([plan.maxLossBeforeFees, plan.maxValue, plan.maxGainBeforeFees, plan.breakeven], [190, 500, 310, 101.9]);
  assert.equal(plan.feed, `Robinhood, quote as of ${plan.asOf}`);

  await assert.rejects(repriceSpread({ broker: marketBroker(market), screen: saved, long: market.short, short: market.long, now: market.now }),
    /Select a spread from the saved screen/);
  await assert.rejects(repriceSpread({ broker: { venue: 'other' }, screen: saved, long: market.long, short: market.short, now: market.now }),
    /BLOCKED: Robinhood quote data is required/);
  market.quotes[100] = { bid: 5.9, ask: 6.1 };
  await assert.rejects(repriceSpread({ broker: marketBroker(market), screen: saved, long: market.long, short: market.short, now: market.now }),
    /PASS: The spread costs up to \$320, over the \$300 per-trade cap/);

  // Earnings: the exit date must be inside the window code looked up, and no window means no trade.
  const window = extra => ({ ...planArgs(market), earnings: { ...CLEAR, line: 'XYZ line.', ...extra } });
  assert.equal(planSpread(saved, window({ latestExit: '2026-12-28' }), market.now).earnings.latestExit, '2026-12-28');
  assert.throws(() => planSpread(saved, window({ latestExit: '2026-12-27' }), market.now), /^Error: PASS: XYZ line\. The exit date 2026-12-28 is too late/);
  assert.throws(() => planSpread(saved, { ...window({ latestExit: '2026-12-13' }), exitDate: '2026-12-10' }, market.now), /PASS: .*14-day shortest hold/);
  assert.throws(() => planSpread(saved, window({ latestExit: null }), market.now), /PASS: XYZ line\./);
  assert.throws(() => planSpread(saved, window({ ticker: 'ABC' }), market.now), /PASS: the earnings date for XYZ was not checked/);
  assert.throws(() => planSpread(saved, { ...planArgs(market), earnings: undefined }, market.now), /PASS: the earnings date for XYZ was not checked/);
  assert.throws(() => planSpread(saved, { ...planArgs(market), invalidation: 101 }, market.now), /adverse side/);
  // Trades are held about 2 to 4 weeks: 28 days out is the last exit date allowed.
  assert.equal(planSpread(saved, planArgs(market), market.now).exitDate, '2026-12-28');
  assert.throws(() => planSpread(saved, { ...planArgs(market), exitDate: '2026-12-29' }, market.now), /within 28 calendar days/);
  const noIds = { ...saved, candidates: saved.candidates.map(item => ({ ...item, short: { ...item.short, instrumentId: undefined } })) };
  assert.throws(() => planSpread(noIds, planArgs(market), market.now), /no Robinhood option id/);
});

test('an entry ticket is one two-leg debit order at the midpoint, in Robinhood\'s own field names', async () => {
  for (const type of ['call', 'put']) {
    const dir = await tmp('spread-ticket-');
    try {
      const market = spreadMarket({ type });
      const plan = await propose(dir, market);
      await assert.rejects(ticket(dir, market, plan, 'buy_to_open', { maxDebit: 150 }), /SWING_MAX_DEBIT_USD/);
      const entry = await ticket(dir, market, plan, 'buy_to_open');
      assert.deepEqual(entry.robinhoodOrder, {
        legs: [
          { option_id: 'inst-100', side: 'buy', position_effect: 'open', ratio_quantity: 1 },
          { option_id: type === 'call' ? 'inst-105' : 'inst-95', side: 'sell', position_effect: 'open', ratio_quantity: 1 }
        ],
        direction: 'debit', type: 'limit', quantity: '1', price: '2.00', time_in_force: 'gfd', market_hours: 'regular_hours'
      });
      assert.equal(entry.robinhoodPlace, undefined, 'the fields for placing come only from approve');
      assert.deepEqual([entry.limit, entry.maxLimit, entry.estimatedAmount, entry.strategy], [2, 2.2, 200, plan.strategy]);
      assert.deepEqual(entry.contracts, { long: market.long, short: market.short });
      assert.equal((await orderStatus({ dir, broker: marketBroker(market), ticket: entry })).status, 'NOT_RECORDED');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('entry tickets re-check the market, the thesis, the account, and each leg\'s 10% gap', async () => {
  const dir = await tmp('spread-entry-checks-');
  try {
    const market = spreadMarket();
    const plan = await propose(dir, market);
    market.marketOpen = false;
    await assert.rejects(ticket(dir, market, plan, 'buy_to_open'), /market is closed/);
    market.marketOpen = true;
    market.spot = 89;
    await assert.rejects(ticket(dir, market, plan, 'buy_to_open'), /invalidation price/);
    market.spot = 100;
    market.quotes[100] = { bid: 4.6, ask: 5.35 };
    await assert.rejects(ticket(dir, market, plan, 'buy_to_open'), /long leg .* bid-ask gap over 10%/);
    setMark(market, 2);
    market.positions.push({ contract: contractFor('call', 120), quantity: 1 });
    await assert.rejects(ticket(dir, market, plan, 'buy_to_open'), /already a position in XYZ options/);
    market.positions.length = 0;
    market.orders.push({ id: 'other', legs: [{ contract: contractFor('call', 120) }], status: 'confirmed' });
    await assert.rejects(ticket(dir, market, plan, 'buy_to_open'), /already a working order for XYZ/);
    market.orders.length = 0;
    // The price moved up: today's midpoint is above the proposal's natural ask.
    setMark(market, 2.5);
    await assert.rejects(ticket(dir, market, plan, 'buy_to_open'),
      /\$2\.5 is above the proposal's natural ask of \$2\.2; the price moved up/);
    setMark(market, 1.9);
    assert.equal((await ticket(dir, market, plan, 'buy_to_open')).limit, 1.9, 'a lower price follows today\'s midpoint');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a close sells both legs together at the midpoint, accepts a 20% gap, and needs both legs and a bid', async () => {
  const dir = await tmp('spread-close-');
  try {
    const market = spreadMarket();
    const { plan } = await enter(dir, market);
    market.quotes[100] = { bid: 4.6, ask: 5.35 };
    const close = await ticket(dir, market, plan, 'sell_to_close');
    assert.deepEqual(close.robinhoodOrder.legs, [
      { option_id: 'inst-100', side: 'sell', position_effect: 'close', ratio_quantity: 1 },
      { option_id: 'inst-105', side: 'buy', position_effect: 'close', ratio_quantity: 1 }
    ]);
    // Natural bid 1.50, natural ask 2.45: the midpoint 1.975 rounds down to 1.97.
    assert.deepEqual([close.robinhoodOrder.direction, close.robinhoodOrder.price, close.limit, close.naturalBid],
      ['credit', '1.97', 1.97, 1.5]);

    const short = market.positions.pop();
    await assert.rejects(ticket(dir, market, plan, 'sell_to_close'), /Both legs of the spread must be held.*Never close one leg alone/);
    market.positions.push(short);
    market.quotes[100] = { bid: 3.05, ask: 3.3 };
    await assert.rejects(ticket(dir, market, plan, 'sell_to_close'), /no bid to sell into/);
    market.quotes[100] = { bid: 3, ask: 4 };
    await assert.rejects(ticket(dir, market, plan, 'sell_to_close'), /gap over 20%/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an unfilled entry gets one step-up, halfway to the natural ask, only after it is cancelled', async () => {
  const dir = await tmp('spread-retry-');
  try {
    const market = spreadMarket();
    const plan = await propose(dir, market);
    const first = await ticket(dir, market, plan, 'buy_to_open');
    assert.equal(first.robinhoodOrder.price, '2.00');
    await assert.rejects(ticket(dir, market, plan, 'buy_to_open', { retry: true }), /No recorded entry order/);
    await recordRobinhoodOrder({ dir, ticket: first, orderId: 'o1' });

    market.orders.push({ id: 'o1', legs: [{ contract: market.long }, { contract: market.short }], status: 'confirmed' });
    await assert.rejects(ticket(dir, market, plan, 'buy_to_open', { retry: true }), /o1 is open; cancel it first/);

    market.orders[0].status = 'cancelled';
    const second = await ticket(dir, market, plan, 'buy_to_open', { retry: true });
    assert.deepEqual([second.limit, second.retryOf, second.robinhoodOrder.price], [2.1, first.id, '2.10']);
    assert.notEqual(second.id, first.id, 'the step-up is a new ticket that needs its own approval');
    assert.deepEqual(await recordRobinhoodOrder({ dir, ticket: second, orderId: 'o2' }),
      { ticketId: second.id, orderId: 'o2', recorded: true, replaced: 'o1' });
    const attempt = JSON.parse(await readFile(join(dir, `attempt-${plan.id}-buy_to_open.json`), 'utf8'));
    assert.deepEqual(attempt, { ticketId: second.id, orderId: 'o2', venue: 'robinhood', previous: { ticketId: first.id, orderId: 'o1' } });

    market.orders.push({ id: 'o2', legs: [{ contract: market.long }, { contract: market.short }], status: 'cancelled' });
    await assert.rejects(ticket(dir, market, plan, 'buy_to_open', { retry: true }), /already had its one step-up/);
    await assert.rejects(recordRobinhoodOrder({ dir, ticket: first, orderId: 'o3' }), /already have a recorded order/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an unfilled close steps down once to the natural bid, and a new close can follow an unfilled one', async () => {
  const dir = await tmp('spread-close-retry-');
  try {
    const market = spreadMarket();
    const { plan } = await enter(dir, market);
    const legs = [{ contract: market.long }, { contract: market.short }];
    const close = (retry = false) => ticket(dir, market, plan, 'sell_to_close', { retry });
    const check = async () => (await exitCheck({ dir, broker: marketBroker(market), now: market.now })).positions[0];
    market.now += 22 * 86_400_000; // six days before the exit date, so +50% sells with no review
    setMark(market, 3.1); // natural bid 2.90, natural ask 3.30, take profit at +55%
    assert.equal((await check()).action, 'CLOSE');
    await assert.rejects(close(true), /No recorded close order to step down from/);

    const first = await close();
    assert.deepEqual([first.limit, first.naturalBid, first.retryOf, first.replaces], [3.1, 2.9, undefined, undefined]);
    await recordRobinhoodOrder({ dir, ticket: first, orderId: 'c1' });
    market.orders.push({ id: 'c1', legs, direction: 'credit', status: 'confirmed' });
    assert.equal((await check()).action, 'CLOSE_PENDING');
    await assert.rejects(close(true), /c1 is open; cancel it first/);
    await assert.rejects(close(), /c1 is open; cancel it first/);

    // Cancelled with nothing filled: the one step-down sells at the natural bid.
    market.orders.at(-1).status = 'cancelled';
    const position = await check();
    assert.deepEqual([position.action, position.reasons], ['CLOSE', ['TAKE_PROFIT']]);
    assert.match(position.quoteNote, /last close order c1 ended canceled with nothing filled/);
    const second = await close(true);
    assert.deepEqual([second.limit, second.robinhoodOrder.price, second.retryOf], [2.9, '2.90', first.id]);
    assert.notEqual(second.id, first.id);
    assert.deepEqual(await recordRobinhoodOrder({ dir, ticket: second, orderId: 'c2' }),
      { ticketId: second.id, orderId: 'c2', recorded: true, replaced: 'c1' });

    // The step-down expires unfilled too: no second step-down, but a new close starts at the midpoint.
    market.orders.push({ id: 'c2', legs, direction: 'credit', status: 'expired' });
    await assert.rejects(close(true), /already stepped down to the natural bid/);
    const third = await close();
    assert.deepEqual([third.limit, third.replaces, third.retryOf], [3.1, second.id, undefined]);
    await assert.rejects(recordRobinhoodOrder({ dir, ticket: first, orderId: 'c9' }), /already have a recorded order/);
    await recordRobinhoodOrder({ dir, ticket: third, orderId: 'c3' });
    const attempt = JSON.parse(await readFile(join(dir, `attempt-${plan.id}-sell_to_close.json`), 'utf8'));
    assert.deepEqual(attempt, { ticketId: third.id, orderId: 'c3', venue: 'robinhood',
      previous: { ticketId: second.id, orderId: 'c2', previous: { ticketId: first.id, orderId: 'c1' } } });
    await assert.rejects(recordRobinhoodOrder({ dir, ticket: second, orderId: 'c9' }), /does not follow the recorded close order/);

    market.orders.push({ id: 'c3', legs, direction: 'credit', status: 'filled', filledPrice: 3.1, filledQuantity: 1 });
    market.positions.length = 0;
    await assert.rejects(close(), /already closed/);
    assert.deepEqual((await exitCheck({ dir, broker: marketBroker(market), now: market.now })).positions, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('order status reads the net fill of the two-leg order, and a close needs a filled entry', async () => {
  const dir = await tmp('spread-status-');
  try {
    const market = spreadMarket();
    const plan = await propose(dir, market);
    await assert.rejects(ticket(dir, market, plan, 'sell_to_close'), /A filled entry from this proposal is required/);
    const entry = await fill(dir, market, plan, 'buy_to_open');
    assert.deepEqual(await orderStatus({ dir, broker: marketBroker(market), ticket: entry }),
      { ticketId: entry.id, orderId: 'order-1', status: 'filled', filledQuantity: 1, filledPrice: 2 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a single-option proposal from before spreads gets no ticket', async () => {
  const dir = await tmp('spread-legacy-');
  try {
    const market = spreadMarket();
    const legacy = { id: 'old', ticker: 'XYZ', type: 'call', contract: market.long, strike: 100, expiration: EXP,
      exitDate: '2027-01-15', invalidation: 90, plannedLimit: 5, instrumentId: 'inst-100' };
    await writeJsonAtomic(join(dir, 'proposal-old.json'), legacy);
    await assert.rejects(ticket(dir, market, legacy, 'buy_to_open'), /single option from before spreads/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
