/**
 * Chart math shared by the TA chart read (chart.mjs), the health check (health.mjs), and the
 * stop review (tracker.mjs): EMA, RSI, support and resistance lines, and the key level.
 * Pure functions with no imports, so every reader computes the same numbers the same way.
 */

export const LEVEL_BREAK = 0.005;
export const LEVEL_NEAR = 0.015;

export const round = (value, places = 2) => Number.isFinite(value) ? Number(value.toFixed(places)) : null;

/**
 * The EMA at every point of a series, seeded with the simple average of the first `period`
 * values; null before that. The last value is the EMA of the whole series.
 */
export function emaSeries(values, period) {
  const out = values.map(() => null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let value = values.slice(0, period).reduce((sum, item) => sum + item, 0) / period;
  out[period - 1] = value;
  for (let i = period; i < values.length; i += 1) {
    value = values[i] * k + value * (1 - k);
    out[i] = value;
  }
  return out;
}

export function ema(values, period) {
  return values.length < period ? null : emaSeries(values, period).at(-1);
}

/** Wilder's 14-period RSI of the closes. */
export function rsi(values, period = 14) {
  if (values.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const change = values[i] - values[i - 1];
    gain += Math.max(change, 0);
    loss += Math.max(-change, 0);
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < values.length; i += 1) {
    const change = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
  }
  return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
}

/** RSI now, and whether it is curving up, down, or flat against five bars ago (a change over 1 point). */
export function rsiReading(values) {
  const now = rsi(values);
  const before = rsi(values.slice(0, -5));
  if (now === null) return null;
  const direction = before === null ? null : now - before > 1 ? 'up' : before - now > 1 ? 'down' : 'flat';
  return { value: round(now), direction };
}

/** Support (pivot lows) and resistance (pivot highs) from the last 60 sessions: a close lower (higher) than the two on each side. */
export function pivotLevels(closes) {
  const recent = closes.slice(-60);
  const lows = [];
  const highs = [];
  for (let i = 2; i < recent.length - 2; i += 1) {
    const around = [recent[i - 2], recent[i - 1], recent[i + 1], recent[i + 2]];
    if (around.every(value => recent[i] < value)) lows.push(recent[i]);
    if (around.every(value => recent[i] > value)) highs.push(recent[i]);
  }
  return { lows, highs };
}

/**
 * Support and resistance lines measured from `reference` (the last close before today): the
 * three nearest pivot lows below it and pivot highs above it, with the 20-session low and high
 * kept as a floor and ceiling when pivots are sparse. A line broken today still shows.
 */
export function levelsFrom(priorCloses) {
  const reference = priorCloses.at(-1);
  let { lows, highs } = pivotLevels(priorCloses);
  if (priorCloses.length >= 20) {
    lows = [...lows, Math.min(...priorCloses.slice(-20))];
    highs = [...highs, Math.max(...priorCloses.slice(-20))];
  }
  return {
    support: [...new Set(lows.filter(level => level < reference))].sort((a, b) => b - a).slice(0, 3).map(level => round(level)),
    resistance: [...new Set(highs.filter(level => level > reference))].sort((a, b) => a - b).slice(0, 3).map(level => round(level))
  };
}

/**
 * The key level for the trade: the nearest support below the reference price for a call
 * (nearest resistance above it for a put). Broken when today's price is through it by more
 * than 0.5%; near when within 1.5% of it.
 */
export function keyLevel({ type, support, resistance, reference, spot }) {
  const kind = type === 'call' ? 'support' : 'resistance';
  const candidates = type === 'call'
    ? support.filter(level => level < reference).sort((a, b) => b - a)
    : resistance.filter(level => level > reference).sort((a, b) => a - b);
  const level = candidates[0] ?? null;
  if (level === null || !Number.isFinite(spot)) return { kind, level: null, broken: null, near: null };
  const broken = type === 'call' ? spot < level * (1 - LEVEL_BREAK) : spot > level * (1 + LEVEL_BREAK);
  const near = !broken && Math.abs(spot / level - 1) <= LEVEL_NEAR;
  return { kind, level: round(level), broken, near };
}

/** The Monday (YYYY-MM-DD) of the week a date falls in. */
export function weekKey(date) {
  const time = Date.parse(`${date}T00:00:00Z`);
  const weekday = (new Date(time).getUTCDay() + 6) % 7;
  return new Date(time - weekday * 86_400_000).toISOString().slice(0, 10);
}
