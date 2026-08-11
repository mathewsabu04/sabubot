#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MIN_BARS = { daily: 180, two_hour: 300 };
const PIVOT_RADIUS = 2;

function round(value, digits = 4) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function priceOf(bar) {
  return Number(bar.adjustedClose ?? bar.close);
}

function normalizedBars(rawBars) {
  return [...rawBars]
    .filter((bar) => bar.completed !== false && bar.regularSession !== false)
    .map((bar) => ({ ...bar, price: priceOf(bar) }))
    .filter((bar) => Number.isFinite(new Date(bar.timestamp).getTime())
      && [bar.open, bar.high, bar.low, bar.close, bar.price, bar.volume]
        .every((value) => value !== undefined && value !== null && Number.isFinite(Number(value))))
    .sort((left, right) => new Date(left.timestamp) - new Date(right.timestamp));
}

export function ema(values, period) {
  const result = Array(values.length).fill(null);
  if (values.length < period) return result;

  const multiplier = 2 / (period + 1);
  let current = average(values.slice(0, period));
  result[period - 1] = current;
  for (let index = period; index < values.length; index += 1) {
    current = (values[index] - current) * multiplier + current;
    result[index] = current;
  }
  return result;
}

export function rsi(values, period = 14) {
  const result = Array(values.length).fill(null);
  if (values.length <= period) return result;

  let gains = 0;
  let losses = 0;
  for (let index = 1; index <= period; index += 1) {
    const change = values[index] - values[index - 1];
    gains += Math.max(change, 0);
    losses += Math.max(-change, 0);
  }
  let averageGain = gains / period;
  let averageLoss = losses / period;
  const valueAt = () => averageLoss === 0 ? 100 : 100 - (100 / (1 + averageGain / averageLoss));
  result[period] = valueAt();

  for (let index = period + 1; index < values.length; index += 1) {
    const change = values[index] - values[index - 1];
    averageGain = ((averageGain * (period - 1)) + Math.max(change, 0)) / period;
    averageLoss = ((averageLoss * (period - 1)) + Math.max(-change, 0)) / period;
    result[index] = valueAt();
  }
  return result;
}

function latestCross(fast, slow, timestamps) {
  for (let index = fast.length - 1; index > 0; index -= 1) {
    if (fast[index] === null || slow[index] === null || fast[index - 1] === null || slow[index - 1] === null) continue;
    if (fast[index - 1] <= slow[index - 1] && fast[index] > slow[index]) {
      return { direction: "bullish", timestamp: timestamps[index] };
    }
    if (fast[index - 1] >= slow[index - 1] && fast[index] < slow[index]) {
      return { direction: "bearish", timestamp: timestamps[index] };
    }
  }
  return { direction: "no_recent_crossover", timestamp: null };
}

function findPivots(bars) {
  const highs = [];
  const lows = [];
  for (let index = PIVOT_RADIUS; index < bars.length - PIVOT_RADIUS; index += 1) {
    const nearby = bars.slice(index - PIVOT_RADIUS, index + PIVOT_RADIUS + 1);
    const high = Number(bars[index].high);
    const low = Number(bars[index].low);
    if (nearby.every((bar) => high >= Number(bar.high))) highs.push({ index, price: high, timestamp: bars[index].timestamp });
    if (nearby.every((bar) => low <= Number(bar.low))) lows.push({ index, price: low, timestamp: bars[index].timestamp });
  }
  return { highs, lows };
}

function line(points) {
  const count = points.length;
  const meanX = average(points.map((point) => point.index));
  const meanY = average(points.map((point) => point.price));
  const variance = points.reduce((sum, point) => sum + ((point.index - meanX) ** 2), 0);
  if (!variance) return null;
  const slope = points.reduce((sum, point) => sum + ((point.index - meanX) * (point.price - meanY)), 0) / variance;
  return { slope, intercept: meanY - slope * meanX, at: (index) => slope * index + (meanY - slope * meanX) };
}

function relativeVolume(bars) {
  if (bars.length < 21) return null;
  const priorAverage = average(bars.slice(-21, -1).map((bar) => Number(bar.volume)));
  return priorAverage ? Number(bars.at(-1).volume) / priorAverage : null;
}

export function detectWedge(bars, pivots, volumeRatio) {
  const firstIndex = Math.max(0, bars.length - 80);
  const highs = pivots.highs.filter((pivot) => pivot.index >= firstIndex).slice(-3);
  const lows = pivots.lows.filter((pivot) => pivot.index >= firstIndex).slice(-3);
  if (highs.length < 2 || lows.length < 2) return { status: "not_present" };

  const upper = line(highs);
  const lower = line(lows);
  const start = Math.max(highs[0].index, lows[0].index);
  const end = bars.length - 1;
  if (!upper || !lower || upper.at(start) <= lower.at(start) || upper.at(end) <= lower.at(end) || upper.at(end) - lower.at(end) >= upper.at(start) - lower.at(start)) {
    return { status: "not_present" };
  }

  const kind = upper.slope < 0 && lower.slope < 0 ? "falling_wedge"
    : upper.slope > 0 && lower.slope > 0 ? "rising_wedge" : null;
  if (!kind) return { status: "not_present" };

  const close = Number(bars.at(-1).close);
  const breakout = kind === "falling_wedge" ? close > upper.at(end) : close < lower.at(end);
  const invalidated = kind === "falling_wedge" ? close < lower.at(end) : close > upper.at(end);
  return {
    kind,
    status: invalidated ? "invalidated" : breakout && volumeRatio >= 1.2 ? "confirmed" : "candidate",
    lookbackBars: bars.length - firstIndex,
    upperBoundary: round(upper.at(end)),
    lowerBoundary: round(lower.at(end)),
    upperSlope: round(upper.slope, 6),
    lowerSlope: round(lower.slope, 6),
    pivotDates: { highs: highs.map((pivot) => pivot.timestamp), lows: lows.map((pivot) => pivot.timestamp) },
  };
}

export function detectDoubleBottom(bars, pivots, volumeRatio) {
  const lows = pivots.lows.filter((pivot) => pivot.index >= Math.max(0, bars.length - 100));
  let candidate = null;
  for (let left = 0; left < lows.length - 1; left += 1) {
    for (let right = left + 1; right < lows.length; right += 1) {
      const first = lows[left];
      const second = lows[right];
      const separation = second.index - first.index;
      const difference = Math.abs(first.price - second.price) / Math.min(first.price, second.price);
      if (separation < 10 || separation > 60 || difference > 0.03) continue;
      const middle = bars.slice(first.index + 1, second.index);
      const necklinePrice = Math.max(...middle.map((bar) => Number(bar.high)));
      const necklineOffset = middle.findIndex((bar) => Number(bar.high) === necklinePrice);
      candidate = { first, second, necklinePrice, necklineTimestamp: middle[necklineOffset].timestamp };
    }
  }
  if (!candidate) return { status: "not_present" };

  const close = Number(bars.at(-1).close);
  const lowerTrough = Math.min(candidate.first.price, candidate.second.price);
  return {
    kind: "double_bottom",
    status: close < lowerTrough * 0.99 ? "invalidated"
      : close > candidate.necklinePrice && volumeRatio >= 1.2 ? "confirmed" : "candidate",
    lookbackBars: Math.min(100, bars.length),
    firstTrough: { timestamp: candidate.first.timestamp, price: round(candidate.first.price) },
    secondTrough: { timestamp: candidate.second.timestamp, price: round(candidate.second.price) },
    neckline: { timestamp: candidate.necklineTimestamp, price: round(candidate.necklinePrice) },
  };
}

function divergence(prices, rsiValues, pivots) {
  const lows = pivots.lows.slice(-2);
  const highs = pivots.highs.slice(-2);
  if (lows.length === 2 && prices[lows[1].index] < prices[lows[0].index] && rsiValues[lows[1].index] > rsiValues[lows[0].index]) return "bullish_divergence";
  if (highs.length === 2 && prices[highs[1].index] > prices[highs[0].index] && rsiValues[highs[1].index] < rsiValues[highs[0].index]) return "bearish_divergence";
  return "none";
}

function classify({ ema9, ema20, rsiValue, rsiChange, volumeAlignment, patterns }) {
  const bullishPattern = patterns.some((pattern) => pattern.status === "confirmed" && ["falling_wedge", "double_bottom"].includes(pattern.kind));
  const bearishPattern = patterns.some((pattern) => pattern.status === "confirmed" && pattern.kind === "rising_wedge");
  const upward = ema9 > ema20 && rsiValue >= 50 && rsiChange >= 0;
  const downward = ema9 < ema20 && rsiValue < 50 && rsiChange <= 0;
  if (upward && !bearishPattern) return "supportive";
  if (downward && !bullishPattern) return "not_supportive";
  return volumeAlignment === "diverging" ? "not_supportive" : "mixed";
}

export function analyzeTimeframe(rawBars, timeframe) {
  const bars = normalizedBars(rawBars ?? []);
  const required = MIN_BARS[timeframe];
  if (!required) throw new Error(`Unsupported timeframe: ${timeframe}`);
  if (bars.length < required) return { timeframe, state: "insufficient_data", completedBars: bars.length, requiredBars: required };

  const prices = bars.map((bar) => bar.price);
  const ema9Values = ema(prices, 9);
  const ema20Values = ema(prices, 20);
  const rsiValues = rsi(prices);
  const pivots = findPivots(bars);
  const volumeRatio = relativeVolume(bars);
  const volumeReliable = bars.every((bar) => bar.volumeReliable !== false);
  const latest = bars.length - 1;
  const priceChange = prices[latest] - prices[latest - 1];
  const volumeAlignment = !volumeReliable || volumeRatio === null ? "inconclusive"
    : priceChange > 0 && volumeRatio >= 1.2 ? "confirming"
      : priceChange < 0 && volumeRatio >= 1.2 ? "diverging" : "inconclusive";
  const wedge = detectWedge(bars, pivots, volumeRatio ?? 0);
  const doubleBottom = detectDoubleBottom(bars, pivots, volumeRatio ?? 0);
  const rsiChange = rsiValues[latest] - rsiValues[latest - 5];
  const state = classify({
    ema9: ema9Values[latest], ema20: ema20Values[latest], rsiValue: rsiValues[latest], rsiChange,
    volumeAlignment, patterns: [wedge, doubleBottom],
  });

  return {
    timeframe,
    state,
    completedBars: bars.length,
    ema: {
      ema9: round(ema9Values[latest]), ema20: round(ema20Values[latest]),
      ordering: ema9Values[latest] > ema20Values[latest] ? "above" : "below",
      ema9Slope5: round((ema9Values[latest] - ema9Values[latest - 5]) / ema9Values[latest - 5], 6),
      ema20Slope5: round((ema20Values[latest] - ema20Values[latest - 5]) / ema20Values[latest - 5], 6),
      latestCross: latestCross(ema9Values, ema20Values, bars.map((bar) => bar.timestamp)),
    },
    rsi: { value: round(rsiValues[latest]), change5: round(rsiChange), divergence: divergence(prices, rsiValues, pivots) },
    volume: {
      latest: Number(bars.at(-1).volume), prior20Average: round(average(bars.slice(-21, -1).map((bar) => Number(bar.volume)))),
      relativeVolume: round(volumeRatio), reliable: volumeReliable, alignment: volumeAlignment,
    },
    patterns: [wedge, doubleBottom],
  };
}

export function analyzeOhlcv(input) {
  const daily = analyzeTimeframe(input.daily, "daily");
  const twoHour = input.twoHour ? analyzeTimeframe(input.twoHour, "two_hour") : { timeframe: "two_hour", state: "unavailable" };
  const researchGate = ["blocked_by_research", "research_supported", "research_unknown"].includes(input.researchGate)
    ? input.researchGate : "research_unknown";
  const technicalState = daily.state === "insufficient_data" ? "insufficient_data"
    : daily.state === "supportive" && !["not_supportive"].includes(twoHour.state) ? "supportive"
      : daily.state === "not_supportive" ? "not_supportive" : "mixed";
  return {
    symbol: input.symbol ?? null,
    researchGate,
    data: {
      provider: input.provider ?? "unknown", timezone: input.timezone ?? "unknown",
      adjustmentMethod: input.adjustmentMethod ?? "unknown", retrievedAt: input.retrievedAt ?? null,
      feed: input.feed ?? "unknown", volumeReliability: input.volumeReliability ?? "unknown",
      missingBars: input.missingBars ?? "unknown",
    },
    technicalState,
    technicalConfirmation: researchGate === "research_supported" && technicalState === "supportive" ? "present" : "absent",
    daily,
    twoHour,
  };
}

function parseInputPath(args) {
  const index = args.indexOf("--input");
  if (index === -1 || !args[index + 1]) throw new Error("Usage: node scripts/technical-analysis.mjs --input <ohlcv.json>");
  return args[index + 1];
}

const runningAsScript = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (runningAsScript) {
  try {
    const input = JSON.parse(fs.readFileSync(parseInputPath(process.argv.slice(2)), "utf8"));
    process.stdout.write(`${JSON.stringify(analyzeOhlcv(input), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
