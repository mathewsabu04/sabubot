import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createConnectorScrapeRoster, createRecordedScrapeRoster } from '../src/collection/x-collector.mjs';
import { planOption, screenOptions } from '../src/swing/plans.mjs';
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
      asOf, openInterest: 400, volume: 20, instrumentId: 'rh-instrument-1' }],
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
    const plan = planOption(screen, { contract, exitDate: '2026-12-10', invalidation: 96,
      earningsDate: 'none', earningsUrl: 'https://example.com/ir' }, now);
    await writeJsonAtomic(join(dir, `proposal-${plan.id}.json`), plan);

    await assert.rejects(previewPaper({ dir, broker, plan, side: 'buy_to_open', maxDebit: 150, now }), /budget/);
    const ticket = await previewPaper({ dir, broker, plan, side: 'buy_to_open', maxDebit: 250, now });
    assert.equal(ticket.environment, 'robinhood-live');
    assert.deepEqual(ticket.robinhoodOrder, { symbol: 'XYZ', expiration: '2027-02-19', strike: 100,
      optionType: 'call', side: 'buy', positionEffect: 'open', quantity: 1, orderType: 'limit',
      limitPrice: '2.05', timeInForce: 'gfd' });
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
