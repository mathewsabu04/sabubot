import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { byPriceAge, byProfile, byReasons, entryProblem, isClosed, openTrade, summarize, updateTrade, watchCandle, watchLevel, worstLoss } from '../src/paper.mjs';
import { Store } from '../src/store.mjs';

const contract = { id: 'x', symbol: 'SPY', type: 'call', strike: 600, expiration: '2027-01-06' };
const open = (extra = {}) => openTrade({ id: 't1', symbol: 'SPY', contract, size: 1, quote: { bid: 1.98, ask: 2 }, setup: { stopAt: 598 }, reason: '',
  lossCaps: [0.20, 0.30, 0.50], takeProfit: 0.20, nextLevel: 603, now: 0, ...extra });
const quote = bid => ({ bid, ask: bid + 0.02, at: 0 });
const candle = (c, l = c) => ({ o: 599, h: 600, l, c });

test('each loss cap closes on its own, and caps sell at the bid', () => {
  const trade = open();
  assert.equal(trade.target, 2.4);
  assert.deepEqual(updateTrade(trade, quote(1.61), { now: 1 }), []);
  const first = updateTrade(trade, quote(1.58), { now: 2 });
  assert.deepEqual(first.map(r => [r.cap, r.exit, r.percent, r.dollars, r.why]), [[0.2, 1.58, -21, -42, 'loss cap']]);
  const rest = updateTrade(trade, quote(2.5), { now: 3 });
  assert.deepEqual(rest.map(r => [r.cap, r.exit, r.why]), [[0.3, 2.4, 'target'], [0.5, 2.4, 'target']]);
  assert.ok(isClosed(trade));
  assert.deepEqual(updateTrade(trade, quote(1), { now: 4 }), []);
});

test('dollars count every contract', () => {
  const [first] = updateTrade(open({ size: 2 }), quote(2.5), { now: 1 });
  assert.deepEqual([first.size, first.dollars, first.percent], [2, 80, 20]);
});

test('the chart stop needs a close past the level, not a wick, and only after the entry', () => {
  const trade = open();
  watchCandle(trade, candle(597), 0);
  watchCandle(trade, candle(599, 596), 5);
  assert.equal(trade.leave, null);
  watchCandle(trade, candle(597.9), 10);
  assert.deepEqual(updateTrade(trade, quote(1.9), { now: 11 }).map(r => [r.exit, r.why]), Array(3).fill([1.9, 'chart stop']));
  const put = open({ contract: { ...contract, type: 'put' } });
  watchCandle(put, candle(597), 5);
  assert.equal(put.leave, null);
  watchCandle(put, candle(598.1), 10);
  assert.equal(put.leave, 'chart stop');
});

test('reaching the next level sells everything', () => {
  const trade = open();
  watchLevel(trade, 602.9);
  assert.deepEqual(updateTrade(trade, quote(2.2), { now: 1 }), []);
  watchLevel(trade, 603);
  assert.deepEqual(updateTrade(trade, quote(2.2), { now: 2 }).map(r => r.why), Array(3).fill('next level'));
  const free = open({ nextLevel: null });
  watchLevel(free, 700);
  assert.equal(free.leave, null);
});

test('the end of the day closes what is left', () => {
  const results = updateTrade(open(), quote(2.1), { now: 1, endOfDay: true });
  assert.deepEqual(results.map(r => r.why), ['end of day', 'end of day', 'end of day']);
});

test('contracts that fail his checks are refused', () => {
  const limits = { now: 100_000, staleSeconds: 60, maxSpreadPercent: 4, minGainPerDollar: 0.2, minVolume: 500 };
  const good = { bid: 1.4, ask: 1.42, at: 90_000, delta: -0.3, volatility: 0.2, volume: 800 };
  const problem = change => entryProblem({ ...good, ...change }, limits);
  assert.equal(problem({}), null);
  assert.match(problem({ at: 1 }), /too old/);
  assert.match(problem({ bid: 0 }), /no real bid/);
  assert.match(problem({ ask: 1.6 }), /gap/);
  assert.match(problem({ delta: 0.2 }), /gains only 14%/);
  assert.match(problem({ delta: null }), /no delta/);
  assert.equal(problem({ volatility: 0.9 }), null, 'he only minds high volatility overnight');
  assert.equal(entryProblem({ ...good, delta: 0.2 }, { ...limits, dollar: 2 }), null);
  assert.match(problem({ volume: 499 }), /only 499/);
  assert.match(entryProblem(undefined, limits), /no option quote/);
});

test('the summary leaves out trades that never got a price, and the worst cap sets the day\'s loss', () => {
  const results = [{ cap: 0.2, exit: 2.4, why: 'target', dollars: 40, percent: 20 },
    { cap: 0.2, exit: 1.8, why: 'chart stop', dollars: -20, percent: -10 }, { cap: 0.2, exit: null, dollars: null, percent: null },
    { cap: 0.5, exit: 1, why: 'loss cap', dollars: -100, percent: -50 }];
  assert.deepEqual(summarize(results)[0], { cap: 0.2, trades: 2, wins: 1, targets: 1, levels: 0, chartStops: 1, capped: 0, endOfDay: 0, averagePercent: 5, dollars: 20, noPrice: 1 });
  assert.equal(worstLoss(results), 100);
  assert.equal(worstLoss([]), 0);
});

test('results are averaged by number of reasons', () => {
  const result = (tradeId, score, cap, percent) => ({ tradeId, cap, percent, exit: 1, setup: { score } });
  assert.deepEqual(byReasons([result('a', 2, 0.2, 20), result('b', 2, 0.2, -10), result('a', 2, 0.5, 20), result('c', 5, 0.2, 8),
    { tradeId: 'd', cap: 0.2, exit: null, setup: { score: 2 } }, { tradeId: 'e', cap: 0.2, exit: 1, percent: 1 }]), [
    { score: 2, trades: 2, averages: [{ cap: 0.2, percent: 5 }, { cap: 0.5, percent: 20 }] },
    { score: 5, trades: 1, averages: [{ cap: 0.2, percent: 8 }, { cap: 0.5, percent: null }] }
  ]);
});

test('results are averaged by what the volume profile said, without older trades', () => {
  const result = (tradeId, rightSide, percent) => ({ tradeId, cap: 0.2, percent, exit: 1, setup: { score: 2, profile: { rightSide, thinAhead: false, tooClose: false } } });
  const results = [result('a', true, 20), result('b', true, 10), result('c', false, -20), { tradeId: 'd', cap: 0.2, exit: 1, percent: 5, setup: { score: 2 } },
    { tradeId: 'e', cap: 0.2, exit: 1, percent: 5, setup: { score: 2, profile: null } }];
  assert.deepEqual(byProfile(results).slice(0, 3), [
    { check: 'rightSide', answer: true, trades: 2, averages: [{ cap: 0.2, percent: 15 }] },
    { check: 'rightSide', answer: false, trades: 1, averages: [{ cap: 0.2, percent: -20 }] },
    { check: 'thinAhead', answer: false, trades: 3, averages: [{ cap: 0.2, percent: 3.3 }] }
  ]);
  assert.deepEqual(byProfile(results.slice(3)), []);
});

test('price ages count each trade once, and older trades without them are left out', () => {
  const result = (tradeId, cap, stock, percent) => ({ tradeId, cap, percent, exit: 1, priceAge: { stock, stockFetched: 1, option: 2, optionFetched: 0 } });
  const { ages, groups } = byPriceAge([result('a', 0.2, 2, 20), result('a', 0.5, 2, 20), result('b', 0.2, 8, -10), { tradeId: 'c', cap: 0.2, exit: 1, percent: 90 }]);
  assert.deepEqual(ages, { stock: [5, 8], stockFetched: [1, 1], option: [2, 2], optionFetched: [0, 0] });
  assert.deepEqual(groups.map(group => [group.old, group.trades, group.averages]), [
    [false, 1, [{ cap: 0.2, percent: 20 }, { cap: 0.5, percent: 20 }]], [true, 1, [{ cap: 0.2, percent: -10 }, { cap: 0.5, percent: null }]]]);
  assert.equal(byPriceAge([{ tradeId: 'c', cap: 0.2, exit: 1, percent: 90 }]), null);
});

test('the store drops repeated results and lets only one copy run', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'day-trading-'));
  t.after(() => rm(folder, { recursive: true }));
  const store = new Store(folder);
  await store.addResult({ tradeId: 'a', cap: 0.2 });
  await store.addResult({ tradeId: 'a', cap: 0.2 });
  await store.addResult({ tradeId: 'old', stop: 0.1 }); // from the rules before FitToFlourish
  assert.equal((await store.results()).length, 1);
  const unlock = await store.lock();
  await assert.rejects(store.lock(), /already running/);
  await unlock();
  await writeFile(join(folder, 'agent.lock'), '999999'); // left behind by a crash
  await (await store.lock())();
  await assert.rejects(readFile(join(folder, 'agent.lock')), /ENOENT/);
});
