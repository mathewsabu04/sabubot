/**
 * Decides whether the bar that just closed is worth asking Claude about.
 *
 * RSI must be turning the same way, and the other reasons must add up to `minScore`:
 * a 9/20 EMA cross, a break of or bounce off a 2-hour level, and a break out of the recent or
 * opening range count 2; a bounce off an EMA and a reversal candle count 1.
 */
import { atr, ema, rsi } from './indicators.mjs';
import { OPEN_MINUTE, easternClock } from './clock.mjs';

export const EMA_LENGTHS = [9, 20, 50, 200];
const RANGE_BARS = 20;
const OPENING_RANGE_MINUTES = 15;
const RSI_TURN = 2;

/** 'up' or 'down' when RSI has moved at least 2 points off its low or high of the last few bars. */
export function rsiTurn(values) {
  const recent = values.slice(-5);
  if (recent.length < 5 || recent.some(value => value === null)) return null;
  const [last, before] = [recent[4], recent[3]];
  if (last > before && last - Math.min(...recent) >= RSI_TURN) return 'up';
  if (last < before && Math.max(...recent) - last >= RSI_TURN) return 'down';
  return null;
}

function candle(prev, bar) {
  const body = Math.abs(bar.c - bar.o);
  const top = bar.h - Math.max(bar.c, bar.o);
  const bottom = Math.min(bar.c, bar.o) - bar.l;
  if (prev.c < prev.o && bar.c > bar.o && bar.c >= prev.o && bar.o <= prev.c) return ['up', 'bullish engulfing candle'];
  if (prev.c > prev.o && bar.c < bar.o && bar.c <= prev.o && bar.o >= prev.c) return ['down', 'bearish engulfing candle'];
  if (body > 0 && bottom >= body * 2 && top <= body) return ['up', 'hammer candle'];
  if (body > 0 && top >= body * 2 && bottom <= body) return ['down', 'shooting star candle'];
  return null;
}

function openingRange(bars, interval) {
  const { date } = easternClock(bars.at(-1).t);
  const first = bars.filter(bar => {
    const clock = easternClock(bar.t);
    return clock.date === date && clock.minutes < OPEN_MINUTE + OPENING_RANGE_MINUTES;
  });
  if (first.length < OPENING_RANGE_MINUTES / interval) return null;
  return { high: Math.max(...first.map(bar => bar.h)), low: Math.min(...first.map(bar => bar.l)), end: first.at(-1).t };
}

/** The chart's indicators plus every reason, up or down, that the last closed bar gives. */
export function readChart(bars, interval, levels) {
  const closes = bars.map(bar => bar.c);
  const emas = Object.fromEntries(EMA_LENGTHS.map(length => [length, ema(closes, length)]));
  const rsis = rsi(closes);
  const size = atr(bars);
  const chart = {
    interval,
    ema: Object.fromEntries(EMA_LENGTHS.map(length => [length, emas[length].at(-1) ?? null])),
    rsi: rsis.slice(-6),
    rsiTurn: rsiTurn(rsis),
    atr: size,
    reasons: []
  };
  if (bars.length < RANGE_BARS + 2 || !size) return chart;
  const [prev, bar] = bars.slice(-2);
  const add = (direction, score, text) => chart.reasons.push({ direction, score, text });
  const margin = size * 0.1;

  const [fast, slow] = [emas[9].slice(-2), emas[20].slice(-2)];
  if (slow[0] !== null) {
    if (fast[0] <= slow[0] && fast[1] > slow[1]) add('up', 2, '9 EMA crossed above the 20 EMA');
    if (fast[0] >= slow[0] && fast[1] < slow[1]) add('down', 2, '9 EMA crossed below the 20 EMA');
  }

  const testLine = (price, name, score, canBreak) => {
    if (canBreak && prev.c <= price && bar.c > price + margin) add('up', score, `closed above ${name}`);
    else if (canBreak && prev.c >= price && bar.c < price - margin) add('down', score, `closed below ${name}`);
    else if (prev.c > price && bar.l <= price + margin && bar.c > price + margin && bar.c > bar.o) add('up', score, `bounced up off ${name}`);
    else if (prev.c < price && bar.h >= price - margin && bar.c < price - margin && bar.c < bar.o) add('down', score, `turned down at ${name}`);
  };
  for (const level of levels) testLine(level.price, `the 2-hour level ${level.price.toFixed(2)} (${level.touches} turns)`, 2, true);
  for (const length of EMA_LENGTHS) {
    if (chart.ema[length] !== null) testLine(chart.ema[length], `the ${length} EMA (${chart.ema[length].toFixed(2)})`, 1, false);
  }

  const range = bars.slice(-RANGE_BARS - 1, -1);
  const [high, low] = [Math.max(...range.map(b => b.h)), Math.min(...range.map(b => b.l))];
  if (bar.c > high + margin) add('up', 2, `broke above the last ${RANGE_BARS} bars' high ${high.toFixed(2)}`);
  if (bar.c < low - margin) add('down', 2, `broke below the last ${RANGE_BARS} bars' low ${low.toFixed(2)}`);

  const opening = openingRange(bars, interval);
  if (opening && prev.t >= opening.end) {
    if (prev.c <= opening.high && bar.c > opening.high + margin) add('up', 2, `broke above the opening range high ${opening.high.toFixed(2)}`);
    if (prev.c >= opening.low && bar.c < opening.low - margin) add('down', 2, `broke below the opening range low ${opening.low.toFixed(2)}`);
  }

  const shape = candle(prev, bar);
  if (shape) add(shape[0], 1, shape[1]);
  return chart;
}

/** The setup on this chart as { direction: 'call' | 'put', score, reasons }, or null. */
export function findSetup(chart, minScore) {
  if (!chart.rsiTurn) return null;
  const agreeing = chart.reasons.filter(reason => reason.direction === chart.rsiTurn);
  const against = chart.reasons.filter(reason => reason.direction !== chart.rsiTurn);
  const total = list => list.reduce((sum, reason) => sum + reason.score, 0);
  const score = total(agreeing);
  if (score < minScore || score <= total(against)) return null;
  const rsiNow = chart.rsi.at(-1).toFixed(0);
  return {
    direction: chart.rsiTurn === 'up' ? 'call' : 'put',
    score,
    reasons: [...agreeing.map(reason => reason.text), `RSI turning ${chart.rsiTurn} (${rsiNow})`]
  };
}
