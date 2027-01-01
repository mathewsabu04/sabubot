/** Indicators, one value per input; null until there is enough history. */
export function ema(values, length) {
  const out = [];
  const k = 2 / (length + 1);
  let sum = 0;
  let last = null;
  values.forEach((value, i) => {
    if (i < length) sum += value;
    if (i === length - 1) last = sum / length;
    else if (i >= length) last = value * k + last * (1 - k);
    out.push(last);
  });
  return out;
}

/** Wilder's RSI, the version TradingView draws. */
export function rsi(values, length = 14) {
  const out = values.map(() => null);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < values.length; i += 1) {
    const change = values[i] - values[i - 1];
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= length) {
      gain += up / length;
      loss += down / length;
    } else {
      gain = (gain * (length - 1) + up) / length;
      loss = (loss * (length - 1) + down) / length;
    }
    if (i >= length) out[i] = gain + loss === 0 ? 50 : 100 * gain / (gain + loss);
  }
  return out;
}

const trueRanges = bars => bars.slice(1).map((bar, i) => Math.max(bar.h, bars[i].c) - Math.min(bar.l, bars[i].c));

/** Average true range over the last `length` bars: how far a normal bar moves. */
export function atr(bars, length = 14) {
  const ranges = trueRanges(bars.slice(-length - 1));
  return ranges.length ? ranges.reduce((sum, range) => sum + range, 0) / ranges.length : null;
}

/** Wilder's average true range, the version TradingView draws, at the last bar. */
export function wilderAtr(bars, length = 14) {
  const ranges = trueRanges(bars);
  if (ranges.length < length) return null;
  return ranges.slice(length).reduce((last, range) => (last * (length - 1) + range) / length,
    ranges.slice(0, length).reduce((sum, range) => sum + range, 0) / length);
}

/**
 * Volume RSI by The_Peaceful_Lizard (open source on TradingView): a running total of volume, added
 * when a bar closes at or above its open and subtracted when it closes lower, smoothed over four
 * bars with weights 1, 2, 2, 1, then a 14-bar RSI. Above 70 is strong buying, below 30 strong selling.
 */
export function volumeRsi(bars) {
  let total = 0;
  const totals = bars.map(bar => { total += bar.o > bar.c ? -bar.v : bar.v; return total; });
  const smooth = totals.slice(3).map((value, i) => (value + 2 * totals[i + 2] + 2 * totals[i + 1] + totals[i]) / 6);
  return [...bars.slice(0, 3).map(() => null), ...rsi(smooth)].slice(0, bars.length);
}

/** Saty ATR Levels, day setting: yesterday's close plus and minus parts of the 14-day ATR. */
export function atrLines(days) {
  const size = wilderAtr(days);
  if (!size) return null;
  const close = days.at(-1).c;
  const at = part => Number((close + part * size).toFixed(2));
  return { atr: size, close, upperTrigger: at(0.236), lowerTrigger: at(-0.236),
    targets: [-1, -0.618, -0.236, 0.236, 0.618, 1].map(at) };
}

/** A volume profile: the price range cut into rows, lowest first, as { price, volume }. */
export function volumeRows(bars, rows = 24) {
  if (!bars.length) return [];
  const low = Math.min(...bars.map(bar => bar.l));
  const step = (Math.max(...bars.map(bar => bar.h)) - low) / rows;
  if (!step) return [{ price: low, volume: bars.reduce((sum, bar) => sum + bar.v, 0) }];
  const volume = Array(rows).fill(0);
  for (const bar of bars) {
    const row = price => Math.min(rows - 1, Math.floor((price - low) / step));
    const [from, to] = [row(bar.l), row(bar.h)];
    for (let i = from; i <= to; i += 1) volume[i] += bar.v / (to - from + 1);
  }
  return volume.map((value, i) => ({ price: low + (i + 0.5) * step, volume: value }));
}

/** The price with the most volume, or null without any. */
export function busiestPrice(bars) {
  const rows = volumeRows(bars);
  const top = Math.max(0, ...rows.map(row => row.volume));
  return top ? rows.find(row => row.volume === top).price : null;
}
