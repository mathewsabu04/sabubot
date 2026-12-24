import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { newsMove, priceMoveFor } from '../src/swing/price-move.mjs';
import { lastCloseBefore } from '../src/swing/robinhood-raw.mjs';
import { buildTicket } from '../src/swing/tickets.mjs';
import { CLEAR, fill, marketBroker, propose, spreadMarket } from './helpers/spread-market.mjs';

const history = [
  { date: '2026-11-24', close: 80 }, { date: '2026-11-25', close: 90 }, { date: '2026-11-27', close: 95 }
];
/** A Jev request whose posts are [id, publishedAt, direction, strength]. */
const requestOf = posts => ({ state: {
  ticker: 'XYZ',
  approvedPosts: posts.map(([id, publishedAt]) => ({ url: `https://x.com/a/status/${id}`, publishedAt })),
  signalNotes: posts.map(([id, , direction, strength]) => ({ url: `https://x.com/a/status/${id}`, impact: { ticker: 'XYZ', direction, strength } }))
} });
const move = (posts, extra = {}) => newsMove({ ticker: 'XYZ', request: requestOf(posts), type: 'call', history, spot: 100, ...extra });

test('the last close before a post follows the NYSE calendar in Eastern time', () => {
  const cases = [
    ['2026-12-14T21:20:07Z', '2026-12-14', 'after the 4 PM close: that day'],
    ['2026-12-14T20:59:00Z', '2026-12-11', 'one minute before the close, on a Monday: Friday'],
    ['2026-12-15T02:00:00Z', '2026-12-14', 'still the evening before in New York'],
    ['2026-12-13T17:00:00Z', '2026-12-11', 'a Sunday'],
    ['2026-11-26T20:00:00Z', '2026-11-25', 'Thanksgiving'],
    ['2026-11-27T18:30:00Z', '2026-11-27', 'after a 1 PM early close']
  ];
  for (const [at, expected, why] of cases) assert.equal(lastCloseBefore(Date.parse(at)), expected, why);
});

test('the move is measured from the strongest news that backs the label, and from the first', () => {
  const result = move([
    ['1', '2026-11-25T14:00:00Z', 'bullish', 2],
    ['2', '2026-11-25T22:00:00Z', 'bearish', 5],
    ['3', '2026-11-27T19:00:00Z', 'bullish', 4],
    ['4', '2026-11-28T15:00:00Z', 'bullish', 4]
  ]);
  assert.deepEqual([result.main.url, result.main.closeDate, result.main.changePct], ['https://x.com/a/status/3', '2026-11-27', 5.3]);
  assert.deepEqual([result.first.closeDate, result.first.changePct], ['2026-11-24', 25]);
  assert.equal(result.line, 'XYZ is up 5.3% since its main news (Nov 27), and up 25% since the first good news in the last 14 days (Nov 25).');
});

test('one piece of news gives one number, and a put spread measures from bad news', () => {
  assert.equal(move([['1', '2026-11-27T19:00:00Z', 'bullish', 5]]).line, 'XYZ is up 5.3% since its main news (Nov 27).');
  const down = move([['1', '2026-11-27T19:00:00Z', 'bearish', 3], ['2', '2026-11-25T14:00:00Z', 'bullish', 5]], { type: 'put', spot: 85.5 });
  assert.equal(down.line, 'XYZ is down 10% since its main news (Nov 27).');
  assert.equal(move([['1', '2026-11-27T19:00:00Z', 'bullish', 5]], { spot: 95 }).line, 'XYZ is unchanged since its main news (Nov 27).');
});

test('a missing price or no matching news is said plainly, never guessed', () => {
  const noBar = move([['1', '2026-11-27T19:00:00Z', 'bullish', 5]], { history: history.slice(0, 2) });
  assert.equal(noBar.main, null);
  assert.equal(noBar.line, "XYZ's move since the news is unknown: no closing price from just before the news on Nov 27.");
  for (const request of [null, requestOf([['1', '2026-11-27T19:00:00Z', 'bearish', 5]])]) {
    assert.equal(newsMove({ ticker: 'XYZ', request, type: 'call', history, spot: 100 }).line,
      "XYZ's move since the news is unknown: no bullish news to measure from.");
  }
});

test('an entry ticket re-measures the line at its own stock price, and the line never blocks an order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-price-move-'));
  for (const type of ['call', 'put']) {
    const market = spreadMarket({ type });
    const plan = await propose(dir, market);
    const direction = type === 'call' ? 'bullish' : 'bearish';
    const priceMove = move([['1', '2026-11-27T19:00:00Z', direction, 5]], { type });
    const ticketFor = saved => buildTicket({ dir, broker: marketBroker(market), plan: saved, side: 'buy_to_open', maxDebit: 300,
      earnings: CLEAR, now: market.now });

    // The stock has run 60% past the news: still a ticket, with the bigger number on it.
    market.spot = type === 'call' ? 152 : 38;
    const { priceMove: shown } = await ticketFor({ ...plan, invalidation: type === 'call' ? 90 : 110, priceMove });
    assert.match(shown.line, type === 'call' ? /^XYZ is up 60% since its main news \(Nov 27\)\./ : /^XYZ is down 60% since/);

    market.spot = 100;
    const ticket = await ticketFor({ ...plan, priceMove });
    const { target, line } = ticket.priceMove;
    assert.deepEqual([target.gainPct, target.exitDate], [50, '2026-12-28']);
    assert.ok(type === 'call' ? target.requiredMovePct > 0 && target.stockPrice > 100 : target.requiredMovePct < 0 && target.stockPrice < 100);
    assert.match(line, new RegExp(`From here it needs to ${type === 'call' ? 'rise' : 'fall'} [\\d.]+%, to \\$[\\d.]+, by Dec 28 for the spread to be up 50%; a typical move by then is about [\\d.]+% either way\\.$`));
    assert.doesNotMatch(line, /-\d/, 'no minus signs: the words carry the direction');

    // A proposal saved before this existed still makes a ticket.
    assert.equal((await ticketFor(plan)).priceMove, null);
  }
  const market = spreadMarket();
  const plan = await propose(dir, market);
  await fill(dir, market, plan, 'buy_to_open');
  const close = await buildTicket({ dir, broker: marketBroker(market), plan, side: 'sell_to_close', maxDebit: 300, now: market.now });
  assert.equal('priceMove' in close, false, 'closes carry no price-move line');
  assert.equal(priceMoveFor({ priceMove: undefined, plan }), null);
});
