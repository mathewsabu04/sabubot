import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Agent } from '../src/agent.mjs';
import { easternClock } from '../src/clock.mjs';
import { recap } from '../src/recap.mjs';
import { Store } from '../src/store.mjs';
import { FakeFeed, at } from './helpers/fake-market.mjs';

const date = '2027-01-05';
const config = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
const agree = async input => ({ decision: JSON.parse(input).flagged.direction, reason: 'test' });

async function setUp(t, { judge = agree, settings = {}, ...feedOptions } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'day-trading-'));
  t.after(() => rm(folder, { recursive: true }));
  const store = new Store(folder);
  const feed = new FakeFeed({ symbols: config.symbols, date, ...feedOptions });
  return { store, feed, agent: new Agent({ feed, judge, store, config: { ...config, ...settings } }) };
}

async function play({ agent, feed }, from, to, seconds = 5) {
  let status;
  for (let now = at(date, from); now <= at(date, to); now += seconds * 1000) {
    feed.now = now;
    status = await agent.tick(now);
    await agent.settle();
    if (status === 'done') break;
  }
  return status;
}

test('a whole simulated day: setups, entries, exits and a recap', async t => {
  const world = await setUp(t);
  const status = await play(world, '09:20', '16:10');
  assert.equal(status, 'done');
  const events = await world.store.events(date);
  const results = await world.store.results();
  const kinds = kind => events.filter(event => event.kind === kind);
  assert.ok(kinds('setup').length > 0, 'found setups');
  assert.ok(kinds('buy').length > 0, 'opened paper trades');
  assert.deepEqual(kinds('problem'), []);
  assert.equal(results.length, kinds('buy').length * 3, 'every trade ends for all three caps');
  for (const result of results) {
    assert.ok(result.exit !== null && result.closedAt > result.openedAt);
    assert.ok(easternClock(result.openedAt).minutes >= 9 * 60 + 35 && easternClock(result.openedAt).minutes < 15 * 60 + 31);
    assert.ok(easternClock(result.closedAt).minutes <= 15 * 60 + 55);
    if (result.why === 'target') assert.ok(Math.abs(result.percent - 20) < 0.5);
    if (result.why === 'loss cap') assert.ok(result.percent <= -result.cap * 100 + 0.5);
    // A chart stop is only noticed when a 5-minute candle has just closed.
    if (result.why === 'chart stop') assert.ok(easternClock(result.closedAt).minutes % 5 === 0);
  }
  assert.ok(results.some(result => result.why === 'chart stop') && results.some(result => result.why === 'target'));
  assert.deepEqual((await world.store.loadState()).trades, []);
  assert.match(await recap(world.store, date), /20% .*\n30% .*\n50% /);
  assert.match(await recap(world.store, date, at(date, '16:10')), /Watched the whole time/);
  if (process.env.SHOW_RECAP) console.log(events.map(e => e.text).join('\n'), '\n', await recap(world.store, date));
});

test('skips and failed answers never open a trade', async t => {
  let turn = 0;
  const world = await setUp(t, { judge: async () => {
    turn += 1;
    if (turn % 2) throw new Error('offline');
    return { decision: 'skip', reason: 'choppy' };
  } });
  await play(world, '09:25', '15:30', 20);
  assert.ok(turn > 1);
  assert.deepEqual(await world.store.results(), []);
  assert.equal((await world.store.events(date)).filter(event => event.kind === 'buy').length, 0);
});

test('nothing is ever bought against the market', async t => {
  const asked = [];
  const world = await setUp(t, { settings: { dailyLossLimit: 10_000 }, judge: async input => {
    const question = JSON.parse(input);
    const open = symbol => world.feed.minutes.get(symbol).find(bar => bar.t === at(date, '09:30')).o;
    const up = question.flagged.direction === 'call';
    for (const symbol of ['SPY', question.symbol]) assert.equal(world.feed.price(symbol) > open(symbol), up);
    assert.notEqual(question.twoHour.trend, up ? 'down' : 'up');
    asked.push(question);
    return { decision: question.flagged.direction, reason: 'r' };
  } });
  await play(world, '09:25', '15:30', 20);
  const events = await world.store.events(date);
  assert.ok(asked.length > 0);
  assert.ok(!events.some(event => /skipped, /.test(event.text)));
  assert.ok(events.some(event => /passed over: the market is/.test(event.text)));
});

test('an answer against the setup opens nothing', async t => {
  const world = await setUp(t, { judge: async input => ({ decision: JSON.parse(input).flagged.direction === 'call' ? 'put' : 'call', reason: 'r' }) });
  await play(world, '09:25', '14:00', 20);
  const events = await world.store.events(date);
  assert.ok(events.some(event => /so no trade/.test(event.text)));
  assert.ok(!events.some(event => event.kind === 'buy'));
});

test('the daily loss limit ends new trades for the day', async t => {
  const world = await setUp(t);
  await world.store.addResult({ tradeId: 'earlier', cap: 0.5, exit: 1, why: 'loss cap', dollars: -80, percent: -44, openedAt: at(date, '09:36') });
  await play(world, '09:25', '15:00', 20);
  const events = await world.store.events(date);
  assert.ok(events.some(event => /Down \$80\.00 today, past the \$75 daily limit/.test(event.text)));
  assert.ok(!events.some(event => ['setup', 'buy'].includes(event.kind)));
});

test('starting late waits for the missing minutes before looking for setups', async t => {
  const world = await setUp(t);
  await play(world, '10:30', '10:50');
  const events = await world.store.events(date);
  assert.ok(events.some(event => /without a price today/.test(event.text)));
  assert.ok(!events.some(event => event.kind === 'setup'));
  await play(world, '10:51', '15:00');
  assert.ok((await world.store.events(date)).some(event => event.kind === 'setup'));
});

async function untilTrade(world) {
  for (let now = at(date, '09:25'); now < at(date, '15:30'); now += 5000) {
    world.feed.now = now;
    await world.agent.tick(now);
    await world.agent.settle();
    if (world.agent.state.trades.length) return now;
  }
  throw new Error('no trade opened');
}

test('a restart keeps watching the open trade, even when price history is down', async t => {
  const world = await setUp(t);
  const now = await untilTrade(world);
  const [trade] = world.agent.state.trades;
  const second = new Agent({ feed: world.feed, judge: agree, store: world.store, config });
  world.feed.failing.add('bars');
  world.feed.now = now + 5000;
  world.feed.optionQuotes = async ids => new Map(ids.map(id => [id, { bid: 0.2, ask: 0.21, delta: 0.1, at: world.feed.now }]));
  await assert.rejects(second.tick(now + 5000), /bars is down/);
  const results = (await world.store.results()).filter(result => result.tradeId === trade.id);
  assert.deepEqual(results.map(r => [r.tradeId, r.why, r.late]), [0, 1, 2].map(() => [trade.id, 'loss cap', true]));
});

test('a trade nobody could price is recorded without a result', async t => {
  const world = await setUp(t);
  await untilTrade(world);
  const next = new Agent({ feed: world.feed, judge: agree, store: world.store, config });
  world.feed.now = at('2027-01-06', '08:00');
  await next.tick(world.feed.now);
  const results = await world.store.results();
  assert.ok(results.length > 0);
  assert.ok(results.every(result => result.exit === null || result.why !== undefined));
  assert.ok(results.some(result => result.exit === null && /wasn't running/.test(result.why)));
});

test('a price outage is reported once, not every few seconds', async t => {
  const world = await setUp(t);
  await play(world, '09:25', '10:00');
  world.feed.failing.add('quotes');
  await play(world, '10:01', '10:05');
  const outages = (await world.store.events(date)).filter(event => /Couldn't read stock prices/.test(event.text));
  assert.equal(outages.length, 1);
});
