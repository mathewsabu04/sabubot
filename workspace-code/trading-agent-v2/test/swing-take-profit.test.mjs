import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { approveTakeProfit, approveTickets } from '../src/swing/approvals.mjs';
import { buildJournal, exitCheck, takeProfitDir } from '../src/swing/review.mjs';
import { checkSlot } from '../src/swing/robinhood-raw.mjs';
import { buildTicket, recordRobinhoodOrder } from '../src/swing/tickets.mjs';
import { decideTakeProfitReview, reviewRequest } from '../src/swing/tracker.mjs';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { CLEAR, enter, fill, marketBroker, propose, setMark, spreadMarket } from './helpers/spread-market.mjs';

const MINUTE = 60_000;
const DAY = 86_400_000;
const OPEN_CHECK = Date.parse('2026-12-02T14:45:00Z'); // Wednesday, 9:45 AM Eastern
const CLOSE_CHECK = Date.parse('2026-12-02T20:00:00Z'); // 3:00 PM Eastern

async function inTemp(work) {
  const dir = await mkdtemp(join(tmpdir(), 'swing-take-profit-'));
  try {
    await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const checkAll = (dir, market) => exitCheck({ dir, broker: marketBroker(market), now: market.now });
const check = async (dir, market) => (await checkAll(dir, market)).positions[0];

/** The files a review decides from, all of them good: fresh news, Jev still agrees, chart still leans the trade's way. */
function goodReview(plan, now) {
  const request = reviewRequest({ plan, model: 'jev-1.14.0', enteredAt: '2026-11-30T17:30:00Z', now });
  request.state.approvedPosts = [{ source: 'XYZ IR', publishedAt: '2026-12-01T12:00:00Z', url: 'https://example.com/a', text: 'XYZ wins order' }];
  const [label, lean] = plan.type === 'call' ? ['BUY', 'bullish'] : ['SELL', 'bearish'];
  return {
    news: { fresh: true, researchLastRan: '2026-12-01T15:00:00.000Z' }, request,
    response: { answers: {
      label: { type: 'choice', choice: label, probabilities: { BUY: 0.05, SELL: 0.05, NO_ACTION: 0.2, [label]: 0.75 } },
      newBadNews: { type: 'noul', noul: 0.1 }
    } },
    chart: { capturedAt: new Date(now).toISOString(), lean, priorClose: 104, support: [101, 95], resistance: [107, 112] }
  };
}
const save = (dir, plan, now, decision) => writeJsonAtomic(join(takeProfitDir(dir, plan.id, checkSlot(now)), 'decision.json'), decision);
const closeTicket = (dir, market, plan, retry = false) =>
  buildTicket({ dir, broker: marketBroker(market), plan, side: 'sell_to_close', retry, now: market.now });
const approve = async (dir, market, ticket) => approveTakeProfit({ dir, ticket, now: market.now,
  check: { ...await checkAll(dir, market), snapshotAt: marketBroker(market).capturedAt } });

test('a take-profit review holds only when the news and the chart both back it; anything missing takes profit', () => inTemp(async dir => {
  for (const type of ['call', 'put']) {
    const market = spreadMarket({ type });
    const { plan } = await enter(join(dir, type), market);
    market.now = OPEN_CHECK; market.spot = 104; setMark(market, 3.1);
    const position = await check(join(dir, type), market);
    assert.equal(position.action, 'TAKE_PROFIT_REVIEW');
    const decide = (overrides = {}) => decideTakeProfitReview({ plan, position, now: market.now, ...goodReview(plan, market.now), ...overrides });

    const hold = decide();
    assert.equal(hold.decision, 'HOLD', JSON.stringify(hold.checks));
    assert.deepEqual([hold.pnlPct, hold.daysToExit, hold.mostItCanStillGain], [55, 26, 190]);

    const good = goodReview(plan, market.now);
    const answers = changes => ({ response: { answers: { ...good.response.answers, ...changes } } });
    const sells = {
      'stale news': { news: { fresh: false, researchLastRan: '2026-11-28T15:00:00.000Z' } },
      'Research never ran': { news: { fresh: false, researchLastRan: null } },
      'Jev close call': answers({ label: { type: 'choice', probabilities: { BUY: 0.5, SELL: 0.5, NO_ACTION: 0 } } }),
      'Jev NO_ACTION': answers({ label: { type: 'choice', probabilities: { BUY: 0.1, SELL: 0.1, NO_ACTION: 0.8 } } }),
      'possible bad news': answers({ newBadNews: { type: 'noul', noul: 0.4 } }),
      'no Jev answer': { response: null },
      'no posts': { request: { ...good.request, state: { ...good.request.state, approvedPosts: [] } } },
      'neutral chart': { chart: { ...good.chart, lean: 'neutral' } },
      'no chart': { chart: null },
      'old chart': { chart: { ...good.chart, capturedAt: new Date(market.now - 2 * DAY).toISOString() } }
    };
    for (const [name, change] of Object.entries(sells)) assert.equal(decide(change).decision, 'SELL', `${type}: ${name}`);
  }
}));

test('a hold lasts for one check; under +50% the trade keeps going until it gets there again', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  market.now = OPEN_CHECK; setMark(market, 3.1);
  await save(dir, plan, market.now, { decision: 'HOLD', pnlPct: 55 });
  let position = await check(dir, market);
  assert.deepEqual([position.action, position.reasons], ['HOLD', []]);
  assert.match(position.quoteNote, /held it past \+50% at this check; the next check reviews it again/);

  market.now = CLOSE_CHECK;
  assert.equal((await check(dir, market)).action, 'TAKE_PROFIT_REVIEW', 'the close check looks again');
  setMark(market, 2.4);
  position = await check(dir, market);
  assert.deepEqual([position.action, position.reasons, position.pnlPct], ['HOLD', [], 20], 'no give-back line');
  market.now = OPEN_CHECK + DAY; setMark(market, 3.4);
  assert.equal((await check(dir, market)).action, 'TAKE_PROFIT_REVIEW', 'back over +50%: reviewed again');

  // A hold never outranks another reason to sell.
  await save(dir, plan, market.now, { decision: 'HOLD', pnlPct: 70 });
  await writeJsonAtomic(join(dir, 'health', plan.id, '2026-12-02.json'), { color: 'RED', date: '2026-12-02', red: ['THESIS_BROKEN'] });
  position = await check(dir, market);
  assert.deepEqual([position.action, position.reasons], ['CLOSE', ['TAKE_PROFIT', 'HEALTH_RED']]);
}));

test('a sell stands for that day even if the gain slips, and is forgotten the next day', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  market.now = OPEN_CHECK; setMark(market, 3.1);
  await save(dir, plan, market.now, { decision: 'SELL', pnlPct: 55 });
  assert.deepEqual((await check(dir, market)).action, 'CLOSE');
  setMark(market, 2.8);
  for (const now of [OPEN_CHECK + 10 * MINUTE, CLOSE_CHECK]) {
    market.now = now;
    const position = await check(dir, market);
    assert.deepEqual([position.action, position.reasons], ['CLOSE', ['TAKE_PROFIT_REVIEW_SELL']]);
  }
  market.now = OPEN_CHECK + DAY;
  assert.equal((await check(dir, market)).action, 'HOLD');
}));

test('a take-profit sale needs no message, works once, and its step-down is the same sale', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  market.now = OPEN_CHECK; setMark(market, 3.1);
  let ticket = await closeTicket(dir, market, plan);
  await assert.rejects(approve(dir, market, ticket), /Not a take-profit sale: the exit check says TAKE_PROFIT_REVIEW/, 'not before the review');

  await save(dir, plan, market.now, { decision: 'SELL', pnlPct: 55 });
  const result = await approve(dir, market, ticket);
  assert.deepEqual([result.approved.length, result.gainPct], [1, 55]);
  assert.deepEqual(result.approved[0].robinhoodPlace, { ...ticket.robinhoodOrder, ref_id: ticket.id });
  const saved = await readJson(join(dir, `approval-${ticket.id}.json`));
  assert.deepEqual([saved.standing, saved.request, saved.entry], ['TAKE_PROFIT', undefined, 2]);
  await assert.rejects(approve(dir, market, ticket), /already approved/);

  // Unfilled after 10 minutes and cancelled: the step-down sells at the natural bid, still in profit.
  await recordRobinhoodOrder({ dir, ticket, orderId: 'c1' });
  market.orders.push({ id: 'c1', legs: [{ contract: market.long }, { contract: market.short }], direction: 'credit', status: 'cancelled' });
  market.now += 12 * MINUTE; setMark(market, 2.9);
  ticket = await closeTicket(dir, market, plan, true);
  assert.equal(ticket.limit, 2.7);
  assert.equal((await approve(dir, market, ticket)).gainPct, 35);
}));

test('with little time left +50% sells with no review, and its step-down still counts under +50%', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  market.now += 22 * DAY; setMark(market, 3.1); // six days before the exit date
  const ticket = await closeTicket(dir, market, plan);
  await approve(dir, market, ticket);
  await recordRobinhoodOrder({ dir, ticket, orderId: 'c1' });
  market.orders.push({ id: 'c1', legs: [{ contract: market.long }, { contract: market.short }], direction: 'credit', status: 'cancelled' });
  market.now += 12 * MINUTE; setMark(market, 2.9);
  assert.equal((await check(dir, market)).action, 'HOLD', 'slipped to +45%');
  const stepDown = await closeTicket(dir, market, plan, true);
  assert.equal((await approve(dir, market, stepDown)).approved[0].limit, 2.7);
}));

test('only a take-profit sale still in profit skips the message: every other order is refused', () => inTemp(async dir => {
  const market = spreadMarket();
  const buyPlan = await propose(dir, market);
  const buy = await buildTicket({ dir, broker: marketBroker(market), plan: buyPlan, side: 'buy_to_open', maxDebit: 300, earnings: CLEAR, now: market.now });
  await assert.rejects(approve(dir, market, buy), /Only a sale can take profit/);

  const { plan } = await enter(dir, market);
  market.now = OPEN_CHECK;
  setMark(market, 0.75);
  let ticket = await closeTicket(dir, market, plan);
  await assert.rejects(approve(dir, market, ticket), /Not a take-profit sale: the exit check says CLOSE \(HARD_FLOOR\).*type close XYZ/);

  setMark(market, 2.4);
  market.now += MINUTE;
  ticket = await closeTicket(dir, market, plan);
  await assert.rejects(approve(dir, market, ticket), /Not a take-profit sale: the exit check says HOLD/);

  // The review said sell, but the price fell back to the entry before the sale went in.
  await save(dir, plan, market.now, { decision: 'SELL', pnlPct: 55 });
  setMark(market, 2);
  market.now += MINUTE;
  ticket = await closeTicket(dir, market, plan);
  await assert.rejects(approve(dir, market, ticket), /not above the entry of \$2, so it is no longer in profit.*type close XYZ/);
  assert.equal((await approveTickets({ dir, action: 'close', names: ['XYZ'], now: market.now })).approved.length, 1, 'his message still works');

  setMark(market, 3.1);
  market.now += MINUTE;
  ticket = await closeTicket(dir, market, plan);
  await assert.rejects(approveTakeProfit({ dir, ticket, now: market.now,
    check: { ...await checkAll(dir, market), snapshotAt: new Date(market.now).toISOString() } }), /same snapshot/);
  const replaced = ticket;
  market.now += MINUTE;
  ticket = await closeTicket(dir, market, plan);
  await assert.rejects(approve(dir, market, replaced), /newer XYZ ticket replaced this one/);
  market.now += 16 * MINUTE;
  await assert.rejects(approve(dir, market, ticket), /ticket expired/);
}));

test('the journal shows whether holding past +50% paid off', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  await save(dir, plan, OPEN_CHECK, { decision: 'HOLD', pnlPct: 55 });
  await save(dir, plan, CLOSE_CHECK, { decision: 'SELL', pnlPct: 80 });
  market.now = CLOSE_CHECK; setMark(market, 3.6);
  assert.deepEqual((await check(dir, market)).takeProfitReviews.map(item => [item.check, item.decision]),
    [['2026-12-02-open', 'HOLD'], ['2026-12-02-close', 'SELL']], 'oldest first');
  await fill(dir, market, plan, 'sell_to_close');
  const journal = await buildJournal({ dir, broker: marketBroker(market), now: market.now });
  const entry = journal.entries.find(item => item.kind === 'proposal');
  assert.deepEqual(entry.takeProfitReview, { reviews: 2, held: true, pnlPctAtFirstHold: 55, finalPct: 80, holdHelped: true });
  assert.deepEqual(journal.summary.takeProfitReviews, { held: 1, soldAtOnce: 0, holdHelped: { agreed: 1, of: 1, pct: 100 } });
}));
