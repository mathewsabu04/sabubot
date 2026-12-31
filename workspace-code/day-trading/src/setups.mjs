/**
 * FitToFlourish's method on the 5-minute chart. A closed candle must give one of his setups, and
 * at least 2 reasons must agree (`minReasons`). Trades only follow the market's direction, which is Mathew's rule.
 * README.md lists which numbers are the trader's and which are ours.
 */
import { atr, busiestPrice, ema, volumeRsi } from './indicators.mjs';
import { bodyBottom, bodyTop, bodyTurns } from './levels.mjs';
import { easternClock } from './clock.mjs';

export const EMA_LENGTHS = [9, 20, 50, 100, 200];
const RECENT = 20; // bars that say what a normal candle is
const RANGE_BARS = 3; // the first 15 minutes
const DOUBLE_BARS = 40; // how far back a double bottom or top may start
const DOUBLE_GAP = 3;
const STRUCTURE_BARS = 10;
const VOLUME_MAX_AGE = 6; // Robinhood's finished bars arrive late; volume older than 30 minutes is ignored
const OPPOSITE = { up: 'down', down: 'up' };

const emasOf = closes => Object.fromEntries(EMA_LENGTHS.map(length => [length, ema(closes, length)]));
const lastOf = emas => Object.fromEntries(EMA_LENGTHS.map(length => [length, emas[length].at(-1) ?? null]));

/** The 2-hour trend: 'up', 'down' or 'mixed'. */
export function readTrend(bars) {
  const values = lastOf(emasOf(bars.map(bar => bar.c)));
  const { c } = bars.at(-1);
  const direction = values[20] === null ? 'mixed'
    : values[9] > values[20] && c > values[20] ? 'up'
      : values[9] < values[20] && c < values[20] ? 'down' : 'mixed';
  return { direction, ema: values };
}

/** Volume RSI and the busiest price, from the bars that already have volume. */
function readVolume(bars, sessions) {
  const missing = bars.findIndex(bar => bar.v === null || bar.v === undefined);
  const known = missing === -1 ? bars : bars.slice(0, missing);
  const barsOld = bars.length - known.length;
  if (barsOld > VOLUME_MAX_AGE || known.length < RECENT) return { rsi: null, busiest: null, barsOld };
  return { rsi: volumeRsi(known).at(-1), busiest: busiestPrice(known.filter(bar => sessions.includes(easternClock(bar.t).date))), barsOld };
}

/** A price that a candle can close past. `side` flips the comparison so puts mirror calls. */
const beyond = (direction, price, line) => (direction === 'up' ? price > line : price < line);

function doubleNeckline(bars, direction, size) {
  const recent = bars.slice(-DOUBLE_BARS);
  const up = direction === 'up';
  const [edge, far] = up ? [bodyBottom, bodyTop] : [bodyTop, bodyBottom];
  const turns = bodyTurns(recent, up ? 'bottom' : 'top');
  for (let b = turns.length - 1; b > 0; b -= 1) {
    for (let a = b - 1; a >= 0; a -= 1) {
      const [first, second] = [turns[a], turns[b]];
      const [one, two] = [edge(recent[first]), edge(recent[second])];
      if (second - first < DOUBLE_GAP || Math.abs(one - two) > size * 0.25) continue;
      const between = recent.slice(first + 1, second).map(far);
      const neckline = up ? Math.max(...between) : Math.min(...between);
      // There has to be a real push between the two, and no close past them since.
      const worst = up ? Math.min(one, two) : Math.max(one, two);
      if (Math.abs(neckline - worst) < size) continue;
      if (recent.slice(first).some(bar => beyond(OPPOSITE[direction], edge(bar), worst))) continue;
      return neckline;
    }
  }
  return null;
}

function candleSignal(prev, bar, direction, size, levels) {
  const up = direction === 'up';
  const green = item => (up ? item.c > item.o : item.c < item.o);
  const red = item => (up ? item.c < item.o : item.c > item.o);
  const [edge, far] = up ? [bodyBottom, bodyTop] : [bodyTop, bodyBottom];
  const body = Math.abs(bar.c - bar.o);
  const wick = up ? bodyBottom(bar) - bar.l : bar.h - bodyTop(bar);
  const slack = size * 0.1;
  if (red(prev) && green(bar)) {
    if (Math.abs(bar.c - bar.o) > Math.abs(prev.c - prev.o) && !beyond(direction, far(prev), bar.c)
      && Math.abs(bar.o - prev.c) <= slack) return `${up ? 'bullish' : 'bearish'} engulfing candle`;
    const level = levels.find(item => Math.abs(item.price - edge(bar)) <= size * 0.25);
    if (level && Math.abs(edge(prev) - edge(bar)) <= slack) return `micro double ${up ? 'bottom' : 'top'} at ${level.price.toFixed(2)}`;
  }
  if (wick >= body * 2 && wick >= size * 0.5) return `long ${up ? 'lower' : 'upper'} wick`;
  return null;
}

/** His setups that the last closed bar gives in one direction, as { name, text, stopAt }. */
function triggers({ bars, today, emas, size, levels, volume, direction }) {
  const up = direction === 'up';
  const [prev, bar] = bars.slice(-2);
  const margin = size * 0.1;
  const word = up ? 'above' : 'below';
  const past = line => (up ? bar.c > line + margin && prev.c <= line : bar.c < line - margin && prev.c >= line);
  const withColor = up ? bar.c > bar.o : bar.c < bar.o;
  const recent = bars.slice(-RECENT - 1, -1);
  const normalBody = recent.reduce((sum, item) => sum + Math.abs(item.c - item.o), 0) / recent.length;
  const bodySize = normalBody ? Math.abs(bar.c - bar.o) / normalBody : 0;
  const candleEnd = up ? bar.l : bar.h;
  const found = [];

  if (withColor && bodySize >= 1 && bodySize <= 2.5) {
    if (today.length > RANGE_BARS) {
      const range = today.slice(0, RANGE_BARS);
      const line = up ? Math.max(...range.map(bodyTop)) : Math.min(...range.map(bodyBottom));
      if (past(line)) found.push({ name: 'opening range breakout', text: `closed ${word} the 15-minute opening range at ${line.toFixed(2)}`, stopAt: line });
    }
    const neckline = doubleNeckline(bars, direction, size);
    if (neckline !== null && past(neckline)) {
      found.push({ name: `double ${up ? 'bottom' : 'top'}`, text: `closed ${word} the double ${up ? 'bottom' : 'top'} neckline at ${neckline.toFixed(2)}`, stopAt: neckline });
    }
    // The last level the candle passed is the one it has to hold.
    const broken = levels.filter(level => past(level.price)).at(up ? -1 : 0);
    if (broken) found.push({ name: 'key level break', text: `closed ${word} the key level ${broken.price.toFixed(2)}`, stopAt: broken.price });
    const [fast, slow] = [emas[9].slice(-2), emas[20].slice(-2)];
    const crossed = slow[0] !== null && !beyond(direction, fast[0], slow[0]) && beyond(direction, fast[1], slow[1]);
    const before = bars.slice(-STRUCTURE_BARS - 1, -1);
    const structure = up ? Math.max(...before.map(bodyTop)) : Math.min(...before.map(bodyBottom));
    if (crossed && beyond(direction, bar.c, structure)) {
      found.push({ name: '9/20 EMA cross', text: `9 EMA crossed ${word} the 20 EMA and price broke its last ${STRUCTURE_BARS} candles`, stopAt: candleEnd });
    }
  }
  if (withColor) {
    const held = levels.find(({ price }) => (up ? prev.c > price && bar.l <= price + margin && bar.c > price + margin
      : prev.c < price && bar.h >= price - margin && bar.c < price - margin));
    if (held) found.push({ name: 'key level hold', text: `tested the key level ${held.price.toFixed(2)} and held`, stopAt: held.price });
    const gap = today.length === 1 ? (up ? bar.o - prev.c : prev.c - bar.o) : 0;
    const strong = volume.rsi !== null && (up ? volume.rsi > 70 : volume.rsi < 30);
    if (gap >= size && strong && beyond(direction, emas[9].at(-1), emas[20].at(-1))) {
      found.push({ name: 'gap at the open', text: `gapped ${direction} ${gap.toFixed(2)} from yesterday's close and kept going`, stopAt: candleEnd });
    }
  }
  return found;
}

/** Everything the last closed 5-minute bar says. `lines` are the day's ATR lines. */
export function readChart(bars, { levels, lines, trend }) {
  const emas = emasOf(bars.map(bar => bar.c));
  const bar = bars.at(-1);
  const { date } = easternClock(bar.t);
  const today = bars.filter(item => easternClock(item.t).date === date);
  const yesterday = bars.at(-today.length - 1);
  const size = atr(bars, RECENT);
  const volume = readVolume(bars, [date, yesterday && easternClock(yesterday.t).date]);
  const chart = { ema: lastOf(emas), atr: size, volume, sides: {} };
  if (bars.length < DOUBLE_BARS || !size) return chart;
  for (const direction of ['up', 'down']) {
    const up = direction === 'up';
    const word = up ? 'above' : 'below';
    const reasons = [];
    const { ema: line } = chart;
    const setups = triggers({ bars, today, emas, size, levels, volume, direction });
    const crossed = setups.some(setup => setup.name === '9/20 EMA cross'); // already says 9 is past 20
    if (!crossed && line[20] !== null && beyond(direction, line[9], line[20])) reasons.push(`9 EMA ${word} the 20 EMA`);
    if (line[200] !== null && beyond(direction, bar.c, line[200])) reasons.push(`price ${word} the 200 EMA`);
    if (volume.rsi !== null && beyond(direction, volume.rsi, 50)) {
      const strong = up ? volume.rsi > 70 : volume.rsi < 30;
      reasons.push(`Volume RSI ${volume.rsi.toFixed(0)}, ${strong ? 'strong ' : ''}${up ? 'buying' : 'selling'}`);
    }
    if (lines && beyond(direction, bar.c, up ? lines.upperTrigger : lines.lowerTrigger)) {
      reasons.push(`price ${word} the ${up ? 'upper' : 'lower'} ATR trigger`);
    }
    if (trend.direction === direction) reasons.push(`2-hour trend is ${direction}`);
    if (volume.busiest !== null && beyond(direction, bar.c, volume.busiest)) reasons.push(`price ${word} the busiest price ${volume.busiest.toFixed(2)}`);
    const signal = candleSignal(bars.at(-2), bar, direction, size, levels);
    if (signal) reasons.push(signal);
    chart.sides[direction] = { setups, reasons };
  }
  return chart;
}

/** The next key level or ATR line on the way, or null when nothing is ahead. */
export function nextTarget(direction, price, levels, lines) {
  const ahead = [...levels.map(level => level.price), ...(lines?.targets ?? [])].filter(line => beyond(direction, line, price));
  if (!ahead.length) return null;
  return direction === 'up' ? Math.min(...ahead) : Math.max(...ahead);
}

/** Why a price is no longer worth buying at, or null when the room ahead is big enough. */
export function roomProblem({ direction, price, stopAt, target, minRewardToRisk }) {
  if (!beyond(direction, price, stopAt)) return `price is back past ${stopAt.toFixed(2)}`;
  if (target === null) return null;
  if (!beyond(direction, target, price)) return `price already reached the next level ${target.toFixed(2)}`;
  const ratio = Math.abs(target - price) / Math.abs(price - stopAt);
  return ratio < minRewardToRisk ? `the next level ${target.toFixed(2)} is only ${ratio.toFixed(1)} times as far as the stop` : null;
}

/**
 * Which way the market is going today, so trades only follow it: 'up', 'down' or 'mixed'.
 * `days` holds { price, open, close } for SPY and for the stock being traded, where close is
 * yesterday's. All must be above both prices, or all below, and the 2-hour trend must not point
 * the other way. A fall that is bouncing, or a gap that is fading, is mixed.
 */
export function marketDirection(days, trend) {
  for (const direction of ['up', 'down']) {
    if (trend.direction !== OPPOSITE[direction] && days.every(({ price, open, close }) =>
      beyond(direction, price, open) && beyond(direction, price, close))) return direction;
  }
  return 'mixed';
}

/**
 * The setup on this chart in one direction, or null: { direction: 'call' | 'put', move, name, stopAt,
 * score, reasons }. The setup itself counts as one reason, as do others on the same candle.
 */
export function findSetup(chart, move, { minReasons }) {
  const side = chart.sides[move];
  if (!side?.setups.length) return null;
  const reasons = [...side.setups.map(setup => setup.text), ...side.reasons];
  if (reasons.length < minReasons) return null;
  const { name, stopAt } = side.setups[0];
  return { direction: move === 'up' ? 'call' : 'put', move, name, stopAt, score: reasons.length, reasons };
}
