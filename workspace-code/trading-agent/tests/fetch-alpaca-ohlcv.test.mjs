import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetchAlpacaOhlcv, loadLocalEnv, parseArgs } from "../scripts/fetch-alpaca-ohlcv.mjs";
import { analyzeOhlcv } from "../scripts/technical-analysis.mjs";

const adjustedDaily = [
  { t: "2026-08-07T04:00:00Z", o: 100, h: 103, l: 99, c: 102, v: 20 },
  { t: "2026-08-08T04:00:00Z", o: 102, h: 104, l: 101, c: 103, v: 22 },
];
const rawDaily = adjustedDaily.map((bar, index) => ({ ...bar, v: 200 + index }));
const adjustedTwoHour = [
  { t: "2026-08-07T14:00:00Z", o: 100, h: 102, l: 99, c: 101, v: 10 },
  { t: "2026-08-07T16:00:00Z", o: 101, h: 103, l: 100, c: 102, v: 11 },
];
const rawTwoHour = adjustedTwoHour.map((bar, index) => ({ ...bar, v: 300 + index }));
const responses = [adjustedDaily, rawDaily, adjustedTwoHour, rawTwoHour];
let requestIndex = 0;
const fetchImpl = async () => ({ ok: true, json: async () => ({ bars: { NVDA: responses[requestIndex++] }, next_page_token: null }) });

const result = await fetchAlpacaOhlcv({
  symbol: "NVDA", feed: "iex", keyId: "key", secretKey: "secret",
  now: new Date("2026-08-10T16:00:00Z"), fetchImpl,
});
assert.equal(result.daily.length, 1, "the adapter excludes an in-progress market day");
assert.equal(result.daily[0].volume, 200, "the adapter retains raw volume");
assert.equal(result.daily[0].adjustedClose, 102, "the adapter keeps adjusted prices");
assert.equal(result.twoHour[0].volumeReliable, false, "IEX volume is flagged as incomplete");
assert.equal(analyzeOhlcv({ ...result, researchGate: "blocked_by_research" }).data.volumeReliability, "single_exchange_iex");
assert.deepEqual(parseArgs(["--symbol", "AMD", "--research-gate", "research_supported"]), {
  symbol: "AMD", researchGate: "research_supported", feed: "iex",
});
assert.deepEqual(parseArgs(["--help"]), { help: true });

const envPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "alpaca-env-")), ".env");
fs.writeFileSync(envPath, "ALPACA_TEST_KEY=from_file\n");
delete process.env.ALPACA_TEST_KEY;
assert.equal(loadLocalEnv(envPath), true);
assert.equal(process.env.ALPACA_TEST_KEY, "from_file", "the local ignored .env file is loaded without overriding existing environment values");

console.log("alpaca adapter tests passed");
