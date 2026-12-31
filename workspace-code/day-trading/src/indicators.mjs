/** Indicators, one value per input price; null until there is enough history. */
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

/** Average true range over the last `length` bars: how far a normal bar moves. */
export function atr(bars, length = 14) {
  const recent = bars.slice(-length - 1);
  if (recent.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < recent.length; i += 1) {
    sum += Math.max(recent[i].h, recent[i - 1].c) - Math.min(recent[i].l, recent[i - 1].c);
  }
  return sum / (recent.length - 1);
}
