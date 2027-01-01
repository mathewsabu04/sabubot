import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MinuteBars, aggregate, finished } from '../src/bars.mjs';
import { MINUTE, session } from '../src/clock.mjs';
import { atrLines, busiestPrice, ema, rsi, volumeRsi } from '../src/indicators.mjs';
import { findLevels } from '../src/levels.mjs';
import { findSetup, marketDirection, nextTarget, readChart, readTrend, roomProblem } from '../src/setups.mjs';
import { lastSwing, readProfile } from '../src/profile.mjs';
import { at } from './helpers/fake-market.mjs';

const day = '2027-01-05';
const bar = (t, o, h, l, c, v = null) => ({ t, o, h, l, c, v });

test('session knows holidays, early closes and both clock changes', () => {
  assert.equal(session(at('2027-01-01', '10:00')).phase, 'closed');
  assert.equal(session(at('2027-07-06', '09:29')).phase, 'before');
  assert.equal(session(at('2027-01-05', '09:30')).phase, 'open');
  assert.equal(session(at('2026-11-27', '13:00')).phase, 'after');
  assert.throws(() => session(at('2027-01-05', '10:00') + 366 * 86_400_000), /holiday calendar/);
});

test('ema and rsi match hand-worked values', () => {
  assert.deepEqual(ema([1, 2, 3, 4, 8], 3), [null, null, 2, 3, 5.5]);
  // Wilder's published example closes; RSI(14) starts near 70.5 and then 66.2.
  const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.00];
  const values = rsi(closes);
  assert.equal(values[13], null);
  assert.ok(Math.abs(values[14] - 70.46) < 0.1);
  assert.ok(Math.abs(values[15] - 66.25) < 0.1);
  assert.equal(rsi(Array(20).fill(5)).at(-1), 50);
});

test('2-hour bars start at 9:30, and the last one ends at the close', () => {
  const open = at(day, '09:30');
  const minutes = Array.from({ length: 390 }, (_, i) => bar(open + i * MINUTE, i, i + 1, i - 1, i));
  const two = aggregate(minutes, 120);
  assert.deepEqual(two.map(b => (b.t - open) / MINUTE), [0, 120, 240, 360]);
  assert.deepEqual([two[0].o, two[0].h, two[0].l, two[0].c], [0, 120, -1, 119]);
  assert.equal(finished(two, 120, at(day, '15:59')).length, 3);
  assert.equal(finished(two, 120, at(day, '16:00')).length, 4);
});

test('live bars are replaced by Robinhood bars, and holes are counted', () => {
  const open = at(day, '09:30');
  const bars = new MinuteBars();
  bars.addQuote(10, open + 1000);
  bars.addQuote(12, open + 30_000);
  bars.addQuote(11, open + 59_000);
  bars.addQuote(11, open + 2 * MINUTE + 1000);
  assert.deepEqual(bars.closed(day, open + MINUTE), [bar(open, 10, 12, 10, 11)]);
  assert.equal(bars.missing(day, open + 3 * MINUTE), 1);
  bars.addOfficial([bar(open, 10, 13, 9, 11), bar(open + MINUTE, 11, 11, 11, 11)]);
  assert.equal(bars.missing(day, open + 3 * MINUTE), 0);
  assert.equal(bars.closed(day, open + 3 * MINUTE)[0].h, 13);
});

test('volume adds up only when every part of a bar has it', () => {
  const open = at(day, '09:30');
  const minutes = [10, 20, null, 5].map((v, i) => bar(open + i * MINUTE, 1, 1, 1, 1, v));
  assert.deepEqual(aggregate(minutes, 2).map(item => item.v), [30, null]);
});

test('Volume RSI follows volume, not price size', () => {
  const run = colors => volumeRsi(colors.map((up, i) => bar(i, 100, 101, 99, up ? 100.01 : 99, 1000)));
  assert.equal(run(Array(30).fill(true)).at(-1), 100);
  assert.equal(run(Array(30).fill(false)).at(-1), 0);
  const mixed = run(Array.from({ length: 60 }, (_, i) => i % 2 === 0));
  assert.equal(mixed.length, 60);
  assert.equal(mixed[16], null);
  assert.ok(Math.abs(mixed.at(-1) - 50) < 5);
  // Equal closes count as buying, as in the original script.
  assert.equal(volumeRsi(Array.from({ length: 30 }, (_, i) => bar(i, 100, 101, 99, 100, 10))).at(-1), 100);
});

test('ATR lines sit around yesterday\'s close', () => {
  const lines = atrLines(Array.from({ length: 30 }, (_, i) => bar(i, 200, 205, 195, 200)));
  assert.equal(lines.atr, 10);
  assert.deepEqual([lines.lowerTrigger, lines.upperTrigger], [197.64, 202.36]);
  assert.deepEqual(lines.targets, [190, 193.82, 197.64, 202.36, 206.18, 210]);
});

test('the busiest price is where most volume traded', () => {
  const price = busiestPrice([bar(0, 100, 101, 100, 101, 10), bar(1, 105, 105.5, 105, 105, 900), bar(2, 110, 112, 110, 111, 10)]);
  assert.ok(price > 104.9 && price < 105.6);
});

test('the last major swing is the one price has since moved far away from', () => {
  const run = closes => closes.map((c, i) => bar(i, c, c, c, c));
  assert.equal(lastSwing(run([100, 101, 100, 101]), 5), null);
  assert.equal(lastSwing([], 5), null);
  const low = lastSwing(run([110, 104, 100, 103, 108, 106, 109]), 5);
  assert.deepEqual([low.t, low.price, low.side], [2, 100, 'low']); // the dip from 108 to 106 is too small to count
  const high = lastSwing(run([110, 104, 100, 103, 108, 106, 109, 103]), 5);
  assert.deepEqual([high.t, high.price, high.side], [6, 109, 'high']);
});

for (const direction of ['up', 'down']) {
  test(`${direction}: the anchored profile finds the busiest price, the next busy one and the thin stretch`, () => {
    const mirror = price => (direction === 'up' ? price : 200 - price);
    const flat = (t, c, v) => bar(t, mirror(c), mirror(c) + 0.1, mirror(c) - 0.1, mirror(c), v);
    // The swing is at 1. Busy at 100 and 108, little traded in between.
    const closes = [[104, 9000], [95, 10], [100, 1000], [108, 700], [104, 50], [101, 50], [101.5, null]];
    const bars = closes.map(([c, v], i) => flat(i, c, v));
    const read = (price, stopAt) => readProfile({ twoHour: bars, bars, dayMove: 4, direction, price: mirror(price), stopAt: mirror(stopAt), minRewardToRisk: 2 });
    const found = read(101.5, 101);
    assert.equal(found.from, 1);
    assert.ok(Math.abs(found.busiest - mirror(100)) < 0.6 && Math.abs(found.nextBusy - mirror(108)) < 0.6);
    assert.deepEqual([found.rightSide, found.thinAhead, found.tooClose], [true, true, false]);
    assert.equal(read(101.5, 96).tooClose, true);
    assert.equal(read(98, 97).rightSide, false);
    const beyondAll = read(109, 108);
    assert.deepEqual([beyondAll.nextBusy, beyondAll.thinAhead, beyondAll.tooClose], [null, false, false]);
    assert.equal(readProfile({ twoHour: bars, bars: bars.map(item => ({ ...item, v: null })), dayMove: 4, direction, price: 100, stopAt: 99, minRewardToRisk: 2 }), null);
  });
}

test('a key level needs two separate visits, and one candle handing over to the next is one visit', () => {
  const two = closes => closes.slice(1).map((c, i) => bar(i, closes[i], Math.max(c, closes[i]) + 0.1, Math.min(c, closes[i]) - 0.1, c));
  const once = findLevels(two([100, 101, 104, 102, 100, 101, 102, 101, 100, 100.5]));
  assert.ok(!once.some(level => level.price > 103));
  const twice = findLevels(two([100, 101, 104, 102, 100, 101, 104.1, 102, 100, 101, 102]));
  const top = twice.find(level => level.price > 103);
  assert.equal(top.touches, 2);
  assert.ok(Math.abs(top.price - 104.05) < 0.03);
});

test('the 2-hour trend needs the EMAs and the price to agree', () => {
  const run = closes => readTrend(closes.map((c, i) => bar(i, c, c, c, c))).direction;
  const rising = Array.from({ length: 40 }, (_, i) => 100 + i);
  assert.equal(run(rising), 'up');
  assert.equal(run(rising.map(c => 300 - c)), 'down');
  assert.equal(run([...rising, 110]), 'mixed');
});

// A quiet yesterday around 100, then today's closes. `flip` mirrors prices around 100 for puts.
function chartOf(closes, { flip = false, levels = [], trend = 'mixed', gap = 0, volumeUpTo = Infinity, wick = 0.1, rising = false } = {}) {
  const mirror = price => (flip ? 200 - price : price);
  const bars = [];
  const add = (t, o, c) => {
    const [x, y] = [mirror(o), mirror(c)];
    bars.push(bar(t, x, Math.max(x, y) + wick, Math.min(x, y) - wick, y, 1000));
  };
  for (const date of ['2026-12-31', '2027-01-04']) {
    const open = at(date, '09:30');
    for (let i = 0; i < 78; i += 1) {
      if (rising) add(open + i * 5 * MINUTE, 99 + i * 0.01, 99 + (i + 1) * 0.01);
      else add(open + i * 5 * MINUTE, 100 + (i % 2 ? 0.2 : 0), 100 + (i % 2 ? 0 : 0.2));
    }
  }
  let last = (rising ? 99.78 : 100) + gap;
  closes.forEach((c, i) => { add(at(day, '09:30') + i * 5 * MINUTE, last, c); last = c; });
  bars.forEach((item, i) => { if (i >= 156 + volumeUpTo) item.v = null; });
  const direction = trend === 'mixed' || !flip ? trend : { up: 'down', down: 'up' }[trend];
  return readChart(bars, { levels: levels.map(price => ({ price: mirror(price), touches: 2 })), lines: null, trend: { direction } });
}
const names = chart => ['up', 'down'].flatMap(side => chart.sides[side].setups.map(setup => `${side}: ${setup.name}`));
const rules = { minReasons: 3 };

for (const flip of [false, true]) {
  const side = flip ? 'down' : 'up';
  const setupsOf = (closes, options) => names(chartOf(closes, { flip, ...options }));
  test(`${side}: the opening range uses bodies, and the candle must close past it`, () => {
    // The third candle's body tops out at 100.3; its wick reaches 100.6.
    assert.deepEqual(setupsOf([100.2, 100, 100.3, 100.2, 100.55], { wick: 0.3 }).filter(name => /opening/.test(name)), [`${side}: opening range breakout`]);
    assert.deepEqual(setupsOf([100.2, 100, 100.3, 100.1, 100.3], { wick: 0.3 }).filter(name => /opening/.test(name)), []);
    const chart = chartOf([100.2, 100, 100.3, 100.2, 100.55], { flip, wick: 0.3 });
    assert.ok(Math.abs(chart.sides[side].setups[0].stopAt - (flip ? 99.7 : 100.3)) < 1e-9);
  });
  test(`${side}: an oversized candle is not a breakout`, () => {
    assert.deepEqual(setupsOf([100.2, 100, 100.3, 100.2, 101.5]), []);
  });
  test(`${side}: two matching turns with a push between them, then a close past the push`, () => {
    const found = setupsOf([100.1, 99.7, 99.3, 99, 99.3, 99.6, 99.8, 99.5, 99.2, 99.02, 99.3, 99.6, 99.95]);
    assert.ok(found.includes(`${side}: double ${flip ? 'top' : 'bottom'}`), found.join());
    const uneven = setupsOf([100.1, 99.7, 99.3, 99, 99.3, 99.6, 99.8, 99.5, 99.3, 99.2, 99.4, 99.6, 99.95]);
    assert.ok(!uneven.some(name => /double/.test(name)), uneven.join());
  });
  test(`${side}: a key level can break or hold`, () => {
    assert.ok(setupsOf([100.1, 100, 100.2, 100.1, 100.4], { levels: [100.3] }).includes(`${side}: key level break`));
    assert.ok(setupsOf([100.3, 100.2, 100.1, 100.2], { levels: [100], wick: 0.12 }).includes(`${side}: key level hold`));
  });
  test(`${side}: a gap counts only with the EMAs and a strong Volume RSI`, () => {
    assert.ok(setupsOf([100.7], { gap: 0.6, rising: true }).includes(`${side}: gap at the open`));
    assert.ok(!setupsOf([100.7], { gap: 0.6 }).includes(`${side}: gap at the open`));
  });
  test(`${side}: a setup needs 3 reasons`, () => {
    const chart = chartOf([100.2, 100, 100.3, 100.2, 100.55], { flip });
    assert.equal(findSetup(chart, side, rules).direction, flip ? 'put' : 'call');
    assert.equal(findSetup(chart, flip ? 'up' : 'down', rules), null);
    chart.sides[side].setups = chart.sides[side].setups.slice(0, 1);
    chart.sides[side].reasons = chart.sides[side].reasons.slice(0, 2);
    assert.equal(findSetup(chart, side, rules).score, 3);
    chart.sides[side].reasons.pop();
    assert.equal(findSetup(chart, side, rules), null);
  });
}

test('volume that is too old is not used', () => {
  const closes = Array.from({ length: 12 }, (_, i) => 100 + (i % 2) * 0.2);
  assert.equal(chartOf(closes, { volumeUpTo: 6 }).volume.barsOld, 6);
  assert.notEqual(chartOf(closes, { volumeUpTo: 6 }).volume.rsi, null);
  assert.equal(chartOf(closes, { volumeUpTo: 5 }).volume.rsi, null);
});

test('there must be twice as much room to the next level as to the stop', () => {
  const levels = [{ price: 98 }, { price: 103 }];
  const lines = { targets: [99, 102] };
  assert.equal(nextTarget('up', 100, levels, lines), 102);
  assert.equal(nextTarget('down', 100, levels, lines), 99);
  assert.equal(nextTarget('up', 104, levels, lines), null);
  const room = (price, stopAt, target) => roomProblem({ direction: 'up', price, stopAt, target, minRewardToRisk: 2 });
  assert.equal(room(100, 99, 102), null);
  assert.equal(room(100, 99, null), null);
  assert.match(room(100, 98.9, 102), /1\.8 times/);
  assert.match(room(98, 99, 102), /back past/);
  assert.match(room(102.5, 99, 102), /already reached/);
});

test('the market is up or down only when everything agrees', () => {
  const run = (days, trend = 'mixed') => marketDirection(days.map(([close, open, price]) => ({ close, open, price })), { direction: trend });
  assert.equal(run([[100, 101, 102]]), 'up');
  assert.equal(run([[100, 101, 102]], 'up'), 'up');
  assert.equal(run([[100, 99, 98]]), 'down');
  assert.equal(run([[100, 97, 99]]), 'mixed', 'a bounce on a down day is not a reason to buy calls');
  assert.equal(run([[100, 103, 101]]), 'mixed', 'a fading gap is not up');
  assert.equal(run([[100, 101, 102]], 'down'), 'mixed');
  assert.equal(run([[100, 99, 98]], 'up'), 'mixed');
  assert.equal(run([[100, 101, 102], [50, 49, 48]]), 'mixed', 'the stock and SPY must agree');
});
