/**
 * Key levels from the 2-hour chart: prices where candle bodies turned, plus the tips of long wicks,
 * grouped when close together. A level needs at least two separate visits.
 */
import { atr } from './indicators.mjs';

const SIDE = 2; // a turn is at least as high (or low) as the two bars on each side

export const bodyTop = bar => Math.max(bar.o, bar.c);
export const bodyBottom = bar => Math.min(bar.o, bar.c);

/** Positions where candle bodies turned: 'top' or 'bottom'. The newest bars are compared with what is there. */
export function bodyTurns(bars, side) {
  const out = [];
  for (let i = SIDE; i < bars.length - 1; i += 1) {
    const around = [...bars.slice(i - SIDE, i), ...bars.slice(i + 1, i + SIDE + 1)];
    if (side === 'top' ? around.every(bar => bodyTop(bar) <= bodyTop(bars[i])) : around.every(bar => bodyBottom(bar) >= bodyBottom(bars[i]))) out.push(i);
  }
  return out;
}

export function findLevels(bars, { max = 12 } = {}) {
  const size = atr(bars, 50);
  if (!size) return [];
  const points = [];
  for (const [side, edge] of [['top', bodyTop], ['bottom', bodyBottom]]) {
    for (const i of bodyTurns(bars, side)) points.push({ i, price: edge(bars[i]) });
  }
  bars.forEach((bar, i) => {
    const body = Math.max(Math.abs(bar.c - bar.o), size * 0.25);
    if (bar.h - bodyTop(bar) >= body * 2) points.push({ i, price: bar.h });
    if (bodyBottom(bar) - bar.l >= body * 2) points.push({ i, price: bar.l });
  });
  points.sort((a, b) => a.price - b.price);
  const groups = [];
  for (const point of points) {
    const group = groups.at(-1);
    if (group && point.price - group[0].price <= size * 0.25) group.push(point);
    else groups.push([point]);
  }
  // Bars next to each other are one visit: one candle's close is the next one's open.
  const visits = group => group.map(point => point.i).sort((a, b) => a - b).filter((i, n, all) => n === 0 || i - all[n - 1] > SIDE).length;
  const price = bars.at(-1).c;
  return groups.map(group => ({
    price: Number((group.reduce((sum, point) => sum + point.price, 0) / group.length).toFixed(2)),
    touches: visits(group)
  })).filter(level => level.touches >= 2)
    // Keep the ones near the price; far away levels can't matter today.
    .sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))
    .slice(0, max)
    .sort((a, b) => a.price - b.price);
}
