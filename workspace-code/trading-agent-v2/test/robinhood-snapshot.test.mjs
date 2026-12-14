import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createConnectorScrapeRoster, createRecordedScrapeRoster } from '../src/collection/x-collector.mjs';
import { planOption, repriceFromRobinhood, screenOptions } from '../src/swing/plans.mjs';
import { paperStatus, previewPaper, recordRobinhoodOrder, submitPaper } from '../src/swing/paper.mjs';
import { exitCheck } from '../src/swing/review.mjs';
import { createSnapshotBroker, occSymbol } from '../src/swing/snapshot.mjs';
import { writeJsonAtomic } from '../src/storage/json-files.mjs';

const now = Date.parse('2026-12-01T16:00:00Z');
const asOf = new Date(now - 60_000).toISOString();
const contract = occSymbol('XYZ', '2027-02-19', 'call', 100);

function snapshot(extra = {}) {
  return {
    source: 'robinhood-mcp', capturedAt: asOf, marketOpen: true, buyingPower: 1000,
    quotes: [{ symbol: 'XYZ', last: 100, asOf }],
    options: [{ underlying: 'XYZ', expiration: '2027-02-19', type: 'call', strike: 100, bid: 1.95, ask: 2.05,
      asOf, openInterest: 400, volume: 20, instrumentId: 'rh-instrument-1',
      greeks: { delta: '0.57', gamma: 0.01, theta: -0.04, vega: 0.2, rho: 0.03, impliedVolatility: 0.41 } }],
    history: { XYZ: [{ date: '2026-11-30', close: 99 }] },
    positions: [], orders: [], ...extra
  };
}

const summary = { ticker: 'XYZ', keyEvidence: [],
  signals: { bullish: [{ strength: 4, confirmed: true }] } };
const report = { run_id: 'analysis-1', source: { run_id: 'research-1' } };

test('a Robinhood snapshot passes through the same screen and produces an exact MCP order ticket', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rh-ticket-'));
  try {
    const broker = createSnapshotBroker(snapshot(), now);
    const screen = await screenOptions({ broker, report, summary, type: 'call', now });
    assert.equal(screen.status, 'CANDIDATES');
    assert.equal(screen.candidates[0].contract, contract);
    assert.equal(screen.venue, 'robinhood');
    assert.equal(screen.feed, `Robinhood, quote as of ${asOf}`);
    assert.doesNotMatch(screen.feed, /Tradier/);
    const plan = planOption(screen, { contract, exitDate: '2026-12-10', invalidation: 96,
      earningsDate: 'none', earningsUrl: 'https://example.com/ir' }, now);
    assert.equal(plan.feed, `Robinhood, quote as of ${plan.asOf}`);
    assert.equal(plan.asOf, asOf);
    assert.equal(plan.bid, 1.95);
    assert.equal(plan.ask, 2.05);
    assert.equal(plan.openInterest, 400);
    assert.equal(plan.volume, 20);
    assert.equal(plan.instrumentId, 'rh-instrument-1');
    assert.deepEqual(plan.greeks, { delta: 0.57, gamma: 0.01, theta: -0.04, vega: 0.2, rho: 0.03, impliedVolatility: 0.41 });
    await writeJsonAtomic(join(dir, `proposal-${plan.id}.json`), plan);

    await assert.rejects(previewPaper({ dir, broker, plan, side: 'buy_to_open', maxDebit: 150, now }), /budget/);
    const ticket = await previewPaper({ dir, broker, plan, side: 'buy_to_open', maxDebit: 250, now });
    assert.equal(ticket.environment, 'robinhood-live');
    // Robinhood's own field names: review_option_order takes robinhoodOrder, place_option_order
    // takes robinhoodPlace (the same plus ref_id).
    assert.deepEqual(ticket.robinhoodOrder, {
      legs: [{ option_id: 'rh-instrument-1', side: 'buy', position_effect: 'open', ratio_quantity: 1 }],
      type: 'limit', quantity: '1', price: '2.00', time_in_force: 'gfd', market_hours: 'regular_hours' });
    assert.deepEqual(ticket.robinhoodPlace, { ...ticket.robinhoodOrder, ref_id: ticket.id });
    assert.equal('direction' in ticket.robinhoodOrder, false, 'one leg leaves out direction');
    assert.equal(ticket.limit, 2, 'entries go in at the midpoint of 1.95 and 2.05');
    assert.equal(ticket.maxLimit, 2.05);
    await assert.rejects(broker.place(ticket, false), /never by this CLI/);
    await assert.rejects(submitPaper({ dir, broker, ticket, plan, maxDebit: 250, clock: () => now }), /current approval/);

    await recordRobinhoodOrder({ dir, ticket, orderId: 'rh-order-1' });
    await assert.rejects(recordRobinhoodOrder({ dir, ticket, orderId: 'rh-order-2' }), /already have a recorded order/);

    const later = createSnapshotBroker(snapshot({
      orders: [{ id: 'rh-order-1', contract, status: 'filled', filledPrice: 2.04, filledQuantity: 1 }],
      positions: [{ contract, quantity: 1 }], quotes: [{ symbol: 'XYZ', last: 95, asOf }]
    }), now);
    assert.equal((await paperStatus({ dir, broker: later, ticket })).status, 'filled');
    const [position] = (await exitCheck({ dir, broker: later, now })).positions;
    assert.equal(position.action, 'CLOSE');
    assert.deepEqual(position.reasons, ['THESIS_INVALIDATED']);
    assert.equal(position.next, `npm run swing -- ticket ${plan.id} close --snapshot <file>`);
    await assert.rejects(previewPaper({ dir, broker: later, plan, side: 'buy_to_open', maxDebit: 250, now }),
      /invalidated|already a paper position/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stale or closed-market snapshots are rejected before a ticket exists', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rh-stale-'));
  try {
    const broker = createSnapshotBroker(snapshot(), now);
    const screen = await screenOptions({ broker, report, summary, type: 'call', now });
    const plan = planOption(screen, { contract, exitDate: '2026-12-10', invalidation: 96,
      earningsDate: 'none', earningsUrl: 'https://example.com/ir' }, now);
    const closed = createSnapshotBroker(snapshot({ marketOpen: false }), now);
    await assert.rejects(previewPaper({ dir, broker: closed, plan, side: 'buy_to_open', maxDebit: 250, now }), /closed/);
    await assert.rejects(previewPaper({ dir, broker, plan, side: 'buy_to_open', maxDebit: 250, now: now + 3_600_000 }),
      /freshness|unavailable|invalidated/);
    assert.throws(() => createSnapshotBroker({ ...snapshot(), source: 'other' }, now), /robinhood-mcp/);
    assert.throws(() => createSnapshotBroker(snapshot({ orders: [{ id: '1', contract, status: 'mystery' }] }), now),
      /Unknown Robinhood order status/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Robinhood screens block missing or stale quotes and still pass a wide fresh spread', async () => {
  const fresh = new Date(now - 60_000).toISOString();
  const old = new Date(now - 2 * 60 * 60_000).toISOString();
  const staleOption = createSnapshotBroker(snapshot({
    quotes: [{ symbol: 'XYZ', last: 100, asOf: fresh }],
    options: [{ ...snapshot().options[0], asOf: old }]
  }), now);
  await assert.rejects(screenOptions({ broker: staleOption, report, summary, type: 'call', now }),
    /BLOCKED: Robinhood option quotes for XYZ are missing or stale/);

  const staleStock = createSnapshotBroker(snapshot({
    quotes: [{ symbol: 'XYZ', last: 100, asOf: old }]
  }), now);
  await assert.rejects(screenOptions({ broker: staleStock, report, summary, type: 'call', now }),
    /BLOCKED: Robinhood stock quote for XYZ is missing or stale/);

  const missingChain = createSnapshotBroker(snapshot({ options: [] }), now);
  await assert.rejects(screenOptions({ broker: missingChain, report, summary, type: 'call', now }),
    /BLOCKED: Robinhood option chain for XYZ is missing/);

  const wide = createSnapshotBroker(snapshot({
    options: [{ ...snapshot().options[0], bid: 1, ask: 2 }]
  }), now);
  assert.equal((await screenOptions({ broker: wide, report, summary, type: 'call', now })).status, 'PASS');

  const thin = createSnapshotBroker(snapshot({
    options: [{ ...snapshot().options[0], openInterest: 1, volume: 1 }]
  }), now);
  assert.equal((await screenOptions({ broker: thin, report, summary, type: 'call', now })).status, 'PASS');
});

test('repriceFromRobinhood replaces Tradier bid, ask, and feed with the snapshot quote', async () => {
  const broker = createSnapshotBroker(snapshot(), now);
  const poisoned = {
    status: 'CANDIDATES', analysisRunId: 'analysis-1', researchRunId: 'research-1', ticker: 'XYZ', type: 'call',
    spot: 50, venue: 'tradier', feed: 'Tradier sandbox, 15-minute delay, Greeks unavailable',
    candidates: [{ contract, strike: 100, expiration: '2027-02-19', multiplier: 100, bid: 9, ask: 9.5,
      asOf, spread: 0.05, openInterest: 10, volume: 1 }]
  };
  const priced = await repriceFromRobinhood({ broker, screen: poisoned, contract, now });
  assert.equal(priced.spot, 100);
  assert.equal(priced.candidates[0].bid, 1.95);
  assert.equal(priced.candidates[0].ask, 2.05);
  assert.equal(priced.candidates[0].openInterest, 400);
  assert.equal(priced.feed, `Robinhood, quote as of ${asOf}`);
  const plan = planOption(priced, { contract, exitDate: '2026-12-10', invalidation: 96,
    earningsDate: 'none', earningsUrl: 'https://example.com/ir' }, now);
  assert.equal(plan.bid, 1.95);
  assert.equal(plan.ask, 2.05);
  assert.equal(plan.feed, `Robinhood, quote as of ${plan.asOf}`);
  assert.equal(plan.asOf, asOf);
  assert.doesNotMatch(JSON.stringify(plan), /Tradier/);

  const missing = 'XYZ270219C00999000';
  const ghost = { ...poisoned, candidates: [...poisoned.candidates, { ...poisoned.candidates[0], contract: missing, strike: 999 }] };
  await assert.rejects(repriceFromRobinhood({ broker, screen: ghost, contract: missing, now }),
    /BLOCKED: Robinhood option quote for XYZ270219C00999000 is missing/);
  await assert.rejects(repriceFromRobinhood({ broker: { venue: 'tradier' }, screen: poisoned, contract, now }),
    /BLOCKED: Robinhood quote data is required/);
});

test('X connector scrapes apply watermarks, skip pinned posts, and report missing accounts', async () => {
  const payload = { source: 'grok-x-connector', scrapedAt: '2026-12-01T15:00:00Z', accounts: [
    { handle: '@OpenAI', posts: [
      { id: '300', text: 'new', createdAt: '2026-12-01T14:00:00Z' },
      { id: '900', text: 'pinned', createdAt: '2026-01-01T00:00:00Z', pinned: true },
      { id: '200', text: 'old', createdAt: '2026-11-30T14:00:00Z' }] },
    { handle: 'nvidia', posts: [], error: 'rate limited' }
  ] };
  const scrape = createRecordedScrapeRoster(payload);
  const result = await scrape({ roster: ['OpenAI', 'nvidia', 'amd'], watermarks: { openai: '200' } });
  assert.deepEqual(result.posts.map(post => post.id), ['300']);
  assert.equal(result.posts[0].url, 'https://x.com/OpenAI/status/300');
  assert.equal(result.nextWatermarks.openai, '300');
  assert.deepEqual(result.errors, ['nvidia: rate limited', 'amd: missing from the X connector scrape']);
  assert.throws(() => createConnectorScrapeRoster({ accounts: [{ handle: 'a', posts: [{ id: 'abc', text: 'x' }] }] }),
    /numeric X status ID/);
});
