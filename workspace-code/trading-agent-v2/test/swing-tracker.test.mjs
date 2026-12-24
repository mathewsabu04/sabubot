import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildJournal, exitCheck, stopReviewDir } from '../src/swing/review.mjs';
import {
  decideStopReview, impliedVol, optionValue, recoveryCheck, reviewQuestions, reviewRequest
} from '../src/swing/tracker.mjs';
import { writeJsonAtomic } from '../src/storage/json-files.mjs';
import { START, enter, fill, marketBroker, setMark, spreadMarket } from './helpers/spread-market.mjs';

const check = async (dir, market, now = market.now) => (await exitCheck({ dir, broker: marketBroker(market), now })).positions[0];

function jevFiles(plan, now, { probabilities = { BUY: 0.72, SELL: 0.05, NO_ACTION: 0.23 }, badNews = 0.1 } = {}) {
  const request = reviewRequest({ plan, model: 'jev-1.14.0', enteredAt: '2026-11-30T17:30:00Z', now });
  request.state.approvedPosts = [{ source: 'XYZ IR', publishedAt: '2026-12-10T12:00:00Z', url: 'https://example.com/a', text: 'XYZ wins order' }];
  const response = { answers: {
    label: { type: 'choice', choice: 'BUY', confidence: 0.5, probabilities },
    newBadNews: { type: 'noul', noul: badNews }
  } };
  return { request, response };
}

// A code-built chart read (numbers checked against Robinhood before the review): support 95 under a 100 close.
const goodChart = now => ({ asOf: new Date(now).toISOString(), capturedAt: new Date(now).toISOString(), lean: 'bullish',
  price: 99, priorClose: 100, support: [95, 90], resistance: [110] });

test('spread math: model value, implied volatility round trip, and recovery depends on time left', () => {
  const value = optionValue({ type: 'call', spot: 100, strike: 100, years: 1, vol: 0.2, rate: 0.04 });
  assert.ok(Math.abs(value - 9.925) < 0.01, `call value ${value}`);
  const put = optionValue({ type: 'put', spot: 100, strike: 100, years: 1, vol: 0.2, rate: 0.04 });
  assert.ok(Math.abs(value - put - (100 - 100 * Math.exp(-0.04))) < 0.01, 'put-call parity');
  const vol = impliedVol({ type: 'call', spot: 100, strike: 100, years: 1, price: value });
  assert.ok(Math.abs(vol - 0.2) < 0.001);

  // A 100/105 bull call spread bought at $2.00, now marked at $1.40 with the stock at $97.
  const plan = { type: 'call', legs: { long: { strike: 100 }, short: { strike: 105 } }, expiration: '2027-02-19', exitDate: '2027-01-15' };
  const mids = { long: 3.6, short: 2.2 };
  const lotsOfTime = recoveryCheck({ plan, entry: 2, spot: 97, mids, today: '2026-12-01' });
  assert.equal(lotsOfTime.passes, true, lotsOfTime.reason);
  assert.equal(lotsOfTime.mark, 1.4);
  assert.ok(lotsOfTime.breakEvenStockPrice > 100 && lotsOfTime.breakEvenStockPrice < 105, 'the spread is worth $2 between its strikes');
  assert.ok(lotsOfTime.requiredMovePct > 0 && lotsOfTime.requiredMovePct < lotsOfTime.expectedMovePct);
  const twoDaysLeft = recoveryCheck({ plan, entry: 2, spot: 97, mids, today: '2027-01-13' });
  assert.equal(twoDaysLeft.passes, false, twoDaysLeft.reason);
  assert.equal(recoveryCheck({ plan, entry: 2, spot: 97, mids, today: '2027-01-15' }).passes, false);

  const bear = { ...plan, type: 'put', legs: { long: { strike: 100 }, short: { strike: 95 } } };
  const putCheck = recoveryCheck({ plan: bear, entry: 2, spot: 103, mids, today: '2026-12-01' });
  assert.ok(putCheck.requiredMovePct < 0, 'a bear put spread needs the stock to fall');
});

test('tracker: +50% on the mark takes profit, -60% at the hard floor, -40% asks for one stop review', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-tracker-'));
  try {
    const market = spreadMarket();
    await enter(dir, market);

    let position = await check(dir, market);
    assert.deepEqual([position.action, position.entry, position.mark, position.bid, position.pnlPct], ['HOLD', 2, 2, 1.8, 0]);
    assert.deepEqual(position.legsHeld, { long: 1, short: -1 });
    assert.equal(position.strategy, 'bull_call_spread');

    setMark(market, 3);
    position = await check(dir, market);
    assert.deepEqual([position.action, position.reasons, position.pnlPct], ['TAKE_PROFIT_REVIEW', ['TAKE_PROFIT'], 50]);
    const daysLater = days => check(dir, market, market.now += days * 86_400_000);
    assert.equal((await daysLater(21)).action, 'TAKE_PROFIT_REVIEW', '7 days to the exit date is still a lot of time');
    assert.equal((await daysLater(1)).action, 'CLOSE', '6 days left: just take profit');
    market.now = START;

    setMark(market, 0.8);
    position = await check(dir, market);
    assert.deepEqual([position.action, position.reasons], ['CLOSE', ['HARD_FLOOR']]);

    market.spot = 97; setMark(market, 1.19);
    position = await check(dir, market);
    assert.deepEqual([position.action, position.reasons, position.pnlPct], ['STOP_REVIEW', ['STOP_LOSS'], -40.5]);
    assert.equal(typeof position.recovery.passes, 'boolean');

    market.spot = 89;
    market.now += 2 * 86_400_000; // Wednesday Dec 2, the third day held
    market.history.XYZ = [{ date: '2026-11-30', close: 101 }, { date: '2026-12-01', close: 89.5 }];
    position = await check(dir, market);
    assert.equal(position.action, 'STOP_REVIEW', 'under three closes past the line, the stop still gets its review');
    assert.equal(position.invalidationLine.closesPast, 2);

    market.history.XYZ[0].close = 88;
    position = await check(dir, market);
    assert.equal(position.action, 'CLOSE', 'three closes past the invalidation line sell without a review');
    assert.deepEqual(position.reasons, ['THESIS_INVALIDATED', 'STOP_LOSS']);
    assert.equal(position.next, `npm run swing -- ticket ${position.proposalId} close --snapshot <file>`);

    market.spot = 100; setMark(market, 2); market.history = {};
    const stale = await check(dir, market, market.now + 31 * 60_000);
    assert.equal(stale.pnlPct, null);
    assert.match(stale.quoteNote, /Fresh quotes for both legs unavailable; stop and take profit not checked/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a spread missing one leg is flagged for Mathew, never closed one leg at a time', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-leg-missing-'));
  try {
    const market = spreadMarket();
    await enter(dir, market);
    const short = market.positions.pop();
    setMark(market, 0.5);
    let position = await check(dir, market);
    assert.equal(position.action, 'LEG_MISSING', 'a missing leg outranks the hard floor');
    assert.deepEqual(position.legsHeld, { long: 1, short: 0 });
    assert.match(position.next, /Tell Mathew now. Never close the other leg on your own/);

    market.positions.length = 0;
    position = await check(dir, market);
    assert.equal(position.action, 'RECONCILE');
    market.positions.push({ contract: market.long, quantity: 1 }, short);
    assert.equal((await check(dir, market)).action, 'CLOSE');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stop review holds only when recovery, Jev, news, and chart all pass, then only the floor can sell', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-stop-review-'));
  try {
    const market = spreadMarket();
    const { plan } = await enter(dir, market);
    market.spot = 97; setMark(market, 1.19);
    const position = await check(dir, market);
    assert.equal(position.action, 'STOP_REVIEW');
    const recovery = { passes: true, reason: 'test' };
    const decide = (overrides = {}) => decideStopReview({ plan, position, recovery, now: market.now,
      chart: goodChart(market.now), ...jevFiles(plan, market.now), ...overrides });

    assert.equal(decide().decision, 'HOLD');
    assert.deepEqual(decide().contracts, { long: market.long, short: market.short });
    assert.equal(decide({ recovery: { passes: false, reason: 'too far' } }).decision, 'SELL');
    assert.equal(decide(jevFiles(plan, market.now, { probabilities: { BUY: 0.55, SELL: 0.1, NO_ACTION: 0.35 } })).decision, 'SELL',
      'a BUY under the 0.6 gate is a close call, so it sells');
    assert.equal(decide(jevFiles(plan, market.now, { badNews: 0.5 })).decision, 'SELL', 'unsettled bad news sells');
    assert.deepEqual(['swingLean', 'keyLevel', 'keyLevelHolds'].map(key => decide().checks.chart[key]), ['bullish', 95, true]);
    assert.equal(decide({ chart: { ...goodChart(market.now), lean: 'neutral' } }).decision, 'SELL');
    // The key level is checked against today's fresh stock price, not the price when the chart was made.
    assert.equal(position.spot, 97);
    const dropped = decide({ position: { ...position, spot: 94 } });
    assert.deepEqual([dropped.decision, dropped.checks.chart.price], ['SELL', 94], 'chart made at 99, stock now 94: support 95 broken');
    assert.match(dropped.checks.chart.reason, /today's price 94 is more than 0.5% through the key support level 95/);
    assert.equal(decide({ position: { ...position, spot: 94.6 } }).decision, 'HOLD', 'within 0.5% of support still holds');
    assert.equal(decide({ chart: { ...goodChart(market.now), price: 94 } }).decision, 'HOLD', "the chart's own price doesn't decide");
    const noSpot = decide({ position: { ...position, spot: null } });
    assert.deepEqual([noSpot.decision, noSpot.checks.chart.keyLevelHolds], ['SELL', false]);
    assert.match(noSpot.checks.chart.reason, /no fresh stock price/);
    assert.equal(decide({ chart: { ...goodChart(market.now), support: [] } }).decision, 'SELL', 'no support line to hold');
    const rejected = decide({ chart: { rejected: 'numbers differ' } });
    assert.deepEqual([rejected.decision, rejected.checks.chart.reason], ['SELL', "Chart read failed its check against Robinhood's data: numbers differ"]);
    assert.equal(decide({ chart: null }).decision, 'SELL');
    assert.equal(decide({ response: null }).decision, 'SELL');
    const reworded = jevFiles(plan, market.now);
    reworded.request.questions.newBadNews.instructions = 'Is the news fine?';
    assert.match(decide(reworded).checks.jev.reason, /differ/);
    assert.equal(decide(reworded).decision, 'SELL');
    const stale = jevFiles(plan, market.now - 2 * 86_400_000);
    assert.equal(decide(stale).decision, 'SELL');
    assert.equal(decide({ chart: { ...goodChart(market.now - 2 * 86_400_000) } }).decision, 'SELL');
    // Age is when the chart was made: a Monday-morning read of Friday's close (asOf 3 days back) is fresh.
    assert.equal(decide({ chart: { ...goodChart(market.now), asOf: new Date(market.now - 3 * 86_400_000).toISOString() } }).decision, 'HOLD');
    assert.match(decide({ chart: { ...goodChart(market.now), capturedAt: undefined } }).checks.chart.reason, /made more than a day ago/);

    const hold = decide();
    await writeJsonAtomic(join(stopReviewDir(dir, plan.id), 'decision.json'), hold);
    setMark(market, 1.04);
    let after = await check(dir, market);
    assert.deepEqual([after.action, after.reasons], ['HOLD', []], 'after one hold the 40% stop no longer applies');
    assert.match(after.quoteNote, /held once/);
    setMark(market, 0.78);
    after = await check(dir, market);
    assert.deepEqual([after.action, after.reasons], ['CLOSE', ['HARD_FLOOR']]);

    // It recovers and closes at its midpoint of $2.62: +31%.
    setMark(market, 2.62);
    await fill(dir, market, plan, 'sell_to_close');
    const journal = await buildJournal({ dir, broker: marketBroker(market), now: market.now });
    const entry = journal.entries.find(item => item.kind === 'proposal');
    assert.deepEqual([entry.stopReview.decision, entry.stopReview.pnlPctAtReview, entry.stopReview.finalPct, entry.stopReview.holdHelped],
      ['HOLD', -40.5, 31, true]);
    assert.deepEqual(journal.summary.stopReviews, { holds: 1, sells: 0, holdHelped: { agreed: 1, of: 1, pct: 100 } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a SELL review closes the trade even if the price bounces back above the stop', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-stop-sell-'));
  try {
    const market = spreadMarket();
    const { plan } = await enter(dir, market);
    market.spot = 97; setMark(market, 1.19);
    const position = await check(dir, market);
    const sell = decideStopReview({ plan, position, recovery: { passes: false, reason: 'too far' }, now: market.now,
      chart: goodChart(market.now), ...jevFiles(plan, market.now) });
    assert.equal(sell.decision, 'SELL');
    await writeJsonAtomic(join(stopReviewDir(dir, plan.id), 'decision.json'), sell);
    const stopped = await check(dir, market);
    assert.deepEqual([stopped.action, stopped.reasons], ['CLOSE', ['STOP_LOSS']]);
    setMark(market, 2.1);
    const bounced = await check(dir, market);
    assert.deepEqual([bounced.action, bounced.reasons], ['CLOSE', ['STOP_REVIEW_SELL']]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stop review questions are fixed per direction and the request refuses an unpinned model', () => {
  assert.match(reviewQuestions('call').newBadNews.instructions, /hurt/);
  assert.match(reviewQuestions('put').newBadNews.instructions, /help/);
  assert.equal(reviewQuestions('put').label.type, 'choice');
  assert.throws(() => reviewRequest({ plan: { ticker: 'XYZ', type: 'call' }, model: 'jev-latest', enteredAt: 'x', now: START }), /pinned/);
  assert.throws(() => reviewRequest({ plan: { ticker: 'XYZ', type: 'call' }, model: undefined, enteredAt: 'x', now: START }), /pinned/);
});
