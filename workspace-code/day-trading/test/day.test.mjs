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
  return { store, feed, agent: new Agent({ feed, judge, store, config: { ...config, ...settings }, clock: () => feed.now }) };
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
  const world = await setUp(t, { settings: { dailyLossLimit: 10_000 } });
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
    assert.ok(easternClock(result.openedAt).minutes >= 9 * 60 + 34 && easternClock(result.openedAt).minutes < 15 * 60 + 31);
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

/** Seconds from a moment to the end of its 5-minute candle. */
const leftInCandle = ms => 300 - (ms / 1000) % 300;

/** Runs until Claude has said yes or a trade is open, then holds the price just back inside the level. */
async function fallBack(world, ready) {
  let flagged = null;
  world.agent.judge = async input => { flagged = JSON.parse(input); return { decision: flagged.flagged.direction, reason: 'r' }; };
  for (let now = at(date, '09:25'); now < at(date, '15:30'); now += 5000) {
    world.feed.now = now;
    await world.agent.tick(now);
    await world.agent.settle();
    if (!flagged || !ready()) continue;
    assert.ok(leftInCandle(now) <= 60);
    const inside = flagged.flagged.stopAt + (flagged.flagged.direction === 'call' ? -0.05 : 0.05);
    const quotes = world.feed.quotes.bind(world.feed);
    world.feed.quotes = async symbols => (await quotes(symbols)).map(quote => (quote.symbol === flagged.symbol ? { ...quote, price: inside } : quote));
    const end = now + leftInCandle(now) * 1000;
    for (let later = now + 5000; later <= end + 10_000; later += 5000) {
      world.feed.now = later;
      await world.agent.tick(later);
      await world.agent.settle();
    }
    return { flagged, end };
  }
  throw new Error('no setup');
}

test('it buys in the last 15 seconds of the candle, after asking Claude during the last minute', async t => {
  const world = await setUp(t);
  await play(world, '09:25', '15:30');
  const events = await world.store.events(date);
  const early = events.filter(event => event.kind === 'buy' && /before the candle closes/.test(event.text));
  assert.ok(early.length > 0);
  for (const event of early) assert.ok(leftInCandle(event.at) <= 15);
  for (const event of events.filter(({ kind }) => kind === 'setup')) assert.ok(leftInCandle(event.at) <= 60 || leftInCandle(event.at) === 300);
});

test('every trade records the anchored volume profile, and Claude never sees it', async t => {
  const asked = [];
  const world = await setUp(t, { judge: input => { asked.push(input); return agree(input); } });
  await play(world, '09:20', '12:00', 10);
  await play(world, '15:50', '16:10', 10);
  const results = await world.store.results();
  assert.ok(results.length > 0 && results.every(result => result.setup.profile.busiest > 0 && result.setup.profile.from < at(date, '09:30')));
  assert.ok(asked.length > 0 && !asked.some(input => /profile|nextBusy|rightSide/.test(input)));
  assert.match(await recap(world.store, date), /recorded only, it changed no trade/);
});

test('every buy records how old its prices really were, counting the time spent reading them', async t => {
  const world = await setUp(t);
  const { feed } = world;
  const [quotes, optionQuotes] = [feed.quotes.bind(feed), feed.optionQuotes.bind(feed)];
  // Stock trades are 2 seconds old when fetched, and option quotes 3 seconds old after a 4-second wait.
  feed.quotes = async symbols => (await quotes(symbols)).map(quote => ({ ...quote, at: quote.at - 2000 }));
  feed.optionQuotes = async ids => {
    const found = await optionQuotes(ids);
    feed.now += 4000;
    return new Map([...found].map(([id, quote]) => [id, { ...quote, at: feed.now - 3000 }]));
  };
  await play(world, '09:20', '12:00', 10);
  const buys = (await world.store.events(date)).filter(event => event.kind === 'buy');
  assert.ok(buys.length > 0);
  // Several stocks can be bought in one look, so later ones have waited longer.
  assert.deepEqual(buys[0].priceAge, { stock: 6, stockFetched: 4, option: 3, optionFetched: 0 });
  const results = await world.store.results();
  assert.ok(results.length > 0 && results.every(result => result.priceAge.stock >= 6));
  assert.match(await recap(world.store, date), /Stock price more than 5 seconds old, /);
});

test('same-day contracts first, the next day late or when they fail, and half size before 10:00', async t => {
  const buys = async (options, change = () => {}) => {
    const world = await setUp(t, options);
    change(world.feed);
    await play(world, '09:25', '15:30', 15);
    const results = (await world.store.results()).filter(result => result.cap === 0.5);
    for (const result of results) assert.equal(result.size, easternClock(result.openedAt).minutes < 600 ? 1 : 2);
    return results.map(result => [easternClock(result.openedAt).minutes, result.expiration]);
  };
  const lowVolume = feed => {
    const quotes = feed.optionQuotes.bind(feed);
    feed.optionQuotes = async ids => new Map([...await quotes(ids)].map(([id, quote]) => [id, id.endsWith(date) ? { ...quote, volume: 10 } : quote]));
  };
  const late = { settings: { contracts: { ...config.contracts, sameDayUntilMinutesBeforeClose: 390 } } };
  // Seed 2 trades before and after 10:00, seed 6 after 3:00 PM.
  const [morning, afternoon, thin, nextDay] = await Promise.all([buys({ seed: 2 }), buys({ seed: 6 }), buys({}, lowVolume), buys(late)]);
  assert.ok(morning.some(([minutes]) => minutes < 600) && morning.some(([minutes]) => minutes >= 600));
  assert.ok(afternoon.some(([minutes]) => minutes >= 14 * 60));
  for (const [minutes, expiration] of [...morning, ...afternoon]) assert.equal(expiration, minutes < 14 * 60 ? date : '2027-01-06');
  for (const list of [thin, nextDay]) assert.ok(list.length > 0 && list.every(([, expiration]) => expiration === '2027-01-06'));
});

test('never more than 3 trades at once, even when all seven stocks set up together', async t => {
  const world = await setUp(t);
  let most = 0;
  for (let now = at(date, '09:25'); now < at(date, '13:00'); now += 15_000) {
    world.feed.now = now;
    await world.agent.tick(now);
    await world.agent.settle();
    most = Math.max(most, world.agent.state.trades.length);
  }
  assert.equal(config.symbols.length, 7);
  assert.equal(most, config.maxOpenTrades);
});

test('on a day without same-day contracts it uses the next expiration, and asks for it once', async t => {
  const world = await setUp(t);
  const contracts = world.feed.contracts.bind(world.feed);
  world.feed.contracts = (symbol, type, price) => contracts(symbol, type, price, 1);
  const asked = [];
  const quotes = world.feed.optionQuotes.bind(world.feed);
  world.feed.optionQuotes = async ids => {
    asked.push(`${world.feed.now} ${ids}`);
    return new Map([...await quotes(ids)].map(([id, quote]) => [id, { ...quote, volume: 10 }]));
  };
  await play(world, '09:25', '11:00', 15);
  assert.ok(asked.length > 0);
  assert.equal(new Set(asked).size, asked.length);
  const skips = (await world.store.events(date)).filter(event => event.kind === 'skip');
  assert.ok(skips.length > 0 && skips.every(event => /expiring 2027-01-06: only 10/.test(event.text)));
});

test('a candle that falls back before the buy opens nothing', async t => {
  const world = await setUp(t, { symbols: ['SPY'], settings: { symbols: ['SPY'] } });
  await fallBack(world, () => true);
  const events = await world.store.events(date);
  assert.ok(events.some(event => /didn't finish as a/.test(event.text)));
  assert.ok(!events.some(event => event.kind === 'buy'));
});

test('a candle that falls back right after the buy is sold as soon as it closes', async t => {
  const world = await setUp(t, { symbols: ['SPY'], settings: { symbols: ['SPY'] } });
  const { end } = await fallBack(world, () => world.agent.state.trades.length > 0);
  const results = await world.store.results();
  assert.deepEqual(results.map(result => result.why), Array(3).fill('chart stop'));
  for (const result of results) assert.ok(result.openedAt < end && result.closedAt > end && result.closedAt <= end + 10_000);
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
  const world = await setUp(t, { seed: 11 });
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
