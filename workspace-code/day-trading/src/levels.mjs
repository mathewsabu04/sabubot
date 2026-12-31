/** Support and resistance from the 2-hour chart: prices where it turned, grouped when close together. */
import { atr } from './indicators.mjs';

const SIDE = 2; // a turn is higher (or lower) than the two bars on each side

export function findLevels(bars, { max = 12 } = {}) {
  const size = atr(bars, 50);
  if (!size) return [];
  const turns = [];
  for (let i = SIDE; i < bars.length - SIDE; i += 1) {
    const around = [...bars.slice(i - SIDE, i), ...bars.slice(i + 1, i + SIDE + 1)];
    if (around.every(bar => bar.h < bars[i].h)) turns.push({ price: bars[i].h, t: bars[i].t });
    if (around.every(bar => bar.l > bars[i].l)) turns.push({ price: bars[i].l, t: bars[i].t });
  }
  turns.sort((a, b) => a.price - b.price);
  const groups = [];
  for (const turn of turns) {
    const group = groups.at(-1);
    if (group && turn.price - group[0].price <= size * 0.5) group.push(turn);
    else groups.push([turn]);
  }
  const price = bars.at(-1).c;
  const levels = groups.map(group => ({
    price: Number((group.reduce((sum, turn) => sum + turn.price, 0) / group.length).toFixed(2)),
    touches: group.length,
    lastTouch: Math.max(...group.map(turn => turn.t))
  }));
  // Keep the ones near the price; far away levels can't matter today.
  return levels
    .sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))
    .slice(0, max)
    .sort((a, b) => a.price - b.price);
}
