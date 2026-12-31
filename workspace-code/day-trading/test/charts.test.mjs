import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MinuteBars, aggregate, finished } from '../src/bars.mjs';
import { MINUTE, session } from '../src/clock.mjs';
import { atr, ema, rsi } from '../src/indicators.mjs';
import { findLevels } from '../src/levels.mjs';
import { findSetup, readChart, rsiTurn } from '../src/setups.mjs';
import { at } from './helpers/fake-market.mjs';

const day = '2027-01-05';
const bar = (t, o, h, l, c) => ({ t, o, h, l, c });
const flat = (count, price, start = at(day, '09:30') - count * MINUTE) =>
  Array.from({ length: count }, (_, i) => bar(start + i * MINUTE, price, price + 0.1, price - 0.1, price + (i % 2 ? 0.02 : -0.02)));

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

test('2-hour turns at the same price become one level', () => {
  const start = at('2026-12-01', '09:30');
  const highs = [100, 101, 104, 101, 100, 101, 104.1, 101, 100, 100.5, 100.2];
  const levels = findLevels(highs.map((h, i) => bar(start + i * 120 * MINUTE, h - 1, h, h - 2, h - 1)));
  const top = levels.find(level => level.price > 103);
  assert.equal(top.touches, 2);
  assert.ok(Math.abs(top.price - 104.05) < 0.01);
});

test('rsiTurn needs a real move in one direction', () => {
  assert.equal(rsiTurn([40, 38, 37, 39, 42]), 'up');
  assert.equal(rsiTurn([60, 62, 61, 58, 55]), 'down');
  assert.equal(rsiTurn([50, 50.2, 50, 50.1, 50.3]), null);
  assert.equal(rsiTurn([null, 1, 2, 3, 9]), null);
});

test('a break above a 2-hour level with RSI rising is a call setup; the mirror is a put', () => {
  const bars = flat(210, 100);
  const next = bars.at(-1).t + MINUTE;
  const level = [{ price: 100.3, touches: 3 }];
  const up = readChart([...bars, bar(next, 100, 100.8, 100, 100.7)], 1, level);
  assert.ok(up.atr > 0);
  const setup = findSetup(up, 3);
  assert.equal(setup.direction, 'call');
  assert.ok(setup.reasons.some(text => text.includes('closed above the 2-hour level 100.30')));
  const down = readChart([...bars, bar(next, 100, 100, 99.2, 99.3)], 1, [{ price: 99.7, touches: 3 }]);
  assert.equal(findSetup(down, 3).direction, 'put');
});

test('a quiet chart gives no setup', () => {
  const bars = flat(230, 100);
  assert.equal(findSetup(readChart(bars, 1, []), 3), null);
  assert.ok(atr(bars) > 0);
});
