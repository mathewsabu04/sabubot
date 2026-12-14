import assert from 'node:assert/strict';
import test from 'node:test';
import { createConnectorScrapeRoster, createRecordedScrapeRoster } from '../src/collection/x-collector.mjs';
import { createSnapshotBroker, occSymbol, optionRoot } from '../src/swing/snapshot.mjs';

const now = Date.parse('2026-12-01T16:00:00Z');
const asOf = new Date(now - 60_000).toISOString();
const long = occSymbol('XYZ', '2027-02-19', 'call', 100);
const short = occSymbol('XYZ', '2027-02-19', 'call', 105);

function snapshot(extra = {}) {
  return {
    source: 'robinhood-mcp', capturedAt: asOf, marketOpen: true, buyingPower: 1000,
    quotes: [{ symbol: 'XYZ', last: 100, asOf }],
    options: [{ underlying: 'XYZ', expiration: '2027-02-19', type: 'call', strike: 100, bid: 4.9, ask: 5.1,
      asOf, openInterest: 400, volume: 20, instrumentId: 'rh-instrument-1',
      greeks: { delta: '0.57', gamma: 0.01, theta: -0.04, vega: 0.2, rho: 0.03, impliedVolatility: 0.41 } }],
    history: { XYZ: [{ date: '2026-11-30', close: 99 }] },
    positions: [], orders: [], ...extra
  };
}

test('a snapshot reads two-leg orders by underlying and short legs as negative positions', async () => {
  const broker = createSnapshotBroker(snapshot({
    positions: [{ contract: long, quantity: 1 }, { contract: short, quantity: -1 }],
    orders: [
      { id: 'spread-1', legs: [{ contract: long, side: 'buy', positionEffect: 'open' }, { contract: short, side: 'sell', positionEffect: 'open' }],
        direction: 'debit', status: 'filled', filledPrice: 2.03, filledQuantity: 1 },
      { id: 'single-1', contract: long, status: 'queued' }
    ]
  }), now);
  assert.equal(broker.venue, 'robinhood');
  assert.equal(optionRoot(long), 'XYZ');
  assert.deepEqual(await broker.positions(), [
    { symbol: long, underlying: 'XYZ', quantity: 1 }, { symbol: short, underlying: 'XYZ', quantity: -1 }]);
  const spread = await broker.order('spread-1');
  assert.deepEqual([spread.status, spread.underlying, spread.contracts, spread.direction, spread.avg_fill_price, spread.exec_quantity],
    ['filled', 'XYZ', [long, short], 'debit', 2.03, 1]);
  const single = await broker.order('single-1');
  assert.deepEqual([single.status, single.underlying, single.contracts], ['open', 'XYZ', [long]]);
  const [option] = await broker.chain('XYZ', '2027-02-19');
  assert.deepEqual([option.symbol, option.robinhoodInstrumentId, option.greeks.delta], [long, 'rh-instrument-1', 0.57]);
  assert.equal('place' in broker, false, 'the snapshot broker cannot place orders');
});

test('a snapshot must come from Robinhood, use known order states, and name an OCC contract for every leg', () => {
  assert.throws(() => createSnapshotBroker({ ...snapshot(), source: 'other' }, now), /robinhood-mcp/);
  assert.throws(() => createSnapshotBroker(snapshot({ orders: [{ id: '1', contract: long, status: 'mystery' }] }), now),
    /Unknown Robinhood order status/);
  assert.throws(() => createSnapshotBroker(snapshot({ orders: [{ id: '2', legs: [{ contract: 'XYZ' }], status: 'filled' }] }), now),
    /needs an OCC contract for every leg/);
  assert.throws(() => createSnapshotBroker(snapshot({ capturedAt: new Date(now + 3_600_000).toISOString() }), now), /future/);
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
