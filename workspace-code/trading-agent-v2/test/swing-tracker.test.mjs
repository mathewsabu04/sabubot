import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { planOption, screenOptions } from '../src/swing/plans.mjs';
import { approvePaper, previewPaper, submitPaper } from '../src/swing/paper.mjs';
import { buildJournal, exitCheck, stopReviewDir } from '../src/swing/review.mjs';
import {
  decideStopReview, impliedVol, optionValue, recoveryCheck, stopReviewQuestions, stopReviewRequest
} from '../src/swing/tracker.mjs';
import { writeJsonAtomic } from '../src/storage/json-files.mjs';

const start = Date.parse('2026-11-30T17:30:00Z');
const contract = 'XYZ270219C00100000';

function fixture() {
  const market = { now: start, spot: 100, bid: 2.94, ask: 3.0 };
  const option = () => ({
    symbol: contract, underlying: 'XYZ', root_symbol: 'XYZ', expiration_date: '2027-02-19',
    contract_size: 100, option_type: 'call', strike: 100, open_interest: 385, volume: 3,
    bid: market.bid, ask: market.ask, bid_date: market.now - 60_000, ask_date: market.now - 60_000
  });
  const orders = [];
  const positions = [];
  const broker = {
    quotes: async input => [option(), { symbol: 'XYZ', last: market.spot, trade_date: market.now - 60_000 }]
      .filter(item => input.split(',').includes(item.symbol)),
    history: async () => [], expirations: async () => ['2027-02-19'], chain: async () => [option()],
    clock: async () => ({ state: 'open' }), positions: async () => positions, orders: async () => orders,
    optionBuyingPower: async () => 1000, order: async id => orders.find(item => item.id === id),
    place: async (ticket, preview) => {
      if (preview) return { result: true, fees: 0, commission: 0 };
      if (ticket.side === 'buy_to_open') positions.push({ symbol: contract, quantity: 1 });
      else positions.length = 0;
      const order = { id: orders.length + 1, tag: ticket.id, status: 'filled', exec_quantity: 1, avg_fill_price: ticket.limit };
      orders.push(order);
      return order;
    }
  };
  return { market, broker };
}

// Opens one call at $2.97 (the midpoint of 2.94 and 3.00 is the entry fill), exit date 2027-01-15, invalidation $90.
async function enter(dir, { market, broker }) {
  const summary = { ticker: 'XYZ', keyEvidence: [], signals: { bullish: [{ strength: 4, confirmed: true }] } };
  const screen = await screenOptions({ broker, report: { run_id: 'analysis-1', source: { run_id: 'research-1' } },
    summary, type: 'call', now: market.now });
  const plan = planOption(screen, { contract, exitDate: '2027-01-15', invalidation: 90,
    earningsDate: 'none', earningsUrl: 'https://example.com/investors' }, market.now);
  await writeJsonAtomic(join(dir, `proposal-${plan.id}.json`), plan);
  const trade = async side => {
    const ticket = await previewPaper({ dir, broker, plan, side, maxDebit: 600, now: market.now });
    await approvePaper({ dir, ticket, now: market.now });
    return submitPaper({ dir, broker, ticket, plan, maxDebit: 600, clock: () => market.now });
  };
  await trade('buy_to_open');
  return { plan, trade };
}

const check = async (dir, broker, market) => (await exitCheck({ dir, broker, now: market.now })).positions[0];

function jevFiles(plan, now, { probabilities = { BUY: 0.72, SELL: 0.05, NO_ACTION: 0.23 }, badNews = 0.1 } = {}) {
  const request = stopReviewRequest({ plan, model: 'jev-1.14.0', enteredAt: '2026-11-30T17:30:00Z', now });
  request.state.approvedPosts = [{ source: 'XYZ IR', publishedAt: '2026-12-10T12:00:00Z', url: 'https://example.com/a', text: 'XYZ wins order' }];
  const response = { answers: {
    label: { type: 'choice', choice: 'BUY', confidence: 0.5, probabilities },
    newBadNews: { type: 'noul', noul: badNews }
  } };
  return { request, response };
}

const goodChart = now => ({ asOf: new Date(now).toISOString(), swingLean: 'bullish', keyLevel: 95, keyLevelHolds: true });

test('option math: model value, implied volatility round trip, and recovery depends on time left', () => {
  const value = optionValue({ type: 'call', spot: 100, strike: 100, years: 1, vol: 0.2, rate: 0.04 });
  assert.ok(Math.abs(value - 9.925) < 0.01, `call value ${value}`);
  const put = optionValue({ type: 'put', spot: 100, strike: 100, years: 1, vol: 0.2, rate: 0.04 });
  assert.ok(Math.abs(value - put - (100 - 100 * Math.exp(-0.04))) < 0.01, 'put-call parity');
  const vol = impliedVol({ type: 'call', spot: 100, strike: 100, years: 1, price: value });
  assert.ok(Math.abs(vol - 0.2) < 0.001);

  const plan = { type: 'call', strike: 100, expiration: '2027-02-19', exitDate: '2027-01-15' };
  const lotsOfTime = recoveryCheck({ plan, entry: 5, spot: 97, mid: 3, today: '2026-12-01' });
  assert.equal(lotsOfTime.passes, true, lotsOfTime.reason);
  assert.ok(lotsOfTime.requiredMovePct > 0 && lotsOfTime.requiredMovePct < lotsOfTime.expectedMovePct);
  const twoDaysLeft = recoveryCheck({ plan, entry: 5, spot: 97, mid: 3, today: '2027-01-13' });
  assert.equal(twoDaysLeft.passes, false, twoDaysLeft.reason);
  assert.equal(recoveryCheck({ plan, entry: 5, spot: 97, mid: 3, today: '2027-01-15' }).passes, false);
});

test('tracker: +50% closes as take profit, -60% closes at the hard floor, -40% asks for one stop review', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-tracker-'));
  try {
    const setup = fixture();
    const { market, broker } = setup;
    await enter(dir, setup);
    broker.place = async () => assert.fail('the tracker must never place orders');

    let position = await check(dir, broker, market);
    assert.deepEqual([position.action, position.entry, position.bid, position.pnlPct], ['HOLD', 2.97, 2.94, -1]);

    market.bid = 4.5; market.ask = 4.6;
    position = await check(dir, broker, market);
    assert.deepEqual([position.action, position.reasons, position.pnlPct], ['CLOSE', ['TAKE_PROFIT'], 51.5]);

    market.bid = 1.18; market.ask = 1.28;
    position = await check(dir, broker, market);
    assert.deepEqual([position.action, position.reasons], ['CLOSE', ['HARD_FLOOR']]);

    market.spot = 97; market.bid = 1.77; market.ask = 1.83;
    position = await check(dir, broker, market);
    assert.deepEqual([position.action, position.reasons, position.pnlPct], ['STOP_REVIEW', ['STOP_LOSS'], -40.4]);
    assert.equal(typeof position.recovery.passes, 'boolean');

    market.spot = 89;
    position = await check(dir, broker, market);
    assert.equal(position.action, 'CLOSE', 'a broken invalidation price sells without a review');
    assert.deepEqual(position.reasons, ['THESIS_INVALIDATED', 'STOP_LOSS']);

    market.spot = 100; market.bid = 2; market.ask = 2.1;
    market.now += 31 * 60_000;
    const stale = (await exitCheck({ dir, broker, now: market.now + 31 * 60_000 })).positions[0];
    assert.equal(stale.pnlPct, null);
    assert.match(stale.quoteNote, /option quote unavailable; stop and take profit not checked/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stop review holds only when recovery, Jev, news, and chart all pass, then only the floor can sell', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-stop-review-'));
  try {
    const setup = fixture();
    const { market, broker } = setup;
    const { plan, trade } = await enter(dir, setup);
    market.spot = 97; market.bid = 1.77; market.ask = 1.83;
    const position = await check(dir, broker, market);
    assert.equal(position.action, 'STOP_REVIEW');
    const recovery = { passes: true, reason: 'test' };
    const decide = (overrides = {}) => decideStopReview({ plan, position, recovery, now: market.now,
      chart: goodChart(market.now), ...jevFiles(plan, market.now), ...overrides });

    assert.equal(decide().decision, 'HOLD');
    assert.equal(decide({ recovery: { passes: false, reason: 'too far' } }).decision, 'SELL');
    assert.equal(decide(jevFiles(plan, market.now, { probabilities: { BUY: 0.55, SELL: 0.1, NO_ACTION: 0.35 } })).decision, 'SELL',
      'a BUY under the 0.6 gate is a close call, so it sells');
    assert.equal(decide(jevFiles(plan, market.now, { badNews: 0.5 })).decision, 'SELL', 'unsettled bad news sells');
    assert.equal(decide({ chart: { ...goodChart(market.now), swingLean: 'neutral' } }).decision, 'SELL');
    assert.equal(decide({ chart: { ...goodChart(market.now), keyLevelHolds: false } }).decision, 'SELL');
    assert.equal(decide({ chart: null }).decision, 'SELL');
    assert.equal(decide({ response: null }).decision, 'SELL');
    const reworded = jevFiles(plan, market.now);
    reworded.request.questions.newBadNews.instructions = 'Is the news fine?';
    assert.match(decide(reworded).checks.jev.reason, /differ/);
    assert.equal(decide(reworded).decision, 'SELL');
    const stale = jevFiles(plan, market.now - 2 * 86_400_000);
    assert.equal(decide(stale).decision, 'SELL');
    assert.equal(decide({ chart: { ...goodChart(market.now - 2 * 86_400_000) } }).decision, 'SELL');

    const hold = decide();
    await writeJsonAtomic(join(stopReviewDir(dir, plan.id), 'decision.json'), hold);
    market.bid = 1.56; market.ask = 1.62;
    let after = await check(dir, broker, market);
    assert.deepEqual([after.action, after.reasons], ['HOLD', []], 'after one hold the 40% stop no longer applies');
    assert.match(after.quoteNote, /held once/);
    market.bid = 1.14; market.ask = 1.2;
    after = await check(dir, broker, market);
    assert.deepEqual([after.action, after.reasons], ['CLOSE', ['HARD_FLOOR']]);

    market.bid = 3.6; market.ask = 3.7;
    await trade('sell_to_close');
    const journal = await buildJournal({ dir, broker, now: market.now });
    const entry = journal.entries.find(item => item.kind === 'proposal');
    assert.deepEqual([entry.stopReview.decision, entry.stopReview.pnlPctAtReview, entry.stopReview.finalPct, entry.stopReview.holdHelped],
      ['HOLD', -40.4, 21.21, true]);
    assert.deepEqual(journal.summary.stopReviews, { holds: 1, sells: 0, holdHelped: { agreed: 1, of: 1, pct: 100 } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a SELL review closes the trade even if the price bounces back above the stop', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-stop-sell-'));
  try {
    const setup = fixture();
    const { market, broker } = setup;
    const { plan } = await enter(dir, setup);
    market.spot = 97; market.bid = 1.77; market.ask = 1.83;
    const position = await check(dir, broker, market);
    const sell = decideStopReview({ plan, position, recovery: { passes: false, reason: 'too far' }, now: market.now,
      chart: goodChart(market.now), ...jevFiles(plan, market.now) });
    assert.equal(sell.decision, 'SELL');
    await writeJsonAtomic(join(stopReviewDir(dir, plan.id), 'decision.json'), sell);
    assert.deepEqual([(await check(dir, broker, market)).action, (await check(dir, broker, market)).reasons], ['CLOSE', ['STOP_LOSS']]);
    market.bid = 2.1; market.ask = 2.2;
    const bounced = await check(dir, broker, market);
    assert.deepEqual([bounced.action, bounced.reasons], ['CLOSE', ['STOP_REVIEW_SELL']]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stop review questions are fixed per direction and the request refuses an unpinned model', () => {
  assert.match(stopReviewQuestions('call').newBadNews.instructions, /hurt/);
  assert.match(stopReviewQuestions('put').newBadNews.instructions, /help/);
  assert.equal(stopReviewQuestions('put').label.type, 'choice');
  assert.throws(() => stopReviewRequest({ plan: { ticker: 'XYZ', type: 'call' }, model: 'jev-latest', enteredAt: 'x', now: start }), /pinned/);
  assert.throws(() => stopReviewRequest({ plan: { ticker: 'XYZ', type: 'call' }, model: undefined, enteredAt: 'x', now: start }), /pinned/);
});
