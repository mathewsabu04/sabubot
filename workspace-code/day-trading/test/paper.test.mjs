import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { entryProblem, isClosed, openTrade, summarize, updateTrade } from '../src/paper.mjs';
import { Store } from '../src/store.mjs';

const contract = { id: 'x', symbol: 'SPY', type: 'call', strike: 600, expiration: '2027-01-06' };
const open = () => openTrade({ id: 't1', symbol: 'SPY', contract, quote: { bid: 1.98, ask: 2 }, setup: {}, reason: '',
  stops: [0.10, 0.15, 0.20], takeProfit: 0.20, now: 0 });
const quote = bid => ({ bid, ask: bid + 0.02, at: 0 });

test('each stop size closes on its own, and stops sell at the bid', () => {
  const trade = open();
  assert.equal(trade.target, 2.4);
  assert.deepEqual(updateTrade(trade, quote(1.81), { now: 1 }), []);
  const first = updateTrade(trade, quote(1.78), { now: 2 });
  assert.deepEqual(first.map(r => [r.stop, r.exit, r.percent, r.dollars, r.why]), [[0.1, 1.78, -11, -22, 'stop']]);
  const rest = updateTrade(trade, quote(2.5), { now: 3 });
  assert.deepEqual(rest.map(r => [r.stop, r.exit, r.why]), [[0.15, 2.4, 'target'], [0.2, 2.4, 'target']]);
  assert.ok(isClosed(trade));
  assert.deepEqual(updateTrade(trade, quote(1), { now: 4 }), []);
});

test('the end of the day closes what is left', () => {
  const results = updateTrade(open(), quote(2.1), { now: 1, endOfDay: true });
  assert.deepEqual(results.map(r => r.why), ['end of day', 'end of day', 'end of day']);
});

test('old, empty and wide option quotes are refused', () => {
  const limits = { now: 100_000, staleSeconds: 60, maxSpreadPercent: 4 };
  assert.equal(entryProblem({ bid: 2, ask: 2.02, at: 90_000 }, limits), null);
  assert.match(entryProblem({ bid: 2, ask: 2.02, at: 1 }, limits), /too old/);
  assert.match(entryProblem({ bid: 0, ask: 2.02, at: 90_000 }, limits), /no real bid/);
  assert.match(entryProblem({ bid: 2, ask: 2.2, at: 90_000 }, limits), /gap/);
  assert.match(entryProblem(undefined, limits), /no option quote/);
});

test('the summary leaves out trades that never got a price', () => {
  const [row] = summarize([{ stop: 0.1, exit: 2.4, why: 'target', dollars: 40, percent: 20 },
    { stop: 0.1, exit: 1.8, why: 'stop', dollars: -20, percent: -10 }, { stop: 0.1, exit: null, dollars: null, percent: null }]);
  assert.deepEqual(row, { stop: 0.1, trades: 2, wins: 1, targets: 1, stopped: 1, endOfDay: 0, averagePercent: 5, dollars: 20, noPrice: 1 });
});

test('the store drops repeated results and lets only one copy run', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'day-trading-'));
  t.after(() => rm(folder, { recursive: true }));
  const store = new Store(folder);
  await store.addResult({ tradeId: 'a', stop: 0.1 });
  await store.addResult({ tradeId: 'a', stop: 0.1 });
  assert.equal((await store.results()).length, 1);
  const unlock = await store.lock();
  await assert.rejects(store.lock(), /already running/);
  await unlock();
  await writeFile(join(folder, 'agent.lock'), '999999'); // left behind by a crash
  await (await store.lock())();
  await assert.rejects(readFile(join(folder, 'agent.lock')), /ENOENT/);
});
