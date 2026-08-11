import assert from "node:assert/strict";
import { analyzeOhlcv, analyzeTimeframe, detectDoubleBottom, detectWedge, ema } from "../scripts/technical-analysis.mjs";

function bar(index, close, volume = 100) {
  return {
    timestamp: new Date(Date.UTC(2026, 0, 1, 14 + index)).toISOString(),
    open: close - 0.4,
    high: close + 1,
    low: close - 1,
    close,
    adjustedClose: close,
    volume,
    completed: true,
    regularSession: true,
  };
}

function risingBars(count) {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + index * 0.2 + Math.sin(index / 4) * 0.3;
    return bar(index, close, index === count - 1 ? 160 : 100);
  });
}

function fallingBars(count) {
  return Array.from({ length: count }, (_, index) => bar(index, 200 - index * 0.2, index === count - 1 ? 160 : 100));
}

assert.equal(ema([1, 2, 3, 4], 3)[3], 3, "EMA uses the standard smoothing calculation");
assert.equal(analyzeTimeframe(risingBars(179), "daily").state, "insufficient_data");
assert.equal(analyzeTimeframe(risingBars(180), "daily").state, "supportive");
assert.equal(analyzeTimeframe(fallingBars(300), "two_hour").state, "not_supportive");

const doubleBottomBars = Array.from({ length: 120 }, (_, index) => bar(index, 110 + index * 0.05));
for (const [index, low, high] of [[30, 90, 101], [50, 105, 122], [70, 91, 103]]) {
  doubleBottomBars[index].low = low;
  doubleBottomBars[index].high = high;
}
doubleBottomBars.at(-1).close = 125;
doubleBottomBars.at(-1).adjustedClose = 125;
doubleBottomBars.at(-1).volume = 160;
const pivots = {
  lows: [{ index: 30, price: 90, timestamp: doubleBottomBars[30].timestamp }, { index: 70, price: 91, timestamp: doubleBottomBars[70].timestamp }],
  highs: [],
};
assert.equal(detectDoubleBottom(doubleBottomBars, pivots, 1.6).status, "confirmed");

const wedgeBars = Array.from({ length: 120 }, (_, index) => bar(index, 100 - index * 0.1));
wedgeBars.at(-1).close = 101;
const wedgePivots = {
  highs: [{ index: 40, price: 110, timestamp: wedgeBars[40].timestamp }, { index: 70, price: 106, timestamp: wedgeBars[70].timestamp }],
  lows: [{ index: 40, price: 95, timestamp: wedgeBars[40].timestamp }, { index: 70, price: 94, timestamp: wedgeBars[70].timestamp }],
};
assert.equal(detectWedge(wedgeBars, wedgePivots, 1.6).status, "confirmed");

const packet = analyzeOhlcv({
  symbol: "TEST",
  provider: "fixture",
  timezone: "America/New_York",
  adjustmentMethod: "split_adjusted",
  daily: risingBars(180),
  twoHour: fallingBars(300),
});
assert.equal(packet.technicalState, "mixed", "a bearish two-hour chart cannot produce technical confirmation");
assert.equal(packet.technicalConfirmation, "absent");

const supportedPacket = analyzeOhlcv({
  symbol: "TEST",
  researchGate: "research_supported",
  daily: risingBars(180),
  twoHour: risingBars(300),
});
assert.equal(supportedPacket.technicalConfirmation, "present");

const blockedPacket = analyzeOhlcv({
  symbol: "TEST",
  researchGate: "blocked_by_research",
  daily: risingBars(180),
  twoHour: risingBars(300),
});
assert.equal(blockedPacket.technicalState, "supportive");
assert.equal(blockedPacket.technicalConfirmation, "absent", "charts cannot override the research gate");

console.log("technical-analysis tests passed");
